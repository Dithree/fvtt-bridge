/**
 * 合集包列表、检索与管理处理器：compendium.list / compendium.search / compendium.manage。
 * 注意：新建 World Compendium 时强制 metadata.id 为 world.<name>，避免 advancement UUID 失效。
 */
function requireGm() {
  if (!game.user?.isGM) {
    const err = new Error('此操作需要 GM 权限');
    err.code = 'FORBIDDEN_ROLE';
    throw err;
  }
}

export async function handleCompendiumList() {
  const packs = [];
  for (const pack of game.packs?.values?.() ?? []) {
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
  return { total: packs.length, packs };
}

export async function handleCompendiumSearch(params = {}) {
  const docType = String(params.docType || 'Item');
  const subtype = String(params.subtype || '').trim().toLowerCase();
  const query = String(params.query || '').trim().toLowerCase();
  const packId = String(params.packId || '').trim();
  const limit = Math.max(1, Math.min(200, Number(params.limit) || 50));
  const parseCr = (v) => (v === undefined || v === null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const crFilter = parseCr(params.cr);
  const minCr = parseCr(params.minCr);
  const maxCr = parseCr(params.maxCr);

  const results = [];
  const targetPacks = packId
    ? [game.packs.get(packId)].filter(Boolean)
    : Array.from(game.packs?.values?.() ?? []).filter((p) => !docType || (p.documentName || p.metadata?.type) === docType);

  for (const pack of targetPacks) {
    let index;
    try {
      index = await pack.getIndex({
        fields: ['type', 'img', 'system.level', 'system.details.cr', 'system.identifier'],
      });
    } catch {
      continue;
    }

    const entries = typeof index.values === 'function' ? index.values() : Object.values(index || {});
    for (const row of entries) {
      if (results.length >= limit) break;
      const name = String(row.name || '');
      const rowType = String(row.type || '');
      const identifier = String(row.system?.identifier || '');
      if (subtype && rowType.toLowerCase() !== subtype) continue;
      if (query && !name.toLowerCase().includes(query) && !identifier.toLowerCase().includes(query)) continue;
      const rowCr = parseCr(row.system?.details?.cr);
      if (crFilter !== null && (rowCr === null || rowCr !== crFilter)) continue;
      if (minCr !== null && (rowCr === null || rowCr < minCr)) continue;
      if (maxCr !== null && (rowCr === null || rowCr > maxCr)) continue;

      const id = row._id || row.id;
      const colName = pack.collection || pack.metadata?.id;
      results.push({
        id,
        uuid: row.uuid || `Compendium.${colName}.${pack.documentName || docType}.${id}`,
        name,
        type: rowType,
        packId: colName,
        packLabel: pack.metadata?.label || pack.title || colName,
        img: row.img || null,
        level: row.system?.level ?? null,
        cr: row.system?.details?.cr ?? null,
        identifier: identifier || null,
      });
    }
    if (results.length >= limit) break;
  }

  return { total: results.length, limit, results };
}

export async function handleCompendiumManage(params = {}) {
  requireGm();
  const op = String(params.op || '').trim();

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
    return { deleted: true, packId, entryId, beforeSnapshot };
  }

  const err = new Error(`未知 compendium.manage op: ${op}`);
  err.code = 'UNKNOWN_OP';
  throw err;
}
