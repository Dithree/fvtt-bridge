/**
 * PC 拼装处理器：pc.assemble + pc.create_blank。
 * 铁律：只写基础 abilities.*.value，通过 fromUuid() 拉取合集包真实条目并嵌入，
 * 支持 expandAdvancements 自动递归展开 ItemGrant 授予特性，不伪造 mod/save/skills 派生值。
 */
import { buildActorSummaryObject, formatActorSummaryMarkdown } from './sheet-summary.mjs';
import { summarizeDocument } from './documents.mjs';
import { applyTraitKeyToUpdate } from './pc-advancement.mjs';

const SOCKET_CHANNEL = 'module.fvtt-bridge';

function requireGmOrOwner(actor) {
  if (game.user?.isGM) return;
  if (actor && actor.isOwner === true) return;
  const err = new Error('此操作需要 GM 权限，或目标角色卡的 OWNER 权限');
  err.code = 'FORBIDDEN_ROLE';
  throw err;
}

/** 纯函数：给合集包检索条目打分（完全同名 > 前缀 > 包含；2024 包与中文常用包加权） */
export function scoreCompendiumRow(row, query, packId = '') {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return 0;
  const name = String(row?.name || '').trim().toLowerCase();
  const ident = String(row?.system?.identifier || row?.identifier || '').trim().toLowerCase();
  let score = 0;

  if (name === q || ident === q) score += 100;
  else if (name.startsWith(q) || ident.startsWith(q)) score += 60;
  else if (name.includes(q) || ident.includes(q)) score += 35;
  else return 0;

  const pid = String(packId || row?.packId || '').toLowerCase();
  if (pid.includes('24') || pid.includes('dnd-players-handbook') || pid.includes('dnd5e_classpack') || pid.includes('dnd5e_collection_2024')) {
    score += 15;
  }
  if (pid.startsWith('world.')) {
    score += 8;
  }
  return score;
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

function extractPackTail(uuid) {
  const m = String(uuid || '').match(/(Item\.[A-Za-z0-9]+)$/);
  return m ? m[1] : null;
}

/** 纯函数：将跨条目 itemUses 的 Compendium UUID / identifier 重绑定为同角色卡上的本地 Item _id */
export function rebindConsumptionTargets(items = [], uuidToItemId = new Map()) {
  const byFullUuid = new Map();
  const byPackTail = new Map();
  const byIdentifier = new Map();
  const localIds = new Set();

  for (const [u, id] of uuidToItemId.entries()) {
    if (!u || !id) continue;
    byFullUuid.set(u, id);
    const tail = extractPackTail(u);
    if (tail && !byPackTail.has(tail)) byPackTail.set(tail, id);
  }

  const plainItems = items.map((it) => {
    const obj = typeof it?.toObject === 'function' ? it.toObject() : it;
    const id = it?.id || obj?._id;
    return { id, obj };
  }).filter((x) => x.id && x.obj);

  for (const { id, obj } of plainItems) {
    localIds.add(id);
    const srcs = [obj._stats?.compendiumSource, obj.flags?.core?.sourceId].filter(Boolean);
    for (const s of srcs) {
      if (!byFullUuid.has(s)) byFullUuid.set(s, id);
      const tail = extractPackTail(s);
      if (tail && !byPackTail.has(tail)) byPackTail.set(tail, id);
    }
    const ident = String(obj.system?.identifier || '').trim().toLowerCase();
    if (ident && !byIdentifier.has(ident)) byIdentifier.set(ident, id);
  }

  const updates = [];
  const rebound = [];
  for (const { id, obj } of plainItems) {
    const advMap = obj.system?.activities;
    if (!advMap || typeof advMap !== 'object') continue;
    const entries = typeof advMap.entries === 'function' ? Array.from(advMap.entries()) : Object.entries(advMap);
    const patch = { _id: id };
    let dirty = false;

    for (const [actKey, act] of entries) {
      if (!act || typeof act !== 'object') continue;
      const targets = act.consumption?.targets;
      if (!Array.isArray(targets) || targets.length === 0) continue;
      const actId = act._id || actKey;
      let actDirty = false;
      const nextTargets = targets.map((t) => {
        if (!t || t.type !== 'itemUses' || !t.target || localIds.has(t.target)) return t;
        const tail = extractPackTail(t.target);
        const resolved = byFullUuid.get(t.target)
          || (tail ? byPackTail.get(tail) : null)
          || byIdentifier.get(String(t.target).trim().toLowerCase())
          || null;
        if (!resolved || resolved === t.target) return t;
        actDirty = true;
        rebound.push({ itemId: id, itemName: obj.name || '', activityId: actId, from: t.target, to: resolved });
        return { ...t, target: resolved };
      });
      if (actDirty) {
        patch[`system.activities.${actId}.consumption.targets`] = nextTargets;
        dirty = true;
      }
    }
    if (dirty) updates.push(patch);
  }
  return { updates, rebound };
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
    let folderId = null;
    if (params.folderName) {
      const existingFolder = game.folders?.find?.((f) => f.name === params.folderName && f.type === 'Actor');
      if (existingFolder) {
        folderId = existingFolder.id;
      } else {
        const createdFolder = await Folder.create({ name: params.folderName, type: 'Actor', parent: null });
        folderId = createdFolder.id;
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
          biography: { value: String(spec.biography || `<p>${name}</p>`), public: '' },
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
      const err = new Error(`GM 已代建角色 ${blank.id}，但本地尚未同步到 game.actors`);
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
  const classLevels = spec.classLevels || {};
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
      if (Number.isFinite(lvl) && lvl > 1) {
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
      && Number(actor.system?.attributes?.hp?.value || 0) < Number(actor.system.attributes.hp.max)) {
    secondPost['system.attributes.hp.value'] = Number(actor.system.attributes.hp.max);
  }
  if (Object.keys(secondPost).length > 0) {
    await actor.update(secondPost);
  }

  return {
    created,
    docType: 'Actor',
    id: actor.id,
    uuid: actor.uuid,
    name: actor.name,
    embeddedCount: itemsToCreate.length,
    grantedCount,
    reboundConsumptions,
    missingUuids,
    beforeSnapshot,
    summary: summarizeDocument(actor),
  };
}

/** pc.import_from_spec：把人类/外部 Bot 解析出的简洁角色卡规格按名称自动匹配合集包 UUID 并导入 */
export async function handlePcImportFromSpec(params = {}) {
  const itemPacks = Array.from(game.packs?.values?.() ?? []).filter((p) => (p.documentName || p.metadata?.type) === 'Item');
  const cachedIndexes = [];
  for (const pack of itemPacks) {
    try {
      const idx = await pack.getIndex({ fields: ['type', 'system.identifier'] });
      const rows = typeof idx.values === 'function' ? Array.from(idx.values()) : Object.values(idx || {});
      cachedIndexes.push({ packId: pack.collection || pack.metadata?.id, docName: pack.documentName || 'Item', rows });
    } catch {
      // 跳过异常包
    }
  }

  function findBestUuid(query, subtypeFilter = '') {
    let best = null;
    let bestScore = 0;
    const sub = String(subtypeFilter || '').toLowerCase();
    for (const p of cachedIndexes) {
      for (const row of p.rows) {
        if (sub && String(row.type || '').toLowerCase() !== sub) continue;
        const s = scoreCompendiumRow(row, query, p.packId);
        if (s > bestScore) {
          bestScore = s;
          const id = row._id || row.id;
          best = {
            query,
            name: row.name,
            type: row.type,
            packId: p.packId,
            uuid: row.uuid || `Compendium.${p.packId}.${p.docName}.${id}`,
            score: s,
          };
        }
      }
    }
    return best;
  }

  const wanted = [];
  if (params.raceName) wanted.push({ query: params.raceName, subtype: 'race' });
  if (params.backgroundName) wanted.push({ query: params.backgroundName, subtype: 'background' });
  if (params.className) wanted.push({ query: params.className, subtype: 'class' });
  if (params.subclassName) wanted.push({ query: params.subclassName, subtype: 'subclass' });
  for (const sn of params.spellNames || []) wanted.push({ query: sn, subtype: 'spell' });
  for (const fn of params.featNames || []) wanted.push({ query: fn, subtype: 'feat' });
  for (const itn of params.itemNames || []) wanted.push({ query: itn, subtype: '' });

  const resolved = [];
  const unmatched = [];
  const matchedUuids = [...(params.itemsFromUuid || [])];

  for (const w of wanted) {
    const hit = findBestUuid(w.query, w.subtype);
    if (hit) {
      resolved.push(hit);
      if (!matchedUuids.includes(hit.uuid)) matchedUuids.push(hit.uuid);
    } else {
      unmatched.push(w);
    }
  }

  const assembleRes = await handlePcAssemble({
    actorId: params.actorId,
    name: params.name,
    folderName: params.folderName,
    replaceItems: Boolean(params.replaceItems),
    expandAdvancements: params.expandAdvancements !== false,
    maxLevel: params.maxLevel ?? params.level ?? 20,
    autoCreateBlank: params.autoCreateBlank !== false,
    spec: {
      abilities: params.abilities || {},
      hp: params.hp,
      xp: params.xp,
      img: params.img,
      size: params.size,
      biography: params.biography,
      itemsFromUuid: matchedUuids,
      items: params.customItems || [],
    },
  });

  const actorObj = game.actors.get(assembleRes.id);
  const summaryObj = actorObj ? buildActorSummaryObject(actorObj) : assembleRes.summary;
  return {
    ...assembleRes,
    resolved,
    unmatched,
    markdownSummary: formatActorSummaryMarkdown(summaryObj),
  };
}
