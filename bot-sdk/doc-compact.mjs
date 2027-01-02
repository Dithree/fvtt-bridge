/**
 * 大文档原始回执压缩器（供 bot-sdk / MCP 工具 / 外部 Bot 复用）。
 * 剥离 _stats / ownership / sort 与非自动化 UI flags，将 Actor.items 压为索引并支持 itemFilter 精读，
 * 默认限幅 7500 字符防止大角色卡撑爆 LLM 上下文。
 */
export const KEPT_AUTOMATION_FLAG_KEYS = new Set([
  'dnd5e',
  'midi-qol',
  'dae',
  'ActiveAuras',
  'auraeffects',
  'chris-premades',
  'dnd5e-scriptlets',
  'effectmacro',
  'fvtt-bridge',
]);

export const DEFAULT_COMPACT_RAW_LIMIT_CHARS = 7500;

function truncateText(value, maxLen) {
  if (typeof value !== 'string' || value.length <= maxLen) return value;
  return `${value.slice(0, maxLen)}…（已截断，原长 ${value.length} 字符）`;
}

function sanitizeDocFlags(flags) {
  if (!flags || typeof flags !== 'object' || Array.isArray(flags)) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(flags)) {
    if (KEPT_AUTOMATION_FLAG_KEYS.has(k)) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeEmbeddedDoc(doc, descMax = 1200) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return {};
  const out = { ...doc };
  delete out._stats;
  delete out.ownership;
  delete out.sort;
  const keptFlags = sanitizeDocFlags(out.flags);
  if (keptFlags) out.flags = keptFlags;
  else delete out.flags;

  if (out.system && typeof out.system === 'object' && !Array.isArray(out.system)) {
    const sys = { ...out.system };
    if (sys.description && typeof sys.description === 'object' && !Array.isArray(sys.description)) {
      const desc = { ...sys.description };
      if (typeof desc.value === 'string') desc.value = truncateText(desc.value, descMax);
      if (typeof desc.chat === 'string') desc.chat = truncateText(desc.chat, 400);
      if (typeof desc.unidentified === 'string') desc.unidentified = truncateText(desc.unidentified, 400);
      sys.description = desc;
    }
    if (sys.details && typeof sys.details === 'object' && !Array.isArray(sys.details)) {
      const details = { ...sys.details };
      if (details.biography && typeof details.biography === 'object' && !Array.isArray(details.biography)) {
        const bio = { ...details.biography };
        if (typeof bio.value === 'string') bio.value = truncateText(bio.value, 600);
        if (typeof bio.public === 'string') bio.public = truncateText(bio.public, 400);
        details.biography = bio;
      }
      sys.details = details;
    }
    out.system = sys;
  }

  if (Array.isArray(out.effects)) {
    out.effects = out.effects.map((ef) => {
      if (!ef || typeof ef !== 'object' || Array.isArray(ef)) return ef;
      const eObj = { ...ef };
      delete eObj._stats;
      delete eObj.ownership;
      delete eObj.sort;
      const efFlags = sanitizeDocFlags(eObj.flags);
      if (efFlags) eObj.flags = efFlags;
      else delete eObj.flags;
      return eObj;
    });
  }
  return out;
}

function summarizeRawItemIndex(it) {
  const obj = it && typeof it === 'object' ? it : {};
  const sys = obj.system && typeof obj.system === 'object' ? obj.system : {};
  const row = {
    _id: obj._id,
    name: obj.name,
    type: obj.type,
  };
  if (sys.identifier) row.identifier = sys.identifier;
  if (sys.levels !== undefined) row.levels = sys.levels;
  if (sys.equipped !== undefined) row.equipped = sys.equipped;
  if (sys.attuned !== undefined) row.attuned = sys.attuned;
  else if (sys.attunement !== undefined && sys.attunement !== '') row.attunement = sys.attunement;
  if (sys.uses && typeof sys.uses === 'object' && !Array.isArray(sys.uses)) {
    const uses = sys.uses;
    if (uses.max !== undefined && uses.max !== '' && uses.max !== null) {
      row.uses = { value: uses.value ?? null, max: uses.max, spent: uses.spent ?? undefined };
    }
  }
  return row;
}

function compactLongStrings(val, maxLen) {
  if (typeof val === 'string') return truncateText(val, maxLen);
  if (Array.isArray(val)) return val.map((v) => compactLongStrings(v, maxLen));
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = compactLongStrings(v, maxLen);
    }
    return out;
  }
  return val;
}

