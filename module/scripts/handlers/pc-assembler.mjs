/**
 * PC 拼装处理器：pc.assemble + pc.create_blank。
 * 铁律：只写基础 abilities.*.value，通过 fromUuid() 拉取合集包真实条目并嵌入，
 * 支持 expandAdvancements 自动递归展开 ItemGrant 授予特性，不伪造 mod/save/skills 派生值。
 */
import { buildActorSummaryObject, formatActorSummaryMarkdown } from './sheet-summary.mjs';
import { ensureFolderByName, summarizeDocument } from './documents.mjs';
import { applyTraitKeyToUpdate, extractAdvancementChoicesFromItem, handlePcAdvancementApply } from './pc-advancement.mjs';
import { rebindConsumptionTargets } from './consumption-rebind.mjs';
import { getCachedCompendiumIndexes, normalizePreferredPacks, scoreCompendiumRow } from './compendium.mjs';

export { rebindConsumptionTargets };
export { scoreCompendiumRow };

const SOCKET_CHANNEL = 'module.fvtt-bridge';

function requireGmOrOwner(actor) {
  if (game.user?.isGM) return;
  if (actor && actor.isOwner === true) return;
  const err = new Error('此操作需要 GM 权限，或目标角色卡的 OWNER 权限');
  err.code = 'FORBIDDEN_ROLE';
  throw err;
}

/** 纯函数：收集 class/subclass/race/background 的 ItemGrant UUID（不修改外部 exclude 集合） */
export function collectAdvancementGrantedUuids(rootObj, { maxLevel = 20, exclude = new Set() } = {}) {
  const out = [];
  const advMap = rootObj?.system?.advancement;
  if (!advMap) return out;
  const localSeen = new Set();
  const advList = typeof advMap.values === 'function' ? Array.from(advMap.values()) : Object.values(advMap);
  for (const adv of advList) {
    if (!adv || adv.type !== 'ItemGrant') continue;
    const lvl = Number(adv.level ?? 1);
    if (lvl > maxLevel) continue;
    const items = adv.configuration?.items || [];
    for (const entry of items) {
      const uuid = typeof entry === 'string' ? entry : entry?.uuid;
      if (!uuid || exclude.has(uuid) || localSeen.has(uuid)) continue;
      localSeen.add(uuid);
      out.push(uuid);
    }
  }
  return out;
}

function matchesNameOrIdent(obj, list) {
  if (!Array.isArray(list) || list.length === 0) return false;
  const name = String(obj?.name || '').trim().toLowerCase();
  const ident = String(obj?.system?.identifier || '').trim().toLowerCase();
  return list.some((entry) => {
    const q = String(entry || '').trim().toLowerCase();
    return Boolean(q) && (q === name || q === ident);
  });
}

function collectSpellSlotRefillUpdate(actor) {
  const refill = {};
  const spells = actor?.system?.spells || {};
  for (const key of ['spell1', 'spell2', 'spell3', 'spell4', 'spell5', 'spell6', 'spell7', 'spell8', 'spell9', 'pact']) {
    const slot = spells[key];
    const max = Number(slot?.max || 0);
    const value = Number(slot?.value || 0);
    if (max > 0 && value < max) {
      refill[`system.spells.${key}.value`] = max;
    }
  }
  return refill;
}

