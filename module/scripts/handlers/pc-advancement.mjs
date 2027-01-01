/**
 * dnd5e 5.3.3 带分支选择的 Advancement 升级向导（纯函数导出便于 Node 离线单测）。
 * 提供：pc.advancement_inspect 与 pc.advancement_apply。
 */
import { summarizeDocument } from './documents.mjs';
import { rebindConsumptionTargets } from './consumption-rebind.mjs';

function requireOwnerOrGm(actor) {
  if (game.user?.isGM) return;
  if (actor && actor.isOwner === true) return;
  const err = new Error('此操作需要 GM 权限或目标角色卡的 OWNER 权限');
  err.code = 'FORBIDDEN_ROLE';
  throw err;
}

/** 纯函数：校验 ASI 加点分配是否符合点数上限与单属性上限 */
export function validateAsiAssignments(assignments = {}, config = {}) {
  const cap = Number(config.cap ?? 2);
  const points = Number(config.points ?? 2);
  const locked = new Set(Array.isArray(config.locked) ? config.locked : []);
  const errors = [];
  let sum = 0;

  for (const [ab, rawDelta] of Object.entries(assignments || {})) {
    const delta = Number(rawDelta);
    if (!Number.isFinite(delta) || delta < 0) {
      errors.push(`属性 ${ab} 的加点值非法: ${rawDelta}`);
      continue;
    }
    if (delta === 0) continue;
    if (locked.has(ab)) {
      errors.push(`属性 ${ab} 已被锁定，不可加点`);
      continue;
    }
    if (delta > cap) {
      errors.push(`属性 ${ab} 加点 ${delta} 超过单属性上限 ${cap}`);
    }
    sum += delta;
  }
  if (sum > points) {
    errors.push(`总加点 ${sum} 超过可用点数上限 ${points}`);
  }
  return { valid: errors.length === 0, totalPoints: sum, maxPoints: points, cap, errors };
}

/** 纯函数：从 Item 对象中提取所有 level <= maxLevel 的 Advancement 分支元数据 */
export function extractAdvancementChoicesFromItem(itemObj, maxLevel = 20) {
  const advMap = itemObj?.system?.advancement;
  if (!advMap) return [];
  const entries = typeof advMap.values === 'function'
    ? Array.from(advMap.values()).map((a) => [a._id || a.id, a])
    : (typeof advMap === 'object' ? Object.entries(advMap) : []);

  const out = [];
  for (const [key, adv] of entries) {
    if (!adv || typeof adv !== 'object') continue;
    const type = String(adv.type || '');
    const cfg = adv.configuration || {};
    const val = adv.value || {};
    const hasExplicitLevel = adv.level !== undefined && adv.level !== null;

    if (type === 'ItemChoice') {
      const choiceEntries = (!hasExplicitLevel && cfg.choices && typeof cfg.choices === 'object')
        ? Object.keys(cfg.choices).map(Number).filter((n) => Number.isFinite(n))
        : [];
      let level = Number(adv.level ?? 1);
      let countNeeded = 0;
      let addedCount = 0;
      if (choiceEntries.length > 0) {
        const eligible = choiceEntries.filter((n) => n <= maxLevel).sort((a, b) => a - b);
        if (eligible.length === 0) continue;
        level = eligible[0];
        for (const k of eligible) {
          const limitObj = cfg.choices[k] ?? cfg.choices[String(k)] ?? null;
          countNeeded += typeof limitObj === 'object' ? Number(limitObj?.count ?? 1) : Number(limitObj ?? 1);
          addedCount += Object.keys(val.added?.[k] || val.added?.[String(k)] || {}).length;
        }
      } else {
        if (level > maxLevel) continue;
        const limitObj = cfg.choices?.[level] ?? cfg.choices?.[String(level)] ?? null;
        countNeeded = typeof limitObj === 'object' ? Number(limitObj?.count ?? 1) : Number(limitObj ?? 1);
        addedCount = Object.keys(val.added?.[level] || val.added?.[String(level)] || {}).length;
      }
      const pool = Array.isArray(cfg.pool) ? cfg.pool.map((p) => (typeof p === 'string' ? p : p?.uuid)).filter(Boolean) : [];
      out.push({
        itemId: itemObj.id || itemObj._id || null,
        itemName: itemObj.name || '',
        itemType: itemObj.type || '',
        advancementId: adv._id || key,
        type,
        level,
        title: adv.title || '条目选择',
        countNeeded,
        pool,
        addedCount,
        pending: addedCount < countNeeded,
      });
      continue;
    }

    const level = Number(adv.level ?? 1);
    if (level > maxLevel) continue;

    if (type === 'Trait') {
      const chosen = Array.from(val.chosen || []);
      const choices = Array.isArray(cfg.choices)
        ? cfg.choices.map((c) => ({ count: Number(c.count ?? 1), pool: Array.from(c.pool || []) }))
        : [];
      const totalNeeded = choices.reduce((acc, c) => acc + c.count, 0);
      out.push({
        itemId: itemObj.id || itemObj._id || null,
        itemName: itemObj.name || '',
        itemType: itemObj.type || '',
        advancementId: adv._id || key,
        type,
        level,
        title: adv.title || '特性/熟练选择',
        grants: Array.from(cfg.grants || []),
        choices,
        chosen,
        pending: totalNeeded > 0 && chosen.length < totalNeeded,
      });
    } else if (type === 'AbilityScoreImprovement') {
      const done = Boolean(val.type === 'asi' || val.type === 'feat' || (val.assignments && Object.keys(val.assignments).length > 0));
      out.push({
        itemId: itemObj.id || itemObj._id || null,
        itemName: itemObj.name || '',
        itemType: itemObj.type || '',
        advancementId: adv._id || key,
        type,
        level,
        title: adv.title || '属性值提升 / 专长',
        points: Number(cfg.points ?? 2),
        cap: Number(cfg.cap ?? 2),
        locked: Array.from(cfg.locked || []),
        fixed: cfg.fixed || {},
        valueType: val.type || null,
        assignments: val.assignments || {},
        pending: !done,
      });
    } else if (type === 'Size') {
      const sizes = Array.from(cfg.sizes || []);
      out.push({
        itemId: itemObj.id || itemObj._id || null,
        itemName: itemObj.name || '',
        itemType: itemObj.type || '',
        advancementId: adv._id || key,
        type,
        level,
        title: adv.title || '体型选择',
        sizes,
        size: val.size || null,
        pending: sizes.length > 1 && !val.size,
      });
    } else if (type === 'ItemGrant' || type === 'ScaleValue') {
      out.push({
        itemId: itemObj.id || itemObj._id || null,
        itemName: itemObj.name || '',
        itemType: itemObj.type || '',
        advancementId: adv._id || key,
        type,
        level,
        title: adv.title || type,
        pending: false,
      });
    }
  }
  return out;
}

