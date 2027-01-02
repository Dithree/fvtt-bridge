/**
 * 合集包列表、检索与管理处理器：compendium.list / compendium.search / compendium.manage。
 * 注意：新建 World Compendium 时强制 metadata.id 为 world.<name>，避免 advancement UUID 失效。
 */
import { normalizeEmbeddedIds } from './documents.mjs';

function requireGm() {
  if (!game.user?.isGM) {
    const err = new Error('此操作需要 GM 权限');
    err.code = 'FORBIDDEN_ROLE';
    throw err;
  }
}

function safeGetSetting(ns, key) {
  try {
    return game.settings?.get?.(ns, key) ?? null;
  } catch {
    return null;
  }
}

/**
 * 判断合集包在当前世界/检索通道中是否被隐藏。
 * 默认尊重 Spotlight Omnisearch / Quick Insert 的屏蔽规则（实现策略 2 通道分离）；
 * 若世界未配置上述两项搜索插件规则，或显式传入 respectBrowserHidden=true，则同时尊重 dnd5e 车卡器隐藏设置。
 */
export function isPackHiddenInWorld(pack, opts = {}) {
  if (opts?.includeHidden === true) return false;
  const packId = pack?.collection || pack?.metadata?.id || '';
  if (!packId) return false;

  const spotlight = safeGetSetting('spotlight-omnisearch', 'compendiumConfig');
  const qi = safeGetSetting('quick-insert', 'indexingDisabled');
  const dnd5eCfg = safeGetSetting('dnd5e', 'packSourceConfiguration');

  if (spotlight && typeof spotlight === 'object' && spotlight[packId] === false) return true;

  const role = game.user?.role ?? (game.user?.isGM ? 4 : 1);
  if (Array.isArray(qi?.packs?.[packId]) && qi.packs[packId].includes(role)) return true;

  const hasSearchModuleCfg = Boolean(
    (spotlight && typeof spotlight === 'object' && Object.keys(spotlight).length > 0) ||
    (qi && typeof qi === 'object' && qi.packs && Object.keys(qi.packs).length > 0),
  );
  if ((opts?.respectBrowserHidden === true || !hasSearchModuleCfg) && dnd5eCfg && typeof dnd5eCfg === 'object' && dnd5eCfg[packId] === false) {
    return true;
  }

  if (!game.user?.isGM && pack?.visible === false) return true;
  return false;
}

export async function handleCompendiumList(params = {}) {
  const packs = [];
  let hiddenSkipped = 0;
  for (const pack of game.packs?.values?.() ?? []) {
    if (isPackHiddenInWorld(pack, params)) {
      hiddenSkipped += 1;
      continue;
    }
    packs.push({
      id: pack.collection || pack.metadata?.id,
      name: pack.metadata?.name || '',
      label: pack.metadata?.label || pack.title || '',
      type: pack.metadata?.type || pack.documentName || '',
      packageType: pack.metadata?.packageType || '',
      packageName: pack.metadata?.packageName || '',
      size: pack.index?.size ?? 0,
      locked: Boolean(pack.locked),
    });
  }
  return { total: packs.length, hiddenSkipped, packs };
}

/** 规范化 preferredPacks 数组 */
export function normalizePreferredPacks(preferredPacks) {
  if (!preferredPacks) return [];
  const raw = Array.isArray(preferredPacks) ? preferredPacks : String(preferredPacks).split(',');
  return raw.map((x) => String(x || '').trim()).filter(Boolean);
}

/** 返回命中的 preferredPacks 索引（未命中返回 -1）；匹配 packId / packLabel / packageName / packageTitle */
export function findPreferredPackIndex(packId, preferredPacks = [], packMeta = {}) {
  const prefs = normalizePreferredPacks(preferredPacks);
  if (prefs.length === 0) return -1;
  const hay = [
    packId || '',
    packMeta.packLabel || '',
    packMeta.packageName || '',
    packMeta.packageTitle || '',
  ].join(' ').toLowerCase();
  for (let i = 0; i < prefs.length; i += 1) {
    const needle = prefs[i].toLowerCase();
    if (needle && hay.includes(needle)) return i;
  }
  return -1;
}