/** pc.create_blank：GM 直建，非 GM 通过白名单 Socket 向在线 GM 请求代建 */
export async function handlePcCreateBlank(params = {}) {
  const name = String(params.name || '新建角色').trim();
  const ownerUserId = params.ownerUserId || game.user?.id;

  if (game.user?.isGM) {
    const ownership = { default: 0 };
    if (ownerUserId) ownership[ownerUserId] = 3; // OWNER
    const actor = await Actor.create({
      name,
      type: 'character',
      img: params.img || 'systems/dnd5e/icons/svg/actors/character.svg',
      ownership,
    });
    return { ok: true, created: true, id: actor.id, uuid: actor.uuid, name: actor.name, viaSocket: false };
  }

  // 非 GM 玩家端：通过 module.fvtt-bridge socket 发白名单请求
  if (!game.socket) {
    const err = new Error('当前环境无可用 game.socket');
    err.code = 'SOCKET_UNAVAILABLE';
    throw err;
  }
  const requestId = `pc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      game.socket.off(SOCKET_CHANNEL, onReply);
      const err = new Error('等待在线 GM 通过白名单 Socket 代建空白角色卡超时');
      err.code = 'GM_SOCKET_TIMEOUT';
      reject(err);
    }, 10000);

    const onReply = (msg) => {
      if (msg?.type !== 'createBlankPcResult' || msg.requestId !== requestId) return;
      clearTimeout(timer);
      game.socket.off(SOCKET_CHANNEL, onReply);
      if (msg.ok) resolve({ ...msg, viaSocket: true });
      else {
        const err = new Error(msg.error?.message || 'GM 代建失败');
        err.code = msg.error?.code || 'GM_SOCKET_REJECTED';
        reject(err);
      }
    };

    game.socket.on(SOCKET_CHANNEL, onReply);
    game.socket.emit(SOCKET_CHANNEL, {
      type: 'createBlankPc',
      requestId,
      name,
      requesterId: game.user.id,
      requesterName: game.user.name,
    });
  });
}

export async function handlePcAssemble(params = {}) {
  const spec = params.spec || {};
  const name = String(params.name || spec.name || '未命名角色');
  const replaceItems = Boolean(params.replaceItems);

  const abilities = {};
  for (const k of ['str', 'dex', 'con', 'int', 'wis', 'cha']) {
    const raw = spec.abilities?.[k];
    const value = typeof raw === 'object' && raw !== null ? Number(raw.value ?? 10) : Number(raw ?? 10);
    abilities[k] = { value: Number.isFinite(value) ? value : 10 };
  }

  let actor = params.actorId ? game.actors.get(params.actorId) : null;
  let created = false;
  let beforeSnapshot = null;

  if (actor) {
    requireGmOrOwner(actor);
    beforeSnapshot = actor.toObject();
    await actor.update({
      name,
      system: {
        abilities,
        ...(spec.hp ? { attributes: { hp: { value: Number(spec.hp), max: Number(spec.hp), temp: 0 } } } : {}),
        ...(spec.biography ? { details: { biography: { value: String(spec.biography) } } } : {}),
      },
    });
  } else if (game.user?.isGM) {
    let folderId = params.folderId || null;
    if (!folderId && params.rootFolder !== true) {
      const fname = params.folderName || params.defaultFolderName || null;
      if (fname) {
        const folderObj = await ensureFolderByName(fname, 'Actor');
        if (folderObj) folderId = folderObj.id;
      }
    }
    created = true;
    actor = await Actor.create({
      name,
      type: 'character',
      img: spec.img || 'systems/dnd5e/icons/svg/actors/character.svg',
      folder: folderId,
      system: {
        abilities,
        attributes: {
          hp: spec.hp !== undefined && spec.hp !== null
            ? { value: Number(spec.hp), max: Number(spec.hp), temp: 0 }
            : { value: 0, max: null, temp: 0 },
          ac: { flat: null, calc: 'default' },
        },
        details: {
          biography: { value: String(spec.biography || `<p>` + name + `</p>`), public: '' },
          xp: { value: Number(spec.xp ?? 0) },
        },
        traits: { size: String(spec.size || 'med') },
      },
    });
  } else if (params.autoCreateBlank) {
    // 非 GM 玩家无 actorId 时，走白名单 GM Socket 自动代建空白卡并获得 OWNER 权限
    const blank = await handlePcCreateBlank({ name, img: spec.img });
    actor = game.actors.get(blank.id);
    if (!actor) {
      const err = new Error(`GM 已代建角色 ` + blank.id + `，但本地尚未同步到 game.actors`);
      err.code = 'ACTOR_SYNC_PENDING';
      throw err;
    }
    created = true;
    await actor.update({
      name,
      system: {
        abilities,
        ...(spec.hp ? { attributes: { hp: { value: Number(spec.hp), max: Number(spec.hp), temp: 0 } } } : {}),
        ...(spec.biography ? { details: { biography: { value: String(spec.biography) } } } : {}),
      },
    });
  } else {
    const err = new Error('非 GM 玩家调用 pc.assemble 必须传已拥有 OWNER 权限的 actorId，或设 autoCreateBlank: true');
    err.code = 'FORBIDDEN_ROLE';
    throw err;
  }

  if (replaceItems && actor.items.size > 0) {
    const oldIds = actor.items.map((i) => i.id);
    await actor.deleteEmbeddedDocuments('Item', oldIds);
  }

  const expandAdvancements = params.expandAdvancements !== false;
  const targetLevel = Number(params.level ?? spec.level ?? 0);
  const classLevels = { ...(spec.classLevels || {}), ...(params.classLevels || {}) };
  const maxLevel = params.maxLevel !== undefined && params.maxLevel !== null
    ? Number(params.maxLevel)
    : (targetLevel > 0 ? targetLevel : 20);
  const missingUuids = [];
  const itemsToCreate = [];
  const sourceUuidList = [];
  const processedUuids = new Set();
  const queue = [...(spec.itemsFromUuid || [])];
  const queuedUuids = new Set(queue);
  let grantedCount = 0;
  /** @type {Array<{ originUuid: string, advId: string, uuid: string }>} */
  const grantRecords = [];

  while (queue.length > 0) {
    const uuid = queue.shift();
    if (!uuid || processedUuids.has(uuid)) continue;
    processedUuids.add(uuid);
    try {
      const doc = await globalThis.fromUuid(uuid);
      if (!doc) {
        missingUuids.push(uuid);
        continue;
      }
      const obj = doc.toObject();
      delete obj._id;
      obj._stats = { ...(obj._stats || {}), compendiumSource: obj._stats?.compendiumSource || uuid };
      itemsToCreate.push(obj);
      sourceUuidList.push(uuid);

      if (expandAdvancements && ['class', 'subclass', 'race', 'background'].includes(obj.type)) {
        const advMap = obj.system?.advancement;
        if (advMap && typeof advMap === 'object') {
          const advList = typeof advMap.values === 'function' ? Array.from(advMap.values()) : Object.values(advMap);
          for (const adv of advList) {
            if (!adv || adv.type !== 'ItemGrant') continue;
            const lvl = Number(adv.level ?? 1);
            if (lvl > maxLevel) continue;
            for (const entry of (adv.configuration?.items || [])) {
              const gUuid = typeof entry === 'string' ? entry : entry?.uuid;
              if (!gUuid) continue;
              grantRecords.push({ originUuid: uuid, advId: adv._id, uuid: gUuid });
            }
          }
        }
        const granted = collectAdvancementGrantedUuids(obj, { maxLevel, exclude: processedUuids });
        for (const gUuid of granted) {
          if (processedUuids.has(gUuid) || queuedUuids.has(gUuid)) continue;
          queuedUuids.add(gUuid);
          queue.push(gUuid);
          grantedCount += 1;
        }
      }
    } catch {
      missingUuids.push(uuid);
    }
  }

  for (const rawItem of spec.items || []) {
    const obj = structuredClone(rawItem);
    itemsToCreate.push(obj);
    sourceUuidList.push(null);
  }

  for (const obj of itemsToCreate) {
    if (obj.type === 'class') {
      const ident = obj.system?.identifier;
      const lvl = Number(classLevels[ident] ?? classLevels[obj.name] ?? (targetLevel > 0 ? targetLevel : obj.system?.levels ?? 1));
      if (Number.isFinite(lvl) && lvl >= 1) {
        obj.system = obj.system || {};
        obj.system.levels = lvl;
        const advMap = obj.system.advancement;
        if (advMap && typeof advMap === 'object') {
          const advList = typeof advMap.values === 'function' ? Array.from(advMap.values()) : Object.values(advMap);
          for (const adv of advList) {
            if (!adv || adv.type !== 'HitPoints') continue;
            const existingVal = adv.value && typeof adv.value === 'object' ? Object.keys(adv.value) : [];
            if (existingVal.length === 0) {
              const hpVal = { 1: 'max' };
              for (let l = 2; l <= lvl; l += 1) hpVal[String(l)] = 'avg';
              adv.value = hpVal;
            }
          }
        }
      }
    }
    if (matchesNameOrIdent(obj, spec.equippedNames)) {
      obj.system = obj.system || {};
      obj.system.equipped = true;
    }
    if (obj.type === 'spell') {
      if (matchesNameOrIdent(obj, spec.alwaysPreparedSpells)) {
        obj.system = obj.system || {};
        obj.system.prepared = 2;
        obj.system.method = 'spell';
      } else if (matchesNameOrIdent(obj, spec.preparedSpells)) {
        obj.system = obj.system || {};
        obj.system.prepared = 1;
        obj.system.method = 'spell';
      }
    }
  }

  let createdItems = [];
  let reboundConsumptions = [];
  if (itemsToCreate.length > 0) {
    createdItems = await actor.createEmbeddedDocuments('Item', itemsToCreate);
    const uuidToItemId = new Map();
    for (let i = 0; i < createdItems.length; i += 1) {
      if (sourceUuidList[i] && createdItems[i]?.id) {
        uuidToItemId.set(sourceUuidList[i], createdItems[i].id);
      }
    }
    const createdByOrigin = new Map();
    for (let i = 0; i < createdItems.length; i += 1) {
      if (sourceUuidList[i] && createdItems[i]?.id) createdByOrigin.set(sourceUuidList[i], createdItems[i]);
    }
    // 1) 为 ItemGrant 产出的嵌入 Item 补写 advancementOrigin
    const originPatches = new Map();
    for (const rec of grantRecords) {
      const idx = itemsToCreate.findIndex((o) => o?._stats?.compendiumSource === rec.uuid);
      if (idx >= 0 && createdItems[idx]?.id) {
        const originItem = createdByOrigin.get(rec.originUuid);
        if (originItem) {
          const origin = originItem.id + '.' + rec.advId;
          originPatches.set(createdItems[idx].id, { 'flags.dnd5e.advancementOrigin': origin });
        }
      }
    }
    if (originPatches.size > 0) {
      const patchList = Array.from(originPatches.entries()).map(([id, patch]) => ({ _id: id, ...patch }));
      await actor.updateEmbeddedDocuments('Item', patchList);
    }
    // 2) 为父级 class/subclass/race/background 回写 system.advancement.${advId}.value.added
    const addedByOrigin = new Map();
    for (const rec of grantRecords) {
      const idx = itemsToCreate.findIndex((o) => o?._stats?.compendiumSource === rec.uuid);
      if (idx < 0 || !createdItems[idx]?.id) continue;
      const createdId = createdItems[idx].id;
      if (!addedByOrigin.has(rec.originUuid)) addedByOrigin.set(rec.originUuid, {});
      const byAdv = addedByOrigin.get(rec.originUuid);
      if (!byAdv[rec.advId]) byAdv[rec.advId] = {};
      byAdv[rec.advId][createdId] = rec.uuid;
    }
    for (const [originUuid, byAdv] of addedByOrigin.entries()) {
      const originItem = createdByOrigin.get(originUuid);
      if (!originItem) continue;
      const objNow = originItem.toObject ? originItem.toObject() : originItem;
      const advMapNow = objNow.system?.advancement || {};
      const patches = {};
      for (const [advId, addedMap] of Object.entries(byAdv)) {
        const existingAdded = advMapNow[advId]?.value?.added || {};
        patches['system.advancement.' + advId + '.value.added'] = { ...existingAdded, ...addedMap };
      }
      if (Object.keys(patches).length > 0) {
        await actor.updateEmbeddedDocuments('Item', [{ _id: originItem.id, ...patches }]);
      }
    }
    // 3) 自动应用唯一选项 Size advancement
    const sizeActorUpdate = {};
    for (const ci of createdItems) {
      if (!ci || !ci.id) continue;
      const objNow = ci.toObject ? ci.toObject() : ci;
      const advMapNow = objNow.system?.advancement || {};
      const list = typeof advMapNow.values === 'function' ? Array.from(advMapNow.values()) : Object.values(advMapNow);
      for (const a of list) {
        if (!a || a.type !== 'Size') continue;
        const sizes = Array.from(a.configuration?.sizes || []);
        if (sizes.length === 1 && !(a.value?.size)) {
          const chosen = String(sizes[0]);
          await actor.updateEmbeddedDocuments('Item', [{ _id: ci.id, ['system.advancement.' + a._id + '.value.size']: chosen }]);
          sizeActorUpdate['system.traits.size'] = chosen;
        }
      }
    }
    if (Object.keys(sizeActorUpdate).length > 0) {
      await actor.update(sizeActorUpdate);
    }
    const rebindRes = rebindConsumptionTargets(Array.from(actor.items.values()), uuidToItemId);
    if (rebindRes.updates.length > 0) {
      await actor.updateEmbeddedDocuments('Item', rebindRes.updates);
      reboundConsumptions = rebindRes.rebound;
    }
  }

  const postUpdate = {};
  if (!actor.system?.details?.originalClass) {
    const firstClass = actor.items.find((i) => i.type === 'class');
    if (firstClass) postUpdate['system.details.originalClass'] = firstClass.id;
  }
  if (spec.currency && typeof spec.currency === 'object') {
    postUpdate['system.currency'] = spec.currency;
  }
  if (params.applyTraitGrants !== false) {
    const originTypes = new Set(['class', 'subclass', 'race', 'background']);
    const sources = createdItems.length > 0 ? createdItems : Array.from(actor.items.values());
    for (const it of sources) {
      if (!originTypes.has(it?.type)) continue;
      const obj = typeof it.toObject === 'function' ? it.toObject() : it;
      const advMap = obj.system?.advancement || {};
      const advList = typeof advMap.values === 'function' ? Array.from(advMap.values()) : Object.values(advMap);
      for (const adv of advList) {
        if (!adv || adv.type !== 'Trait') continue;
        if (Number(adv.level ?? 1) > maxLevel) continue;
        for (const gk of Array.from(adv.configuration?.grants || [])) {
          applyTraitKeyToUpdate(actor, gk, postUpdate);
        }
      }
    }
  }
  if (params.refillSlots !== false) {
    Object.assign(postUpdate, collectSpellSlotRefillUpdate(actor));
  }
  const hasExplicitHp = spec.hp !== undefined && spec.hp !== null;
  if (!hasExplicitHp && Number(actor.system?.attributes?.hp?.max || 0) > 0) {
    postUpdate['system.attributes.hp.value'] = Number(actor.system.attributes.hp.max);
  }
  if (Object.keys(postUpdate).length > 0) {
    await actor.update(postUpdate);
  }
  const secondPost = {};
  if (params.refillSlots !== false) {
    Object.assign(secondPost, collectSpellSlotRefillUpdate(actor));
  }
  if (!hasExplicitHp && Number(actor.system?.attributes?.hp?.max || 0) > 0
      && Number(actor.system?.attributes?.hp?.value || 0) < Number(actor.system?.attributes?.hp?.max || 0)) {
    secondPost['system.attributes.hp.value'] = Number(actor.system.attributes.hp.max);
  }
  if (Object.keys(secondPost).length > 0) {
    await actor.update(secondPost);
  }

  // 4) 若有 advancementChoices 则自动应用
  let advancementApplyResult = undefined;
  if (Array.isArray(params.advancementChoices) && params.advancementChoices.length > 0) {
    advancementApplyResult = await handlePcAdvancementApply({ actorId: actor.id, choices: params.advancementChoices, maxLevel });
  }

  // 5) 收集 pendingAdvancements
  const pendingAdvancements = [];
  {
    const originTypes = new Set(['class', 'subclass', 'race', 'background', 'feat']);
    for (const it of actor.items.values()) {
      if (!originTypes.has(it.type)) continue;
      const ito = it.toObject();
      ito.id = it.id;
      for (const a of extractAdvancementChoicesFromItem(ito, maxLevel)) {
        if (a.pending === true) pendingAdvancements.push(a);
      }
    }
  }

  return {
    created,
    docType: 'Actor',
    id: actor.id,
    uuid: actor.uuid,
    name: actor.name,
    folder: actor.folder?.name ?? null,
    embeddedCount: itemsToCreate.length,
    grantedCount,
    reboundConsumptions,
    missingUuids,
    pendingAdvancements,
    ...(advancementApplyResult !== undefined ? { advancementApplyResult } : {}),
    beforeSnapshot,
    summary: summarizeDocument(actor),
  };
}
/** pc.import_from_spec：把人类/外部 Bot 解析出的简洁角色卡规格按名称自动匹配合集包 UUID 并导入 */
/** 收集某查询在世界物品与合集包中的最佳匹配及全部同名/高分候选 */
function rankCandidatesForQuery({ query, subtypeFilter = '', cachedIndexes = [], worldItems = [], preferredPacks = [], packId = '' }) {
  const candidates = [];
  const seen = new Set();
  const sub = String(subtypeFilter || '').toLowerCase();
  const q = String(query || '').trim().toLowerCase();
  if (!q) return candidates;

  if (!packId) {
    for (const row of worldItems) {
      if (sub && String(row.type || '').toLowerCase() !== sub) continue;
      const nm = String(row.name || '').trim().toLowerCase();
      const idt = String(row.system?.identifier || '').trim().toLowerCase();
      let s = 0;
      if (nm === q || idt === q) s = 125;
      else if (nm.startsWith(q) || idt.startsWith(q)) s = 70;
      else if (nm.includes(q) || idt.includes(q)) s = 40;
      if (s > 0 && row.uuid && !seen.has(row.uuid)) {
        seen.add(row.uuid);
        candidates.push({
          query,
          name: row.name,
          type: row.type,
          packId: 'world.items',
          packLabel: '世界物品',
          uuid: row.uuid,
          score: s,
          world: true,
        });
      }
    }
  }

  for (const p of cachedIndexes) {
    if (packId && p.packId !== packId) continue;
    const packMeta = { packLabel: p.packLabel || '', packageName: p.packageName || '', packageTitle: p.packageTitle || '' };
    for (const row of p.rows) {
      if (sub && String(row.type || '').toLowerCase() !== sub) continue;
      const s = scoreCompendiumRow(row, query, p.packId, { preferredPacks, packMeta });
      if (s <= 0) continue;
      const id = row._id || row.id;
      const uuid = row.uuid || `Compendium.${p.packId}.${p.docName}.${id}`;
      if (seen.has(uuid)) continue;
      seen.add(uuid);
      candidates.push({
        query,
        name: row.name,
        type: row.type,
        packId: p.packId,
        packLabel: p.packLabel || p.packId,
        ...(p.packageName ? { packageName: p.packageName } : {}),
        ...(p.packageTitle ? { packageTitle: p.packageTitle } : {}),
        uuid,
        score: s,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score || String(a.packId).localeCompare(String(b.packId)));
  return candidates;
}

function collectWorldItemsForSearch() {
  return Array.from(game.items?.values?.() ?? []).map((it) => ({
    name: it.name,
    type: it.type,
    system: { ...(it.system || {}), identifier: it.system?.identifier || '' },
    uuid: it.uuid,
    _id: it.id,
    _world: true,
  }));
}

export async function handlePcImportFromSpec(params = {}) {
  const preferredPacks = normalizePreferredPacks(params.preferredPacks);
  const cachedIndexes = await getCachedCompendiumIndexes({ docType: 'Item', preferredPacks });
  const worldItems = collectWorldItemsForSearch();

  // 支持按槽位显式 UUID 覆写（高于同名自动检索）
  const explicitOverrides = [
    { uuid: params.raceUuid, subtype: 'race', label: params.raceName || params.raceUuid },
    { uuid: params.backgroundUuid, subtype: 'background', label: params.backgroundName || params.backgroundUuid },
    { uuid: params.classUuid, subtype: 'class', label: params.className || params.classUuid },
    { uuid: params.subclassUuid, subtype: 'subclass', label: params.subclassName || params.subclassUuid },
  ].filter((x) => typeof x.uuid === 'string' && x.uuid.trim());

  const wanted = [];
  if (!params.raceUuid && params.raceName) wanted.push({ query: params.raceName, subtype: 'race' });
  if (!params.backgroundUuid && params.backgroundName) wanted.push({ query: params.backgroundName, subtype: 'background' });
  if (!params.classUuid && params.className) wanted.push({ query: params.className, subtype: 'class' });
  if (!params.subclassUuid && params.subclassName) wanted.push({ query: params.subclassName, subtype: 'subclass' });
  for (const sn of params.spellNames || []) wanted.push({ query: sn, subtype: 'spell' });
  for (const fn of params.featNames || []) wanted.push({ query: fn, subtype: 'feat' });
  for (const itn of params.itemNames || []) wanted.push({ query: itn, subtype: '' });

  const resolved = [];
  const alternatives = [];
  const unmatched = [];
  const matchedUuids = [...(params.itemsFromUuid || [])];

  for (const ov of explicitOverrides) {
    const u = ov.uuid.trim();
    resolved.push({ query: ov.label, name: ov.label, type: ov.subtype, uuid: u, explicit: true, score: 999 });
    if (!matchedUuids.includes(u)) matchedUuids.push(u);
  }

  for (const w of wanted) {
    const ranked = rankCandidatesForQuery({ query: w.query, subtypeFilter: w.subtype, cachedIndexes, worldItems, preferredPacks });
    const hit = ranked[0] || null;
    if (hit) {
      resolved.push(hit);
      if (!matchedUuids.includes(hit.uuid)) matchedUuids.push(hit.uuid);
      if (ranked.length > 1) {
        alternatives.push({
          query: w.query,
          subtype: w.subtype || hit.type,
          chosen: { uuid: hit.uuid, packId: hit.packId, packLabel: hit.packLabel, ...(hit.packageTitle ? { packageTitle: hit.packageTitle } : {}), score: hit.score },
          others: ranked.slice(1, 5).map((c) => ({ uuid: c.uuid, packId: c.packId, packLabel: c.packLabel, ...(c.packageTitle ? { packageTitle: c.packageTitle } : {}), score: c.score })),
        });
      }
    } else {
      unmatched.push(w);
    }
  }

  const assembleRes = await handlePcAssemble({
    actorId: params.actorId,
    name: params.name,
    folderId: params.folderId,
    folderName: params.folderName,
    defaultFolderName: params.defaultFolderName,
    rootFolder: params.rootFolder,
    level: params.level,
    classLevels: params.classLevels,
    advancementChoices: params.advancementChoices,
    replaceItems: Boolean(params.replaceItems),
    expandAdvancements: params.expandAdvancements !== false,
    maxLevel: params.maxLevel ?? params.level ?? 20,
    autoCreateBlank: params.autoCreateBlank !== false,
    applyTraitGrants: params.applyTraitGrants,
    refillSlots: params.refillSlots,
    spec: {
      abilities: params.abilities || {},
      hp: params.hp,
      xp: params.xp,
      img: params.img,
      size: params.size,
      biography: params.biography,
      itemsFromUuid: matchedUuids,
      items: params.customItems || [],
      equippedNames: params.equippedNames,
      preparedSpells: params.preparedSpells,
      alwaysPreparedSpells: params.alwaysPreparedSpells,
      currency: params.currency,
    },
  });

  const actorObj = game.actors.get(assembleRes.id);
  const summaryObj = actorObj ? buildActorSummaryObject(actorObj) : assembleRes.summary;
  return {
    ...assembleRes,
    resolved,
    ...(alternatives.length > 0 ? { alternatives } : {}),
    unmatched,
    markdownSummary: formatActorSummaryMarkdown(summaryObj),
  };
}

/**
 * pc.swap_item：在不推倒重建整张角色卡的情况下，精准替换某个种族/背景/职业/子职/专长条目，
 * 自动级联清理旧条目授予的衍生子特性（advancementOrigin）、嵌入新条目并展开其 ItemGrant/Trait/Size、
 * 重绑跨条目 itemUses 消耗，并返回待选 pendingAdvancements 与其余同名候选 alternatives。
 */
export async function handlePcSwapItem(params = {}) {
  const actor = params.actorId ? game.actors.get(params.actorId) : game.user?.character;
  if (!actor) {
    const err = new Error('找不到目标角色卡');
    err.code = 'ACTOR_NOT_FOUND';
    throw err;
  }
  requireGmOrOwner(actor);

  const oldItemId = String(params.oldItemId || '').trim();
  const oldItemType = String(params.oldItemType || '').trim().toLowerCase();
  const oldItemName = String(params.oldItemName || '').trim().toLowerCase();
  let oldItem = oldItemId ? actor.items.get(oldItemId) : null;
  if (!oldItem && oldItemType) {
    oldItem = actor.items.find((i) => String(i.type || '').toLowerCase() === oldItemType && (!oldItemName || String(i.name || '').trim().toLowerCase() === oldItemName))
      || actor.items.find((i) => String(i.type || '').toLowerCase() === oldItemType && (!oldItemName || String(i.name || '').toLowerCase().includes(oldItemName)))
      || null;
  }
  if (!oldItem && oldItemName) {
    oldItem = actor.items.find((i) => String(i.name || '').trim().toLowerCase() === oldItemName)
      || actor.items.find((i) => String(i.name || '').toLowerCase().includes(oldItemName))
      || null;
  }
  if (!oldItem) {
    const err = new Error(`找不到要替换的旧条目: ${oldItemId || oldItemType || oldItemName}`);
    err.code = 'ITEM_NOT_FOUND';
    throw err;
  }

  const beforeSnapshot = actor.toObject();
  const targetType = String(params.subtype || oldItem.type || '').trim().toLowerCase();
  const preferredPacks = normalizePreferredPacks(params.preferredPacks);
  const packId = String(params.packId || '').trim();
  let newUuid = String(params.newUuid || '').trim();
  let alternatives = [];

  if (!newUuid) {
    const searchName = String(params.newName || oldItem.name || '').trim();
    const cachedIndexes = await getCachedCompendiumIndexes({ docType: 'Item', packId, preferredPacks });
    const worldItems = collectWorldItemsForSearch();
    const ranked = rankCandidatesForQuery({ query: searchName, subtypeFilter: targetType, cachedIndexes, worldItems, preferredPacks, packId });
    if (ranked.length === 0) {
      const err = new Error(`找不到可替换的新条目: ${searchName} (type=${targetType || 'any'})`);
      err.code = 'SOURCE_UUID_NOT_FOUND';
      throw err;
    }
    const chosen = ranked[0];
    newUuid = chosen.uuid;
    if (ranked.length > 1) {
      alternatives = [{
        query: searchName,
        subtype: targetType || chosen.type,
        chosen: { uuid: chosen.uuid, packId: chosen.packId, packLabel: chosen.packLabel, ...(chosen.packageTitle ? { packageTitle: chosen.packageTitle } : {}), score: chosen.score },
        others: ranked.slice(1, 5).map((c) => ({ uuid: c.uuid, packId: c.packId, packLabel: c.packLabel, ...(c.packageTitle ? { packageTitle: c.packageTitle } : {}), score: c.score })),
      }];
    }
  }

  const srcDoc = await globalThis.fromUuid(newUuid);
  if (!srcDoc) {
    const err = new Error(`找不到新条目 UUID: ${newUuid}`);
    err.code = 'SOURCE_UUID_NOT_FOUND';
    throw err;
  }

  const inheritedLevel = oldItem.type === 'class' ? Number(oldItem.system?.levels ?? 1) : 0;
  const maxLevel = params.maxLevel !== undefined && params.maxLevel !== null
    ? Number(params.maxLevel)
    : (Number(params.level || 0) > 0 ? Number(params.level) : (Number(actor.system?.details?.level || 0) || inheritedLevel || 20));
  const expandAdvancements = params.expandAdvancements !== false;
  const cleanupGrantedChildren = params.cleanupGrantedChildren !== false;

  const removedIds = [oldItem.id];
  const removedItems = [{ id: oldItem.id, name: oldItem.name, type: oldItem.type }];
  if (cleanupGrantedChildren) {
    const prefix = `${oldItem.id}.`;
    for (const it of actor.items.values()) {
      if (it.id === oldItem.id) continue;
      const origin = String(it.flags?.dnd5e?.advancementOrigin || '');
      if (origin.startsWith(prefix)) {
        removedIds.push(it.id);
        removedItems.push({ id: it.id, name: it.name, type: it.type });
      }
    }
  }
  await actor.deleteEmbeddedDocuments('Item', removedIds);

  const itemsToCreate = [];
  const sourceUuidList = [];
  const processedUuids = new Set();
  const queue = [newUuid];
  const queuedUuids = new Set(queue);
  const grantRecords = [];
  const missingUuids = [];
  let grantedCount = 0;

  while (queue.length > 0) {
    const uuid = queue.shift();
    if (!uuid || processedUuids.has(uuid)) continue;
    processedUuids.add(uuid);
    try {
      const doc = uuid === newUuid ? srcDoc : await globalThis.fromUuid(uuid);
      if (!doc) { missingUuids.push(uuid); continue; }
      const obj = doc.toObject();
      delete obj._id;
      obj._stats = { ...(obj._stats || {}), compendiumSource: obj._stats?.compendiumSource || uuid };
      if (obj.type === 'class') {
        const lvl = Number(params.level || inheritedLevel || obj.system?.levels || 1);
        if (Number.isFinite(lvl) && lvl >= 1) {
          obj.system = obj.system || {};
          obj.system.levels = lvl;
          const advMap = obj.system.advancement;
          if (advMap && typeof advMap === 'object') {
            const advList = typeof advMap.values === 'function' ? Array.from(advMap.values()) : Object.values(advMap);
            for (const adv of advList) {
              if (!adv || adv.type !== 'HitPoints') continue;
              const existingVal = adv.value && typeof adv.value === 'object' ? Object.keys(adv.value) : [];
              if (existingVal.length === 0) {
                const hpVal = { 1: 'max' };
                for (let l = 2; l <= lvl; l += 1) hpVal[String(l)] = 'avg';
                adv.value = hpVal;
              }
            }
          }
        }
      }
      itemsToCreate.push(obj);
      sourceUuidList.push(uuid);
      if (expandAdvancements && ['class', 'subclass', 'race', 'background'].includes(obj.type)) {
        const advMap = obj.system?.advancement;
        if (advMap && typeof advMap === 'object') {
          const advList = typeof advMap.values === 'function' ? Array.from(advMap.values()) : Object.values(advMap);
          for (const adv of advList) {
            if (!adv || adv.type !== 'ItemGrant') continue;
            if (Number(adv.level ?? 1) > maxLevel) continue;
            for (const entry of (adv.configuration?.items || [])) {
              const gUuid = typeof entry === 'string' ? entry : entry?.uuid;
              if (gUuid) grantRecords.push({ originUuid: uuid, advId: adv._id, uuid: gUuid });
            }
          }
        }
        const granted = collectAdvancementGrantedUuids(obj, { maxLevel, exclude: processedUuids });
        for (const gUuid of granted) {
          if (processedUuids.has(gUuid) || queuedUuids.has(gUuid)) continue;
          queuedUuids.add(gUuid);
          queue.push(gUuid);
          grantedCount += 1;
        }
      }
    } catch {
      missingUuids.push(uuid);
    }
  }

  const createdItems = itemsToCreate.length > 0 ? await actor.createEmbeddedDocuments('Item', itemsToCreate) : [];
  const uuidToItemId = new Map();
  for (let i = 0; i < createdItems.length; i += 1) {
    if (sourceUuidList[i] && createdItems[i]?.id) uuidToItemId.set(sourceUuidList[i], createdItems[i].id);
  }

  if (grantRecords.length > 0 && createdItems.length > 0) {
    const parentAdded = new Map();
    const childOrigins = new Map();
    for (const rec of grantRecords) {
      const originId = uuidToItemId.get(rec.originUuid);
      const childId = uuidToItemId.get(rec.uuid);
      if (!originId || !childId) continue;
      if (!childOrigins.has(childId)) childOrigins.set(childId, `${originId}.${rec.advId}`);
      const pk = `${originId}::${rec.advId}`;
      if (!parentAdded.has(pk)) parentAdded.set(pk, { originId, advId: rec.advId, map: {} });
      parentAdded.get(pk).map[childId] = rec.uuid;
    }
    const patchMap = new Map();
    const ensurePatch = (id) => {
      if (!patchMap.has(id)) patchMap.set(id, { _id: id });
      return patchMap.get(id);
    };
    for (const [childId, originVal] of childOrigins.entries()) {
      ensurePatch(childId)['flags.dnd5e.advancementOrigin'] = originVal;
    }
    for (const { originId, advId, map } of parentAdded.values()) {
      const pDoc = actor.items.get(originId);
      const existingAdded = pDoc?.toObject?.()?.system?.advancement?.[advId]?.value?.added || {};
      ensurePatch(originId)[`system.advancement.${advId}.value.added`] = { ...existingAdded, ...map };
    }
    const updates = Array.from(patchMap.values());
    if (updates.length > 0) await actor.updateEmbeddedDocuments('Item', updates);
  }

  let reboundConsumptions = [];
  const rebindRes = rebindConsumptionTargets(Array.from(actor.items.values()), uuidToItemId);
  if (rebindRes.updates.length > 0) {
    await actor.updateEmbeddedDocuments('Item', rebindRes.updates);
    reboundConsumptions = rebindRes.rebound;
  }

  const actorUpdate = {};
  const rootCreated = createdItems[0] || null;
  if (rootCreated && params.applyTraitGrants !== false) {
    const obj = typeof rootCreated.toObject === 'function' ? rootCreated.toObject() : rootCreated;
    const advMap = obj.system?.advancement || {};
    const advList = typeof advMap.values === 'function' ? Array.from(advMap.values()) : Object.values(advMap);
    for (const adv of advList) {
      if (!adv || Number(adv.level ?? 1) > maxLevel) continue;
      if (adv.type === 'Trait') {
        for (const gk of Array.from(adv.configuration?.grants || [])) applyTraitKeyToUpdate(actor, gk, actorUpdate);
      } else if (adv.type === 'Size') {
        const sizes = Array.from(adv.configuration?.sizes || []);
        if (sizes.length === 1 && sizes[0]) {
          await rootCreated.update({ [`system.advancement.${adv._id}.value.size`]: sizes[0] });
          actorUpdate['system.traits.size'] = sizes[0];
        }
      }
    }
  }
  if (oldItem.type === 'class' && rootCreated && actor.system?.details?.originalClass === oldItem.id) {
    actorUpdate['system.details.originalClass'] = rootCreated.id;
  }
  if (Object.keys(actorUpdate).length > 0) await actor.update(actorUpdate);

  const pendingAdvancements = [];
  if (rootCreated) {
    const obj = typeof rootCreated.toObject === 'function' ? rootCreated.toObject() : rootCreated;
    obj.id = rootCreated.id;
    pendingAdvancements.push(...extractAdvancementChoicesFromItem(obj, maxLevel).filter((a) => a.pending));
  }

  return {
    ok: true,
    actorId: actor.id,
    name: actor.name,
    removedItems,
    createdItem: rootCreated ? { id: rootCreated.id, name: rootCreated.name, type: rootCreated.type, uuid: rootCreated.uuid, sourceUuid: newUuid } : null,
    grantedCount,
    reboundConsumptions,
    missingUuids,
    pendingAdvancements,
    ...(alternatives.length > 0 ? { alternatives } : {}),
    beforeSnapshot,
    summary: summarizeDocument(actor),
  };
}
