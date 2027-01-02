/**
 * 世界发现与检索处理器：world.status、world.search。
 */
const KEY_AUTOMATION_MODULES = [
  'midi-qol',
  'dae',
  'chris-premades',
  'auraeffects',
  'active-auras',
  'ActiveAuras',
  'monks-tokenbar',
  'epic-rolls-5e',
  'barbrawl',
  'tidy5e-sheet',
  'lib-wrapper',
  'socketlib',
  'galaxy-map',
];

function getCollectionByType(docType) {
  switch (docType) {
    case 'Actor': return game.actors;
    case 'Item': return game.items;
    case 'Scene': return game.scenes;
    case 'Macro': return game.macros;
    case 'Folder': return game.folders;
    case 'JournalEntry': return game.journal;
    case 'RollTable': return game.tables;
    default: return null;
  }
}

export async function handleWorldStatus(_params = {}, ctx = {}) {
  const meta = typeof ctx.getSessionMeta === 'function' ? ctx.getSessionMeta() : {};
  const activeModules = {};
  let totalModules = 0;
  let activeCount = 0;
  for (const mod of game.modules?.values?.() ?? []) {
    totalModules += 1;
    if (mod.active) {
      activeCount += 1;
      if (KEY_AUTOMATION_MODULES.includes(mod.id)) {
        activeModules[mod.id] = mod.version || '';
      }
    }
  }

  const packsByType = {};
  let packCount = 0;
  for (const pack of game.packs?.values?.() ?? []) {
    packCount += 1;
    const t = pack.metadata?.type || pack.documentName || 'unknown';
    packsByType[t] = (packsByType[t] || 0) + 1;
  }

  const activeScene = game.scenes?.active || globalThis.canvas?.scene || null;
  return {
    world: {
      id: game.world?.id ?? '',
      title: game.world?.title ?? '',
      foundryVersion: game.version ?? '',
      systemId: game.system?.id ?? '',
      systemVersion: game.system?.version ?? '',
    },
    user: {
      id: game.user?.id ?? null,
      name: game.user?.name ?? '',
      isGM: Boolean(game.user?.isGM),
      characterId: game.user?.character?.id ?? null,
      role: meta.role || (game.user?.isGM ? 'gm' : 'player'),
    },
    activeScene: activeScene
      ? {
          id: activeScene.id,
          name: activeScene.name,
          tokenCount: activeScene.tokens?.size ?? 0,
          wallCount: activeScene.walls?.size ?? 0,
        }
      : null,
    canvasActive: Boolean(globalThis.canvas?.ready && (globalThis.canvas?.app?.ticker?.started || globalThis.canvas?.ticker?.started)),
    modules: {
      total: totalModules,
      active: activeCount,
      keyAutomation: activeModules,
    },
    packs: {
      total: packCount,
      byType: packsByType,
    },
    counts: {
      actors: game.actors?.size ?? 0,
      items: game.items?.size ?? 0,
      scenes: game.scenes?.size ?? 0,
      macros: game.macros?.size ?? 0,
      folders: game.folders?.size ?? 0,
    },
    capabilities: meta.capabilities || [],
  };
}

function getFolderChain(doc) {
  const names = [], ids = [], seen = new Set();
  let cur = doc?.folder ?? null;
  while (cur && typeof cur === "object") {
    const id = String(cur.id || "");
    if (id && seen.has(id)) break;
    if (id) { seen.add(id); ids.push(id); }
    const nm = String(cur.name || "").trim();
    if (nm) names.push(nm);
    cur = cur.folder ?? (cur.folderId && globalThis.game?.folders?.get ? globalThis.game.folders.get(cur.folderId) : null);
  }
  names.reverse(); ids.reverse();
  return { names, ids, path: names.join("/") };
}
function parseOptionalNum(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v); return Number.isFinite(n) ? n : null;
}
export async function handleWorldSearch(params = {}) {
  const docTypes = Array.isArray(params.docTypes) && params.docTypes.length > 0 ? params.docTypes : ["Actor","Item","Scene","Macro","Folder"];
  const query = String(params.query || "").trim().toLowerCase();
  const subtype = String(params.subtype || "").trim().toLowerCase();
  const folderFilter = String(params.folder || "").trim().toLowerCase();
  const folderIdFilter = String(params.folderId || "").trim();
  const crFilter = parseOptionalNum(params.cr);
  const minCr = parseOptionalNum(params.minCr);
  const maxCr = parseOptionalNum(params.maxCr);
  const limit = Math.max(1, Math.min(200, Number(params.limit) || 50));
  const results = [];
  for (const docType of docTypes) {
    const col = getCollectionByType(docType); if (!col) continue;
    for (const doc of col.values()) {
      if (results.length >= limit) break;
      const name = String(doc.name || "");
      const docSubtype = String(doc.type || "");
      const folderName = String(doc.folder?.name || "");
      const chain = getFolderChain(doc);
      const cr = parseOptionalNum(doc.system?.details?.cr);
      if (query && !name.toLowerCase().includes(query) && !String(doc.id || "").toLowerCase().includes(query)) continue;
      if (subtype && docSubtype.toLowerCase() !== subtype) continue;
      if (folderFilter && !chain.path.toLowerCase().includes(folderFilter) && !folderName.toLowerCase().includes(folderFilter)) continue;
      if (folderIdFilter && !chain.ids.includes(folderIdFilter)) continue;
      if (crFilter !== null && (cr === null || cr !== crFilter)) continue;
      if (minCr !== null && (cr === null || cr < minCr)) continue;
      if (maxCr !== null && (cr === null || cr > maxCr)) continue;
      results.push({ id: doc.id, uuid: doc.uuid, name, docType, subtype: docSubtype, folder: folderName || null, folderPath: chain.path || null, folderId: doc.folder?.id ?? null, cr, img: doc.img || doc.thumb || null });
    }
    if (results.length >= limit) break;
  }
  return { total: results.length, limit, results };
}