/** 是否属于完整 2024 规则模块包（非 dnd5e.* 内置 SRD 精简包） */
function isFull2024ModulePack(pid) {
  if (!pid || pid.startsWith('dnd5e.')) return false;
  return pid.includes('2024') || pid.includes('dnd-players-handbook');
}

/**
 * 通用合集包优先级（零个人硬编码）：
 * 4 = 命中用户/调用方 preferredPacks；
 * 3 = 完整 2024 模块/扩展包（非 dnd5e.* SRD 精简包）；
 * 2 = Foundry 内置 2024 SRD 包（dnd5e.*24）；
 * 1 = world.* 或旧版 dnd5e.*；
 * 0 = 其他。
 */
export function compendiumPackPriority(packId, preferredPacks = [], packMeta = {}) {
  const pid = String(packId || '').toLowerCase();
  if (!pid) return 0;
  if (findPreferredPackIndex(pid, preferredPacks, packMeta) >= 0) return 4;
  if (isFull2024ModulePack(pid)) return 3;
  if (pid.startsWith('dnd5e.') && pid.endsWith('24')) return 2;
  if (pid.startsWith('world.') || pid.startsWith('dnd5e.')) return 1;
  return 0;
}

/**
 * 纯函数：给合集包检索条目打分（完全同名 100 > 前缀 60 > 包含 35；
 * 包分层加权：preferredPacks +(40-idx) / 完整2024模块 +22 / dnd5e.*24 SRD +12 / world. +8）。
 */
export function scoreCompendiumRow(row, query, packId = '', opts = {}) {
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
  const preferredPacks = opts?.preferredPacks || [];
  const packMeta = opts?.packMeta || {
    packLabel: row?.packLabel || '',
    packageName: row?.packageName || '',
    packageTitle: row?.packageTitle || '',
  };
  const prefIdx = findPreferredPackIndex(pid, preferredPacks, packMeta);
  if (prefIdx >= 0) {
    score += Math.max(25, 40 - prefIdx);
  } else if (isFull2024ModulePack(pid)) {
    score += 22;
  } else if (pid.startsWith('dnd5e.') && pid.endsWith('24')) {
    score += 12;
  } else if (pid.startsWith('world.')) {
    score += 8;
  }
  return score;
}

const COMPENDIUM_INDEX_TTL_MS = 60 * 1000;
const COMPENDIUM_INDEX_FIELDS = ['type', 'img', 'system.level', 'system.details.cr', 'system.identifier'];
/** @type {Map<string, { ts: number, rows: any[], docName: string, packLabel: string }>} */
const compendiumIndexCache = new Map();

/** 清空进程内合集包索引缓存（写/删合集包后自动调用） */
export function clearCompendiumIndexCache() {
  compendiumIndexCache.clear();
}

function resolveModuleTitle(packageName) {
  if (!packageName) return '';
  try {
    const mod = game.modules?.get?.(packageName);
    return mod?.title || '';
  } catch {
    return '';
  }
}

function getCachedPackIndex(pack, packId, now = Date.now()) {
  const hit = compendiumIndexCache.get(packId);
  if (hit && now - hit.ts < COMPENDIUM_INDEX_TTL_MS) return Promise.resolve(hit);
  return Promise.resolve(pack.getIndex({ fields: COMPENDIUM_INDEX_FIELDS })).then((index) => {
    const rows = typeof index?.values === 'function' ? Array.from(index.values()) : Object.values(index || {});
    const packageName = pack.metadata?.packageName || '';
    const entry = {
      ts: Date.now(),
      rows,
      docName: pack.documentName || pack.metadata?.type || '',
      packLabel: pack.metadata?.label || pack.title || pack.collection || pack.metadata?.id || packId,
      packageName,
      packageTitle: resolveModuleTitle(packageName),
    };
    compendiumIndexCache.set(packId, entry);
    return entry;
  });
}

/**
 * 按包优先级排序后并发批量拉取合集包索引（60s TTL 进程内缓存）。
 * @returns {Promise<Array<{ packId: string, ts: number, rows: any[], docName: string, packLabel: string }>>}
 */