function getActorItem(actor, { itemId, itemName }) {
  if (itemId) return actor.items.get(itemId) || null;
  if (itemName) {
    const q = String(itemName).toLowerCase();
    return actor.items.find((i) => String(i.name || '').toLowerCase() === q)
      || actor.items.find((i) => String(i.name || '').toLowerCase().includes(q))
      || null;
  }
  return null;
}

/** 纯函数：规范化 dnd5e trait key（剥离 standard:/art: 等分类前缀，过滤通配符） */
export function normalizeTraitKey(traitKey) {
  const parts = String(traitKey || '').split(':').map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const leaf = parts[parts.length - 1];
  if (!leaf || leaf === '*') return null;
  return { prefix: parts[0], leaf };
}

/** 将 trait key（如 skills:prc、saves:con、languages:standard:celestial、tool:art:calligrapher）映射并累加到 actorUpdate */
export function applyTraitKeyToUpdate(actor, traitKey, actorUpdate) {
  const norm = normalizeTraitKey(traitKey);
  if (!norm) return false;
  const { prefix, leaf } = norm;

  if (prefix === 'skills') {
    actorUpdate[`system.skills.${leaf}.value`] = 1;
    return true;
  }
  if (prefix === 'saves') {
    actorUpdate[`system.abilities.${leaf}.proficient`] = 1;
    return true;
  }
  if (prefix === 'tool') {
    actorUpdate[`system.tools.${leaf}.value`] = 1;
    return true;
  }
  const traitMap = {
    languages: ['languages', 'system.traits.languages.value'],
    weapon: ['weaponProf', 'system.traits.weaponProf.value'],
    armor: ['armorProf', 'system.traits.armorProf.value'],
  };
  if (traitMap[prefix]) {
    const [prop, updatePath] = traitMap[prefix];
    const base = actorUpdate[updatePath] ?? actor?.system?.traits?.[prop]?.value ?? [];
    const set = new Set(Array.from(base));
    set.add(leaf);
    actorUpdate[updatePath] = Array.from(set);
    return true;
  }
  return false;
}