export function compactRawDocumentResponse(
  res,
  { fullRaw = false, itemFilter = '', maxChars = DEFAULT_COMPACT_RAW_LIMIT_CHARS } = {},
) {
  if (!res?.ok || fullRaw === true || !res.result || typeof res.result !== 'object' || Array.isArray(res.result)) {
    return res;
  }
  const limitChars = Math.max(800, Number(maxChars) || DEFAULT_COMPACT_RAW_LIMIT_CHARS);
  const resultObj = { ...res.result };
  const raw = resultObj.raw;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return res;

  const filterNeedle = typeof itemFilter === 'string' ? itemFilter.trim().toLowerCase() : '';
  const isActor = Array.isArray(raw.items) || resultObj.docType === 'Actor';
  const cleanedRaw = sanitizeEmbeddedDoc(raw, isActor ? 600 : 1200);
  let compacted = false;
  let itemsCompacted = false;
  let hint;

  if (isActor) {
    if (cleanedRaw.prototypeToken && typeof cleanedRaw.prototypeToken === 'object' && !Array.isArray(cleanedRaw.prototypeToken)) {
      const pt = cleanedRaw.prototypeToken;
      const tex = pt.texture && typeof pt.texture === 'object' ? pt.texture : {};
      const sight = pt.sight && typeof pt.sight === 'object' ? pt.sight : {};
      cleanedRaw.prototypeToken = {
        ...(pt.name !== undefined ? { name: pt.name } : {}),
        ...(pt.actorLink !== undefined ? { actorLink: pt.actorLink } : {}),
        ...(pt.disposition !== undefined ? { disposition: pt.disposition } : {}),
        ...(tex.src ? { texture: { src: tex.src } } : {}),
        ...(sight.enabled !== undefined ? { sight: { enabled: sight.enabled } } : {}),
      };
    }

    const origItems = Array.isArray(raw.items) ? raw.items : [];
    const origMatched = Array.isArray(resultObj.matchedItems) ? resultObj.matchedItems : [];
    let matchedItems;
    if (origMatched.length > 0) {
      matchedItems = origMatched.slice(0, 5).map((it) => sanitizeEmbeddedDoc(it, 1200));
    } else if (filterNeedle && origItems.length > 0) {
      matchedItems = origItems
        .filter((it) => {
          const obj = it && typeof it === 'object' ? it : {};
          const sys = obj.system && typeof obj.system === 'object' ? obj.system : {};
          const nm = String(obj.name || '').toLowerCase();
          const idf = String(sys.identifier || '').toLowerCase();
          return nm.includes(filterNeedle) || (idf && idf.includes(filterNeedle));
        })
        .slice(0, 5)
        .map((it) => sanitizeEmbeddedDoc(it, 1200));
    }
    if (matchedItems) resultObj.matchedItems = matchedItems;

    if (origItems.length > 0) {
      cleanedRaw.items = origItems.map((it) => summarizeRawItemIndex(it));
      compacted = true;
      itemsCompacted = true;
      hint = '原始文档已剥离噪声元数据并将 Actor items 压缩为索引；如需单项完整配置，请传 itemFilter="物品关键词" 或按 parentActorId+id 单独读取，确需完整原始 JSON 请传 fullRaw: true。';
    }
  } else {
    compacted = true;
    hint = '原始文档已剥离 _stats/ownership/sort 与非自动化 UI flags 并截断过长描述；确需完整原始 JSON 请传 fullRaw: true。';
  }

  resultObj.raw = cleanedRaw;
  let out = {
    ...res,
    ...(compacted ? { compacted: true } : {}),
    ...(itemsCompacted ? { itemsCompacted: true } : {}),
    ...(hint ? { hint } : {}),
    result: resultObj,
  };

  if (JSON.stringify(out).length > limitChars && isActor && Array.isArray(cleanedRaw.items)) {
    const totalItems = cleanedRaw.items.length;
    if (Array.isArray(resultObj.matchedItems)) {
      resultObj.matchedItems = resultObj.matchedItems.map((it) => compactLongStrings(it, 500));
    }
    const itemsCopy = cleanedRaw.items;
    let keep = itemsCopy.length;
    while (keep > 0 && JSON.stringify(out).length > limitChars) {
      keep = keep > 20 ? Math.floor(keep * 0.6) : Math.max(0, keep - 5);
      cleanedRaw.items = itemsCopy.slice(0, keep);
      resultObj.totalItems = totalItems;
      out = {
        ...out,
        itemsCompacted: true,
        hint: `回执超过 ${limitChars} 字符，items 已裁至前 ${keep}/${totalItems} 项；请改用 itemFilter="物品关键词" 或 parentActorId+id 单独读取。`,
        result: resultObj,
      };
    }
  }

  if (JSON.stringify(out).length > limitChars) {
    if (Array.isArray(resultObj.matchedItems)) {
      resultObj.matchedItems = resultObj.matchedItems.map((it) => compactLongStrings(it, 300));
    }
    resultObj.raw = compactLongStrings(resultObj.raw, 300);
    out = {
      ...out,
      truncated: true,
      hint: `回执超过 ${limitChars} 字符，已进一步截断长文本字段；如需精读单项请用 itemFilter 或 parentActorId+id，确需全文请传 fullRaw: true。`,
      result: resultObj,
    };
  }

  return out;
}