export async function getCachedCompendiumIndexes({ docType = 'Item', packId = '', concurrency = 8, preferredPacks = [], includeHidden = false, respectBrowserHidden = false } = {}) {
  const filterOpts = { includeHidden, respectBrowserHidden };
  const targets = [];
  if (packId) {
    const p = game.packs?.get?.(packId);
    if (p && !isPackHiddenInWorld(p, filterOpts)) targets.push(p);
  } else {
    for (const p of Array.from(game.packs?.values?.() ?? [])) {
      const dn = p.documentName || p.metadata?.type || '';
      if (docType && dn !== docType) continue;
      if (isPackHiddenInWorld(p, filterOpts)) continue;
      targets.push(p);
    }
  }
  targets.sort((a, b) => {
    const ca = a.collection || a.metadata?.id || '';
    const cb = b.collection || b.metadata?.id || '';
    const metaA = { packLabel: a.metadata?.label || a.title || '', packageName: a.metadata?.packageName || '', packageTitle: resolveModuleTitle(a.metadata?.packageName || '') };
    const metaB = { packLabel: b.metadata?.label || b.title || '', packageName: b.metadata?.packageName || '', packageTitle: resolveModuleTitle(b.metadata?.packageName || '') };
    const pa = compendiumPackPriority(ca, preferredPacks, metaA);
    const pb = compendiumPackPriority(cb, preferredPacks, metaB);
    if (pb !== pa) return pb - pa;
    if (pa === 4) {
      return findPreferredPackIndex(ca, preferredPacks, metaA) - findPreferredPackIndex(cb, preferredPacks, metaB);
    }
    return 0;
  });
  const now = Date.now();
  const out = [];
  const batchSize = Math.max(1, Number(concurrency) || 8);
  for (let i = 0; i < targets.length; i += batchSize) {
    const batch = targets.slice(i, i + batchSize);
    const settled = await Promise.allSettled(batch.map(async (p) => {
      const cid = p.collection || p.metadata?.id || '';
      const entry = await getCachedPackIndex(p, cid, now);
      return { ...entry, packId: cid };
    }));
    for (const s of settled) {
      if (s.status === 'fulfilled' && s.value) out.push(s.value);
    }
  }
  return out;
}