/** pc.advancement_inspect：扫描角色身上所有可配置或未完成的 Advancement 分支项 */
export async function handlePcAdvancementInspect(params = {}) {
  const actor = params.actorId ? game.actors.get(params.actorId) : game.user?.character;
  if (!actor) {
    const err = new Error('找不到目标角色卡');
    err.code = 'ACTOR_NOT_FOUND';
    throw err;
  }
  const maxLevel = Number(params.maxLevel ?? actor.system?.details?.level ?? 20) || 20;
  const originTypes = new Set(['class', 'subclass', 'race', 'background', 'feat']);
  const all = [];

  for (const it of actor.items.values()) {
    if (!originTypes.has(it.type)) continue;
    const obj = it.toObject();
    obj.id = it.id;
    all.push(...extractAdvancementChoicesFromItem(obj, maxLevel));
  }

  return {
    ok: true,
    actorId: actor.id,
    name: actor.name,
    maxLevel,
    total: all.length,
    pendingCount: all.filter((x) => x.pending).length,
    advancements: all,
  };
}

/** pc.advancement_apply：批量应用 Trait / ASI / 专长 / ItemChoice 分支选择 */
export async function handlePcAdvancementApply(params = {}) {
  const actor = params.actorId ? game.actors.get(params.actorId) : game.user?.character;
  if (!actor) {
    const err = new Error('找不到目标角色卡');
    err.code = 'ACTOR_NOT_FOUND';
    throw err;
  }
  requireOwnerOrGm(actor);

  const beforeSnapshot = typeof actor.toObject === 'function' ? actor.toObject() : null;
  const choices = Array.isArray(params.choices) ? params.choices : [];
  const applied = [];
  const errors = [];
  const actorUpdate = {};

  for (const ch of choices) {
    const item = getActorItem(actor, ch);
    if (!item) {
      errors.push({ advancementId: ch.advancementId, code: 'ITEM_NOT_FOUND', message: `找不到载体条目: ${ch.itemId || ch.itemName}` });
      continue;
    }
    const itemObj = item.toObject();
    const advMap = itemObj.system?.advancement || {};
    const advList = Array.isArray(advMap)
      ? advMap
      : (typeof advMap?.values === 'function' ? Array.from(advMap.values()) : Object.values(advMap || {}));
    const adv = (!Array.isArray(advMap) && advMap[ch.advancementId])
      || advList.find((a) => (a?._id || a?.id) === ch.advancementId);
    if (!adv) {
      errors.push({ advancementId: ch.advancementId, code: 'ADVANCEMENT_NOT_FOUND', message: `条目 ${item.name} 上找不到 advancement: ${ch.advancementId}` });
      continue;
    }

    if (adv.type === 'Trait') {
      const selected = Array.isArray(ch.selectedTraits) ? ch.selectedTraits : [];
      const changedKeys = [];
      if (params.applyGrants !== false) {
        for (const gk of Array.from(adv.configuration?.grants || [])) {
          if (applyTraitKeyToUpdate(actor, gk, actorUpdate)) changedKeys.push(gk);
        }
      }
      for (const tk of selected) {
        if (applyTraitKeyToUpdate(actor, tk, actorUpdate)) changedKeys.push(tk);
      }
      await item.update({ [`system.advancement.${adv._id}.value.chosen`]: selected });
      applied.push({ advancementId: adv._id, type: 'Trait', itemName: item.name, selected, changedKeys });
    } else if (adv.type === 'Size') {
      const sizes = Array.from(adv.configuration?.sizes || []);
      const chosenSize = String(ch.size || '').trim();
      if (!chosenSize && sizes.length !== 1) {
        errors.push({ advancementId: adv._id, code: 'SIZE_REQUIRED', message: `Size advancement ${adv._id} 需要指定 size（可选: ${sizes.join('/')}）` });
        continue;
      }
      const useSize = chosenSize || String(sizes[0]);
      if (sizes.length > 0 && !sizes.includes(useSize)) {
        errors.push({ advancementId: adv._id, code: 'INVALID_SIZE', message: `无效的 size: ${useSize}（可选: ${sizes.join('/')}）` });
        continue;
      }
      actorUpdate[`system.traits.size`] = useSize;
      await item.update({ [`system.advancement.${adv._id}.value.size`]: useSize });
      applied.push({ advancementId: adv._id, type: 'Size', itemName: item.name, size: useSize });
    } else if (adv.type === 'AbilityScoreImprovement') {
      if (ch.featUuid) {
        const featDoc = await globalThis.fromUuid(ch.featUuid);
        if (!featDoc) {
          errors.push({ advancementId: adv._id, code: 'FEAT_NOT_FOUND', message: `找不到专长 UUID: ${ch.featUuid}` });
          continue;
        }
        const featObj = featDoc.toObject();
        delete featObj._id;
        featObj._stats = { ...(featObj._stats || {}), compendiumSource: featObj._stats?.compendiumSource || ch.featUuid };
        featObj.flags = {
          ...(featObj.flags || {}),
          dnd5e: { ...(featObj.flags?.dnd5e || {}), advancementOrigin: `${item.id}.${adv._id}` },
        };
        const [created] = await actor.createEmbeddedDocuments('Item', [featObj]);
        await item.update({
          [`system.advancement.${adv._id}.value`]: {
            type: 'feat',
            feat: { [created.id]: ch.featUuid },
          },
        });
        applied.push({ advancementId: adv._id, type: 'ASI:feat', itemName: item.name, featId: created.id, featName: created.name });
      } else {
        const check = validateAsiAssignments(ch.asiAssignments || {}, adv.configuration || {});
        if (!check.valid) {
          errors.push({ advancementId: adv._id, code: 'ASI_LIMIT_EXCEEDED', message: check.errors.join('；') });
          continue;
        }
        for (const [ab, delta] of Object.entries(ch.asiAssignments || {})) {
          const d = Number(delta);
          if (!d) continue;
          const baseVal = Number(actorUpdate[`system.abilities.${ab}.value`] ?? actor.system?.abilities?.[ab]?.value ?? 10);
          actorUpdate[`system.abilities.${ab}.value`] = baseVal + d;
        }
        await item.update({
          [`system.advancement.${adv._id}.value`]: {
            type: 'asi',
            assignments: ch.asiAssignments || {},
          },
        });
        applied.push({ advancementId: adv._id, type: 'ASI:asi', itemName: item.name, assignments: ch.asiAssignments });
      }
    } else if (adv.type === 'ItemChoice') {
      // 允许 configuration.pool 为空（如 2024 人类自由起源专长）直接接收 chosenItemUuids
      const uuids = Array.isArray(ch.chosenItemUuids) ? ch.chosenItemUuids : [];
      const lvl = String(ch.level ?? adv.level ?? 1);
      const addedMap = {};
      const missing = [];
      for (const u of uuids) {
        const src = await globalThis.fromUuid(u);
        if (!src) {
          missing.push(u);
          continue;
        }
        const obj = src.toObject();
        delete obj._id;
        obj._stats = { ...(obj._stats || {}), compendiumSource: obj._stats?.compendiumSource || u };
        obj.flags = {
          ...(obj.flags || {}),
          dnd5e: { ...(obj.flags?.dnd5e || {}), advancementOrigin: `${item.id}.${adv._id}` },
        };
        const [created] = await actor.createEmbeddedDocuments('Item', [obj]);
        addedMap[created.id] = u;
      }
      const existingLvlAdded = adv.value?.added?.[lvl] && typeof adv.value.added[lvl] === 'object'
        ? adv.value.added[lvl]
        : {};
      await item.update({ [`system.advancement.${adv._id}.value.added.${lvl}`]: { ...existingLvlAdded, ...addedMap } });
      applied.push({ advancementId: adv._id, type: 'ItemChoice', itemName: item.name, addedCount: Object.keys(addedMap).length, missing });
    } else {
      errors.push({ advancementId: adv._id, code: 'UNSUPPORTED_ADVANCEMENT', message: `不支持手动分支应用的类型: ${adv.type}` });
    }
  }

  // 新创建的专长/条目自带固定 Trait grants（level <= maxLevel）时一并应用
  {
    const maxLvlForGrants = Number(params.maxLevel ?? actor.system?.details?.level ?? 20) || 20;
    for (const it of actor.items.values()) {
      const isNewChoice = it.flags?.dnd5e?.advancementOrigin && String(it.flags.dnd5e.advancementOrigin).includes('.');
      if (!isNewChoice) continue;
      if (it.type !== 'feat' && it.type !== 'class' && it.type !== 'species' && it.type !== 'race' && it.type !== 'subclass' && it.type !== 'background') continue;
      const obj = it.toObject();
      const advMap = obj.system?.advancement || {};
      const advList = typeof advMap.values === 'function' ? Array.from(advMap.values()) : Object.values(advMap);
      for (const fAdv of advList) {
        if (!fAdv || fAdv.type !== 'Trait') continue;
        if (Number(fAdv.level ?? 1) > maxLvlForGrants) continue;
        for (const gk of Array.from(fAdv.configuration?.grants || [])) {
          applyTraitKeyToUpdate(actor, gk, actorUpdate);
        }
      }
    }
  }

  if (params.applyAllGrants === true) {
    const maxLvl = Number(params.maxLevel ?? actor.system?.details?.level ?? 20) || 20;
    const originTypes = new Set(['class', 'subclass', 'race', 'background', 'feat']);
    for (const it of actor.items.values()) {
      if (!originTypes.has(it.type)) continue;
      const obj = it.toObject();
      const advMap = obj.system?.advancement || {};
      const advList = typeof advMap.values === 'function' ? Array.from(advMap.values()) : Object.values(advMap);
      for (const adv of advList) {
        if (!adv || adv.type !== 'Trait') continue;
        if (Number(adv.level ?? 1) > maxLvl) continue;
        for (const gk of Array.from(adv.configuration?.grants || [])) {
          applyTraitKeyToUpdate(actor, gk, actorUpdate);
        }
      }
    }
  }

  if (Object.keys(actorUpdate).length > 0) {
    await actor.update(actorUpdate);
  }

  let reboundConsumptions = [];
  try {
    const uuidToItemId = new Map();
    for (const it of actor.items.values()) {
      const src = it.flags?.core?.sourceId || it._stats?.compendiumSource || it.toObject?.()._stats?.compendiumSource;
      if (src && it.id) uuidToItemId.set(src, it.id);
    }
    const rebindRes = rebindConsumptionTargets(Array.from(actor.items.values()), uuidToItemId);
    if (rebindRes.updates.length > 0) {
      await actor.updateEmbeddedDocuments('Item', rebindRes.updates);
      reboundConsumptions = rebindRes.rebound;
    }
  } catch { /* 重绑失败不阻断 */ }

  return {
    ok: errors.length === 0,
    id: actor.id,
    uuid: actor.uuid,
    name: actor.name,
    docType: 'Actor',
    actorId: actor.id,
    applied,
    errors,
    reboundConsumptions,
    beforeSnapshot,
    summary: summarizeDocument(actor),
  };
}

