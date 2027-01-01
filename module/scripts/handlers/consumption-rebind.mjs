/**
 * 跨条目 itemUses 消耗引用的重绑定工具（独立模块，避免 pc-assembler 与 pc-advancement 循环依赖）。
 * 由 pc-assembler.mjs 抽出：extractPackTail + rebindConsumptionTargets。
 */

export function extractPackTail(uuid) {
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