export async function handleCompendiumSearch(params = {}) {
  const docType = String(params.docType || 'Item');
  const subtype = String(params.subtype || '').trim().toLowerCase();
  const query = String(params.query || '').trim().toLowerCase();
  const packId = String(params.packId || '').trim();
  const preferredPacks = normalizePreferredPacks(params.preferredPacks);
  const limit = Math.max(1, Math.min(200, Number(params.limit) || 50));
  const parseCr = (v) => (v === undefined || v === null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const crFilter = parseCr(params.cr);
  const minCr = parseCr(params.minCr);
  const maxCr = parseCr(params.maxCr);

  const indexes = await getCachedCompendiumIndexes({
    docType,
    packId,
    preferredPacks,
    includeHidden: Boolean(params.includeHidden),
    respectBrowserHidden: Boolean(params.respectBrowserHidden),
  });
  const collected = [];

  for (const entry of indexes) {
    const colName = entry.packId || '';
    const packDocName = entry.docName || docType;
    const packLabel = entry.packLabel || colName;
    const packageName = entry.packageName || '';
    const packageTitle = entry.packageTitle || '';
    const packMeta = { packLabel, packageName, packageTitle };
    for (const row of entry.rows || []) {
      const name = String(row.name || '');
      const rowType = String(row.type || '');
      const identifier = String(row.system?.identifier || '');
      // 显式 packId 时不按错误 docType 过滤（避免官方包被误拒）
      if (!packId && docType && packDocName && packDocName !== docType) continue;
      if (subtype && rowType.toLowerCase() !== subtype) continue;
      if (query) {
        const hay = `${name.toLowerCase()} ${identifier.toLowerCase()}`;
        if (!hay.includes(query)) continue;
        const sc = scoreCompendiumRow(row, query, colName, { preferredPacks, packMeta });
        if (sc <= 0) continue;
      }
      const rowCr = parseCr(row.system?.details?.cr);
      if (crFilter !== null && (rowCr === null || rowCr !== crFilter)) continue;
      if (minCr !== null && (rowCr === null || rowCr < minCr)) continue;
      if (maxCr !== null && (rowCr === null || rowCr > maxCr)) continue;

      const id = row._id || row.id;
      const score = query ? scoreCompendiumRow(row, query, colName, { preferredPacks, packMeta }) : 0;
      collected.push({
        id,
        uuid: row.uuid || `Compendium.${colName}.${packDocName}.${id}`,
        name,
        type: rowType,
        docType: packDocName || docType,
        packId: colName,
        packLabel,
        ...(packageName ? { packageName } : {}),
        ...(packageTitle ? { packageTitle } : {}),
        img: row.img || null,
        level: row.system?.level ?? null,
        cr: row.system?.details?.cr ?? null,
        identifier: identifier || null,
        score,
      });
    }
  }

  // 有 query 时按分数排序后再截断 limit（避免先命中无关包就截断丢掉 2024 官方包）
  if (query) {
    collected.sort((a, b) => b.score - a.score || String(a.name).localeCompare(String(b.name)));
  }
  const results = collected.slice(0, limit);
  return { total: results.length, limit, results };
}

function parseCompendiumUuid(uuid) {
  const m = /^Compendium\.([^.]+\.[^.]+)(?:\.([^.]+))?\.([^.]+)$/.exec(String(uuid || '').trim());
  if (!m) return null;
  return { packId: m[1], docType: m[2] || '', entryId: m[3] };
}

function getWorldCollectionForType(docType) {
  const byCollection = game.collections?.get?.(docType);
  if (byCollection) return byCollection;
  const map = {
    Actor: game.actors,
    Item: game.items,
    JournalEntry: game.journal,
    Scene: game.scenes,
    Macro: game.macros,
    RollTable: game.tables,
  };
  return map[docType] || null;
}

function findExistingImportedDoc(worldCol, sourceUuid) {
  if (!worldCol || !sourceUuid) return null;
  for (const doc of worldCol.values?.() ?? []) {
    const statSrc = doc?._stats?.compendiumSource;
    const flagSrc = doc?.flags?.core?.sourceId;
    if (statSrc === sourceUuid || flagSrc === sourceUuid) return doc;
  }
  return null;
}

export async function importCompendiumDocument(params = {}) {
  requireGm();
  const rawUuid = String(params.uuid || '').trim();
  const rawPackId = String(params.packId || '').trim();
  const rawEntryId = String(params.entryId || '').trim();
  const rawName = String(params.name || '').trim();
  const requestedDocType = String(params.docType || '').trim();
  const crFilter = params.cr === undefined || params.cr === null || params.cr === '' || !Number.isFinite(Number(params.cr))
    ? null : Number(params.cr);
  const reuseExisting = params.reuseExisting !== false;
  let pack = null, entryId = rawEntryId, compDoc = null;

  if (rawUuid && rawUuid.startsWith('Compendium.')) {
    const parsed = parseCompendiumUuid(rawUuid);
    if (parsed) { pack = game.packs?.get?.(parsed.packId) || null; entryId = parsed.entryId; }
    if (typeof globalThis.fromUuid === 'function') compDoc = await globalThis.fromUuid(rawUuid).catch(() => null);
    if (!compDoc && pack && entryId) compDoc = await pack.getDocument(entryId).catch(() => null);
  }
  if (!compDoc && rawPackId && entryId) {
    pack = game.packs?.get?.(rawPackId) || null;
    if (pack) compDoc = await pack.getDocument(entryId).catch(() => null);
  }
  if (!compDoc && rawName) {
    const preferredPacks = normalizePreferredPacks(params.preferredPacks);
    const indexes = await getCachedCompendiumIndexes({
      docType: requestedDocType,
      packId: rawPackId,
      preferredPacks,
    });
    let bestMatch = null;
    for (const entry of indexes) {
      const packMeta = {
        packLabel: entry.packLabel || '',
        packageName: entry.packageName || '',
        packageTitle: entry.packageTitle || '',
      };
      for (const row of entry.rows || []) {
        const rawCr = row.system?.details?.cr;
        const rowCr = rawCr === undefined || rawCr === null || rawCr === '' ? null : Number(rawCr);
        if (crFilter !== null && (rowCr === null || rowCr !== crFilter)) continue;
        const sc = scoreCompendiumRow(row, rawName, entry.packId, { preferredPacks, packMeta });
        if (sc <= 0) continue;
        if (!bestMatch || sc > bestMatch.score) {
          bestMatch = { packId: entry.packId, id: row._id || row.id, score: sc };
        }
      }
    }
    if (bestMatch) {
      pack = game.packs?.get?.(bestMatch.packId) || null;
      entryId = bestMatch.id;
      if (pack) compDoc = await pack.getDocument(entryId).catch(() => null);
    }
  }
  if (!compDoc) { const err = new Error(`合集包中未找到目标文档: ${rawUuid || rawName || entryId || '?'}`); err.code = 'NOT_FOUND'; throw err; }

  const docType = compDoc.documentName || pack?.documentName || pack?.metadata?.type || requestedDocType || 'Actor';
  const colName = pack?.collection || pack?.metadata?.id || compDoc.pack || rawPackId || '';
  const resolvedEntryId = compDoc.id || compDoc._id || entryId;
  const sourceUuid = compDoc.uuid || (colName && resolvedEntryId ? `Compendium.${colName}.${docType}.${resolvedEntryId}` : rawUuid);
  const worldCol = getWorldCollectionForType(docType);

  if (reuseExisting) {
    const existing = findExistingImportedDoc(worldCol, sourceUuid);
    if (existing) return { imported: false, reused: true, doc: existing, id: existing.id, uuid: existing.uuid, name: existing.name, docType, sourceUuid, packId: colName };
  }
  const updateData = {};
  if (params.folder || params.folderId) updateData.folder = String(params.folder || params.folderId);
  if (params.rename) updateData.name = String(params.rename);

  let created = null;
  if (worldCol && typeof worldCol.importFromCompendium === 'function' && pack && resolvedEntryId) {
    created = await worldCol.importFromCompendium(pack, resolvedEntryId, updateData, { keepId: Boolean(params.keepId) });
  } else {
    const docClass = worldCol?.documentClass || globalThis[docType] || globalThis.getDocumentClass?.(docType);
    if (!docClass || typeof docClass.create !== 'function') { const err = new Error(`无法导入类型 ${docType} 到世界集合`); err.code = 'UNSUPPORTED_DOC_TYPE'; throw err; }
    const rawData = typeof compDoc.toObject === 'function' ? compDoc.toObject() : structuredClone(compDoc);
    delete rawData._id;
    created = await docClass.create({
      ...rawData, ...updateData,
      _stats: { ...(rawData._stats || {}), compendiumSource: sourceUuid },
      flags: { ...(rawData.flags || {}), core: { ...(rawData.flags?.core || {}), sourceId: sourceUuid } },
    });
  }
  return { imported: true, reused: false, doc: created, id: created.id, uuid: created.uuid, name: created.name, docType, sourceUuid, packId: colName };
}

export async function handleCompendiumManage(params = {}) {
  requireGm();
  const op = String(params.op || '').trim();

  if (op === 'import_entry') {
    const r = await importCompendiumDocument(params);
    return { imported: r.imported, reused: r.reused, id: r.id, uuid: r.uuid, name: r.name, docType: r.docType, sourceUuid: r.sourceUuid, packId: r.packId };
  }

  if (op === 'create_pack') {
    const rawName = String(params.name || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
    if (!rawName) {
      const err = new Error('create_pack 需要有效的 name 参数');
      err.code = 'MISSING_PARAM';
      throw err;
    }
    const worldPackId = `world.${rawName}`;
    const existing = game.packs.get(worldPackId);
    if (existing) {
      return {
        created: false,
        packId: worldPackId,
        label: existing.metadata?.label || existing.title,
        type: existing.documentName,
      };
    }

    const CompClass = globalThis.CompendiumCollection || globalThis.foundry?.documents?.collections?.CompendiumCollection;
    const pack = await CompClass.createCompendium({
      id: worldPackId,
      name: rawName,
      label: String(params.label || rawName),
      type: String(params.docType || 'Item'),
      package: 'world',
      packageType: 'world',
      packageName: 'world',
      path: `packs/${rawName}`,
    });
    clearCompendiumIndexCache();
    return {
      created: true,
      packId: pack.collection || worldPackId,
      label: pack.metadata?.label || params.label || rawName,
      type: pack.documentName || params.docType || 'Item',
    };
  }

  const packId = String(params.packId || (params.name ? `world.${params.name}` : '')).trim();
  const pack = game.packs.get(packId);
  if (!pack) {
    const err = new Error(`找不到合集包: ${packId}`);
    err.code = 'PACK_NOT_FOUND';
    throw err;
  }

  if (op === 'export_pack') {
    const docs = await pack.getDocuments();
    return {
      package: pack.metadata?.name || '',
      metadata: {
        id: pack.collection || pack.metadata?.id,
        name: pack.metadata?.name || '',
        label: pack.metadata?.label || pack.title || '',
        type: pack.documentName || pack.metadata?.type,
        packageType: pack.metadata?.packageType || '',
        packageName: pack.metadata?.packageName || '',
        path: pack.metadata?.path || '',
      },
      type: pack.documentName || pack.metadata?.type,
      folders: Array.from(pack.folders?.values?.() ?? []).map((f) => f.toObject()),
      items: docs.map((d) => d.toObject()),
    };
  }

  if (op === 'upsert_entries') {
    if (pack.locked && typeof pack.configure === 'function') {
      await pack.configure({ locked: false });
    }
    const docClass = pack.documentClass;
    const folderIdMap = new Map();

    // 同步文件夹层级（若提供）
    for (const fData of params.folders || []) {
      const fName = fData.name;
      if (!fName) continue;
      let folder = Array.from(pack.folders?.values?.() ?? []).find((f) => f.name === fName);
      if (!folder) {
        folder = await Folder.create(
          {
            name: fName,
            type: pack.documentName,
            color: fData.color ?? null,
            sort: fData.sort ?? 0,
            folder: fData.folder ? (folderIdMap.get(fData.folder) || fData.folder) : null,
          },
          { pack: pack.collection }
        );
      }
      if (fData._id) folderIdMap.set(fData._id, folder.id);
    }

    const results = [];
    for (const raw of params.entries || []) {
      const data = structuredClone(raw);
      normalizeEmbeddedIds(data);
      if (data.folder && folderIdMap.has(data.folder)) {
        data.folder = folderIdMap.get(data.folder);
      }
      const existing = data._id ? await pack.getDocument(data._id).catch(() => null) : null;
      if (existing) {
        await existing.update(data);
        results.push({ id: existing.id, uuid: existing.uuid, name: existing.name, created: false });
      } else {
        const created = await docClass.create(data, {
          pack: pack.collection,
          keepId: Boolean(data._id && /^[A-Za-z0-9]{16}$/.test(data._id)),
        });
        results.push({ id: created.id, uuid: created.uuid, name: created.name, created: true });
      }
    }
    clearCompendiumIndexCache();
    return { packId: pack.collection, count: results.length, entries: results };
  }

  if (op === 'delete_entry') {
    const entryId = String(params.entryId || '').trim();
    const doc = await pack.getDocument(entryId);
    if (!doc) {
      const err = new Error(`合集包 ${packId} 内找不到条目: ${entryId}`);
      err.code = 'NOT_FOUND';
      throw err;
    }
    const beforeSnapshot = doc.toObject();
    await doc.delete();
    clearCompendiumIndexCache();
    return { deleted: true, packId, entryId, beforeSnapshot };
  }

  const err = new Error(`未知 compendium.manage op: ${op}`);
  err.code = 'UNKNOWN_OP';
  throw err;
}