/** pc.rebind_consumptions：对指定角色（或当前角色）重绑跨条目 itemUses 消耗引用 */
export async function handlePcRebindConsumptions(params = {}) {
  const actor = params.actorId ? game.actors.get(params.actorId) : game.user?.character;
  if (!actor) {
    const err = new Error('找不到目标角色卡');
    err.code = 'ACTOR_NOT_FOUND';
    throw err;
  }
  requireOwnerOrGm(actor);
  const items = Array.from(actor.items.values());
  const localIds = new Set(items.map((it) => it.id));
  const uuidToItemId = new Map();
  for (const it of items) {
    const src = it.flags?.core?.sourceId || it._stats?.compendiumSource || it.toObject?.()._stats?.compendiumSource;
    if (src && it.id) uuidToItemId.set(src, it.id);
  }
  for (const it of items) {
    const acts = it.system?.activities;
    const list = acts && typeof acts.values === 'function' ? Array.from(acts.values()) : Object.values(acts || {});
    for (const act of list) {
      for (const t of act?.consumption?.targets || []) {
        if (t?.type !== 'itemUses' || !t.target || localIds.has(t.target) || uuidToItemId.has(t.target)) continue;
        if (!String(t.target).startsWith('Compendium.') || typeof globalThis.fromUuid !== 'function') continue;
        try {
          const src = await globalThis.fromUuid(t.target);
          if (!src) continue;
          const srcIdent = String(src.system?.identifier || '').trim().toLowerCase();
          const srcName = String(src.name || '').trim().toLowerCase();
          const hit = items.find((c) => {
            const ci = String(c.system?.identifier || '').trim().toLowerCase();
            const cn = String(c.name || '').trim().toLowerCase();
            return (srcIdent && ci === srcIdent) || (srcName && cn === srcName);
          });
          if (hit) uuidToItemId.set(t.target, hit.id);
        } catch {
          // 忽略无法解析的外部 UUID
        }
      }
    }
  }
  const res = rebindConsumptionTargets(items, uuidToItemId);
  if (res.updates.length > 0) {
    await actor.updateEmbeddedDocuments('Item', res.updates);
  }
  return { ok: true, actorId: actor.id, reboundCount: res.rebound.length, rebound: res.rebound };
}
