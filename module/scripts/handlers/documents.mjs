/**
 * 文档读取、写入、安全删除、Undo 快照恢复与 GM 高级操作处理器。
 * 严格遵循 dnd5e 5.3.3 实证坑位：
 * - 运行时效果优先读 token.actor
 * - system.abilities[k].save 为对象 { value, roll }
 * - activities 为嵌入式集合
 * - 非 ZZZ_ 前缀真实 PC 删除硬保护
 */
import { buildActorSummaryObject } from './sheet-summary.mjs';
import { rebindConsumptionTargets } from './consumption-rebind.mjs';
import { importCompendiumDocument } from './compendium.mjs';

function requireGm() {
  if (!game.user?.isGM) {
    const err = new Error('此操作需要 GM 权限');
    err.code = 'FORBIDDEN_ROLE';
    throw err;
  }
}

function getCollection(docType) {
  switch (docType) {
    case 'Actor': return game.actors;
    case 'Item': return game.items;
    case 'Folder': return game.folders;
    case 'Macro': return game.macros;
    case 'Scene': return game.scenes;
    case 'JournalEntry': return game.journal;
    default: return null;
  }
}

function getDocClass(docType) {
  switch (docType) {
    case 'Actor': return globalThis.Actor;
    case 'Item': return globalThis.Item;
    case 'Folder': return globalThis.Folder;
    case 'Macro': return globalThis.Macro;
    case 'JournalEntry': return globalThis.JournalEntry;
    default: return null;
  }
}

function readActivitiesList(itemDoc) {
  const raw = itemDoc?.toObject?.()?.system?.activities ?? itemDoc?.system?.activities;
  if (!raw) return [];
  if (typeof raw.values === 'function') {
    return Array.from(raw.values()).map((a) => ({
      id: a._id || a.id,
      type: a.type,
      name: a.name || a.type,
      activation: a.activation?.type || '',
    }));
  }
  if (typeof raw === 'object') {
    return Object.entries(raw).map(([k, a]) => ({
      id: a?._id || k,
      type: a?.type || '',
      name: a?.name || a?.type || k,
      activation: a?.activation?.type || '',
    }));
  }
  return [];
}

function resolveParentTokenActor(parentTokenId, sceneId = null) {
  if (!parentTokenId) return null;
  const scene = (sceneId ? game.scenes?.get?.(sceneId) : null) || game.scenes?.active || globalThis.canvas?.scene;
  const placeable = globalThis.canvas?.tokens?.get?.(parentTokenId);
  const tokDoc = scene?.tokens?.get?.(parentTokenId);
  return placeable?.actor || tokDoc?.actor || null;
}

async function resolveTargetDocument({ uuid, docType, id, tokenId, parentActorId, parentActorName, parentTokenId, sceneId }) {
  if (parentTokenId && id) {
    const actor = resolveParentTokenActor(parentTokenId, sceneId);
    return actor?.items?.get(id) || null;
  }
  if (tokenId) {
    const actor = resolveParentTokenActor(tokenId, sceneId);
    if (actor) {
      if (id && (!docType || docType === 'Item')) {
        return actor.items?.get(id) || null;
      }
      return actor;
    }
  }
  if (uuid) {
    const resolved = await globalThis.fromUuid(uuid);
    if (resolved) return resolved;
  }
  if (parentActorId && id) {
    const actor = game.actors.get(parentActorId);
    return actor?.items?.get(id) || null;
  }
  if (parentActorName && id) {
    const actor = resolveActorForManage({ actorName: parentActorName });
    return actor?.items?.get(id) || null;
  }
  if (docType && id) {
    return getCollection(docType)?.get(id) || null;
  }
  if (id) {
    return game.actors.get(id) || game.items.get(id) || game.journal?.get?.(id) || game.macros.get(id) || game.folders.get(id) || null;
  }
  return null;
}

export function summarizeDocument(doc) {
  if (!doc) return null;
  const docName = doc.documentName || doc.constructor?.documentName || '';
  if (docName === 'Actor') {
    return buildActorSummaryObject(doc);
  }
  if (docName === 'Item') {
    return {
      id: doc.id,
      uuid: doc.uuid,
      docType: 'Item',
      type: doc.type,
      name: doc.name,
      img: doc.img || null,
      activities: readActivitiesList(doc),
      effects: Array.from(doc.effects?.values?.() ?? []).map((e) => ({
        id: e.id,
        name: e.name,
        transfer: Boolean(e.transfer),
        disabled: Boolean(e.disabled),
      })),
    };
  }
  if (docName === 'JournalEntry') {
    const stripHtml = (s) => String(s || '')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const pages = [];
    let used = 0;
    for (const pg of Array.from(doc.pages?.values?.() ?? [])) {
      if (used >= 8000) break;
      const rawText = stripHtml(pg.text?.content ?? '');
      const text = rawText.slice(0, Math.min(2000, 8000 - used));
      used += text.length;
      pages.push({ id: pg.id, name: pg.name || '', type: pg.type || 'text', text });
    }
    return {
      id: doc.id,
      uuid: doc.uuid,
      docType: 'JournalEntry',
      name: doc.name || '',
      folder: doc.folder?.name || null,
      pageCount: doc.pages?.size ?? pages.length,
      pages,
    };
  }
  return {
    id: doc.id,
    uuid: doc.uuid,
    docType: docName,
    type: doc.type || null,
    name: doc.name || '',
    img: doc.img || null,
  };
}

export async function ensureFolderByName(folderName, folderType, opts = {}) {
  const name = String(folderName || '').trim();
  if (!name) return null;
  const existing = game.folders?.find?.((f) => f.name === name && f.type === folderType);
  if (existing) return existing;
  // Foundry v13 Folder 的父文件夹字段名为 `folder`（旧版 `parent` 会被静默忽略导致建到根目录）
  const payload = { name, type: folderType, folder: opts.parentFolderId ?? null };
  if (opts.color) payload.color = opts.color;
  return await Folder.create(payload);
}

const ID16_RE = /^[A-Za-z0-9]{16}$/;
const ID16_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function makeLocalId16() {
  if (typeof globalThis.foundry?.utils?.randomID === 'function') {
    return globalThis.foundry.utils.randomID(16);
  }
  let out = '';
  for (let i = 0; i < 16; i += 1) {
    out += ID16_CHARS[Math.floor(Math.random() * ID16_CHARS.length)];
  }
  return out;
}

/**
 * 写入前自动规范化内嵌 effects / system.activities / system.advancement 的 16 位 _id 与键名一致性，
 * 杜绝 17 位等非法 _id 导致的 Foundry 半写入与 `Cannot read properties of undefined (reading 'id')`。
 */
export function normalizeEmbeddedIds(data) {
  if (!data || typeof data !== 'object') return;
  const effectIdMap = new Map();

  if (Array.isArray(data.effects)) {
    for (const ef of data.effects) {
      if (!ef || typeof ef !== 'object') continue;
      if (ef._id !== undefined && !ID16_RE.test(String(ef._id))) {
        const oldId = String(ef._id);
        const newId = makeLocalId16();
        effectIdMap.set(oldId, newId);
        ef._id = newId;
      }
    }
  }

  const normalizeMap = (obj, isActivities) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      // Foundry 删除标记（如 { "-=foo": null } 或 { key: null }）原样保留
      if (v === null || k.startsWith('-=')) {
        out[k] = v;
        continue;
      }
      if (typeof v !== 'object') {
        out[k] = v;
        continue;
      }
      const rawId = v._id !== undefined ? String(v._id) : k;
      const validKey = ID16_RE.test(k);
      const validId = ID16_RE.test(rawId);
      const finalId = validKey && validId && k === rawId
        ? k
        : (validId ? rawId : (validKey ? k : makeLocalId16()));
      const entry = { ...v, _id: finalId };
      if (isActivities && Array.isArray(entry.effects) && effectIdMap.size > 0) {
        entry.effects = entry.effects.map((ref) => {
          if (!ref || typeof ref !== 'object') return ref;
          const mapped = ref._id ? effectIdMap.get(String(ref._id)) : undefined;
          return mapped ? { ...ref, _id: mapped } : ref;
        });
      }
      out[finalId] = entry;
    }
    return out;
  };

  if (data.system && typeof data.system === 'object') {
    if (data.system.activities && typeof data.system.activities === 'object' && !Array.isArray(data.system.activities)) {
      data.system.activities = normalizeMap(data.system.activities, true);
    }
    if (data.system.advancement && typeof data.system.advancement === 'object' && !Array.isArray(data.system.advancement)) {
      data.system.advancement = normalizeMap(data.system.advancement, false);
    }
  }
}

/**
 * 嵌入式 Item 写入前，把 consumption.targets[].target 里的 Compendium UUID 或 identifier
 * 自动匹配并重绑为目标 Actor 身上本地 Item 的 16 位 _id。
 */
function rebindDataConsumptionsForActor(data, actor) {
  const acts = data?.system?.activities;
  if (!acts || typeof acts !== 'object' || !actor?.items) return;
  const actorItems = Array.from(actor.items.values?.() ?? []);
  if (!actorItems.length) return;
  const localIds = new Set(actorItems.map((it) => it.id));

  const findLocalMatch = (rawTarget) => {
    const t = String(rawTarget || '').trim();
    if (!t || localIds.has(t)) return null;
    const tLow = t.toLowerCase();
    const isMonkFocusAlias = tLow === 'monks-focus' || tLow.includes('monksfocus') || tLow.includes('monk-focus') || t === '功力' || t === '武僧武功';
    for (const it of actorItems) {
      const ident = String(it.system?.identifier || '').trim().toLowerCase();
      const src = String(it._stats?.compendiumSource || it.flags?.core?.sourceId || '').trim();
      const nameLow = String(it.name || '').trim().toLowerCase();
      if (src && src === t) return it.id;
      if (ident && ident === tLow) return it.id;
      if (isMonkFocusAlias && (ident === 'monks-focus' || nameLow.includes("monk's focus") || nameLow.includes('武僧武功') || nameLow.includes('功力'))) {
        return it.id;
      }
      if (t.startsWith('Compendium.') && nameLow && tLow.endsWith(`.${nameLow}`)) return it.id;
    }
    return null;
  };

  for (const act of Object.values(acts)) {
    if (!act || typeof act !== 'object' || !Array.isArray(act?.consumption?.targets)) continue;
    for (const tg of act.consumption.targets) {
      if (!tg || tg.type !== 'itemUses' || !tg.target) continue;
      const mapped = findLocalMatch(tg.target);
      if (mapped) tg.target = mapped;
    }
  }
}

function requireGmForManage(message = '此操作需要 GM/Assistant GM 权限（请 DM 在 Foundry User Management 将当前 Bot 账号设为 Assistant GM）') {
  if (!game.user?.isGM) {
    const err = new Error(message);
    err.code = 'FORBIDDEN_ROLE';
    throw err;
  }
}

function resolveActorForManage(params = {}) {
  const rawId = String(params.actorId || '').trim();
  const rawName = String(params.actorName || '').trim();
  if (!rawId && !rawName) return game.user?.character || null;
  if (rawId === 'self' || rawName === 'self') return game.user?.character || null;
  if (rawId) {
    const byId = game.actors?.get?.(rawId);
    if (byId) return byId;
  }
  const needle = (rawName || rawId).toLowerCase();
  return Array.from(game.actors?.values?.() ?? []).find(
    (a) => String(a.name || '').trim().toLowerCase() === needle,
  ) || null;
}

function formatManagedToken(pt) {
  return {
    name: pt?.name ?? '',
    width: pt?.width ?? 1,
    height: pt?.height ?? 1,
    texture: {
      src: pt?.texture?.src ?? '',
      scaleX: pt?.texture?.scaleX ?? 1,
      scaleY: pt?.texture?.scaleY ?? 1,
    },
    disposition: pt?.disposition ?? 0,
    actorLink: Boolean(pt?.actorLink),
  };
}

/**
 * 统一角色卡/头像/原型指示物与文件夹管理 RPC（actor.manage）。
 * 修改自身角色头像与指示物允许 Player 权限；改其他角色或文件夹需要 GM/Assistant GM。
 */
export async function handleActorManage(params = {}) {
  const op = String(params.op || 'update_actor').trim();

  if (op === 'list_folders') {
    const type = params.type ? String(params.type) : '';
    const folders = Array.from(game.folders?.values?.() ?? [])
      .filter((f) => !type || f.type === type)
      .map((f) => ({ id: f.id, name: f.name, type: f.type, parentId: f.folder?.id ?? null, color: f.color ?? null }));
    return { ok: true, total: folders.length, folders };
  }

  if (op === 'create_folder') {
    requireGmForManage();
    const name = String(params.name || params.folderName || '').trim();
    if (!name) {
      const err = new Error('缺少文件夹名称 name');
      err.code = 'MISSING_PARAM';
      throw err;
    }
    const type = String(params.type || 'Actor').trim() || 'Actor';
    const folder = await ensureFolderByName(name, type, {
      color: params.color ? String(params.color) : undefined,
      parentFolderId: params.parentFolderId ?? null,
    });
    return {
      ok: true,
      id: folder.id,
      name: folder.name,
      type: folder.type,
      parentId: folder.folder?.id ?? null,
      color: folder.color ?? null,
    };
  }

  if (op === 'rename_folder') {
    requireGmForManage();
    const folderId = String(params.folderId || '').trim();
    const oldName = String(params.oldName || params.folderName || '').trim();
    const newName = String(params.newName || params.name || '').trim();
    const type = params.type ? String(params.type).trim() : '';
    if (!newName) {
      const err = new Error('缺少新文件夹名称 newName');
      err.code = 'MISSING_PARAM';
      throw err;
    }
    const folder = folderId
      ? game.folders?.get?.(folderId)
      : game.folders?.find?.((f) => f.name === oldName && (!type || f.type === type));
    if (!folder) {
      const err = new Error(`找不到目标文件夹: ${folderId || oldName}`);
      err.code = 'NOT_FOUND';
      throw err;
    }
    const prevName = folder.name;
    await folder.update({ name: newName });
    return { ok: true, id: folder.id, oldName: prevName, name: folder.name, type: folder.type };
  }

  const resolveFolderPatch = async () => {
    if (params.folderId === null || params.folderId === '') return { folderId: null, folderName: null };
    if (typeof params.folderId === 'string' && params.folderId.trim()) {
      const fid = params.folderId.trim();
      const f = game.folders?.get?.(fid);
      return { folderId: fid, folderName: f?.name ?? null };
    }
    const fname = String(params.folderName || '').trim();
    if (!fname) return null;
    const found = game.folders?.find?.((f) => f.name === fname && f.type === 'Actor');
    if (found) return { folderId: found.id, folderName: found.name };
    if (params.createFolderIfMissing) {
      const created = await ensureFolderByName(fname, 'Actor');
      return { folderId: created.id, folderName: created.name };
    }
    const err = new Error(`找不到目标 Actor 文件夹: ${fname}（如需自动创建请传 createFolderIfMissing: true）`);
    err.code = 'FOLDER_NOT_FOUND';
    throw err;
  };

  if (op === 'move_to_folder') {
    const actor = resolveActorForManage(params);
    if (!actor) {
      const err = new Error(`找不到目标角色: ${params.actorId || params.actorName || 'self'}`);
      err.code = 'NOT_FOUND';
      throw err;
    }
    requireGmForManage('移动角色到文件夹需要 GM/Assistant GM 权限（请 DM 在 Foundry User Management 将当前 Bot 账号设为 Assistant GM）');
    const resolved = await resolveFolderPatch();
    if (!resolved) {
      const err = new Error('缺少 folderId 或 folderName');
      err.code = 'MISSING_PARAM';
      throw err;
    }
    await actor.update({ folder: resolved.folderId });
    return {
      ok: true,
      id: actor.id,
      uuid: actor.uuid,
      name: actor.name,
      folderId: resolved.folderId,
      folder: resolved.folderName,
    };
  }

  if (op === 'update_actor') {
    const actor = resolveActorForManage(params);
    if (!actor) {
      const err = new Error(`找不到目标角色: ${params.actorId || params.actorName || 'self'}`);
      err.code = 'NOT_FOUND';
      throw err;
    }
    const isSelf = Boolean((game.user?.character?.id && actor.id === game.user.character.id) || actor.isOwner);
    const touchesFolder = params.folderId !== undefined || Boolean(params.folderName);
    if (!isSelf || touchesFolder) {
      requireGmForManage('修改其他角色卡或文件夹需要 GM/Assistant GM 权限（请 DM 在 Foundry User Management 将当前 Bot 账号设为 Assistant GM）');
    }

    const patch = {};
    if (typeof params.name === 'string' && params.name.trim()) {
      patch.name = params.name.trim();
    }
    if (params.system && typeof params.system === 'object' && !Array.isArray(params.system)) {
      patch.system = params.system;
    }
    if (typeof params.img === 'string' && params.img.trim()) {
      patch.img = params.img.trim();
    }
    if (touchesFolder) {
      const resolved = await resolveFolderPatch();
      if (resolved) patch.folder = resolved.folderId;
    }

    const curPt = actor.prototypeToken?.toObject?.() ?? actor.prototypeToken ?? {};
    const ptPatch = {};
    let hasPtPatch = false;
    const mergeObj = (target, src) => {
      if (!src || typeof src !== 'object') return;
      for (const [k, v] of Object.entries(src)) {
        if (v && typeof v === 'object' && !Array.isArray(v) && (k === 'texture' || k === 'sight' || k === 'ring' || k === 'light' || k === 'detectionModes')) {
          target[k] = { ...(curPt[k] || {}), ...(target[k] || {}), ...v };
        } else {
          target[k] = v;
        }
        hasPtPatch = true;
      }
    };
    if (params.prototypeToken && typeof params.prototypeToken === 'object') {
      mergeObj(ptPatch, params.prototypeToken);
    }
    if (typeof params.tokenImg === 'string' && params.tokenImg.trim()) {
      ptPatch.texture = { ...(curPt.texture || {}), ...(ptPatch.texture || {}), src: params.tokenImg.trim() };
      hasPtPatch = true;
    }
    if (params.tokenScale !== undefined && Number.isFinite(Number(params.tokenScale))) {
      const sc = Number(params.tokenScale);
      ptPatch.texture = { ...(curPt.texture || {}), ...(ptPatch.texture || {}), scaleX: sc, scaleY: sc };
      hasPtPatch = true;
    }
    if (params.tokenWidth !== undefined && Number.isFinite(Number(params.tokenWidth))) {
      ptPatch.width = Number(params.tokenWidth);
      hasPtPatch = true;
    }
    if (params.tokenHeight !== undefined && Number.isFinite(Number(params.tokenHeight))) {
      ptPatch.height = Number(params.tokenHeight);
      hasPtPatch = true;
    }
    if (typeof params.tokenName === 'string' && params.tokenName.trim()) {
      ptPatch.name = params.tokenName.trim();
      hasPtPatch = true;
    }
    if (params.disposition !== undefined && Number.isFinite(Number(params.disposition))) {
      ptPatch.disposition = Number(params.disposition);
      hasPtPatch = true;
    }
    if (params.actorLink !== undefined) {
      ptPatch.actorLink = Boolean(params.actorLink);
      hasPtPatch = true;
    }
    if (hasPtPatch) patch.prototypeToken = ptPatch;

    if (Object.keys(patch).length > 0) {
      await actor.update(patch);
    }

    let syncedTokens = 0;
    if (params.syncActiveTokens === true && hasPtPatch) {
      const scene = game.scenes?.active || globalThis.canvas?.scene;
      if (scene?.tokens) {
        const updates = [];
        for (const t of Array.from(scene.tokens.values?.() ?? [])) {
          if (t.actorId !== actor.id) continue;
          const u = { _id: t.id };
          if (ptPatch.name !== undefined) u.name = ptPatch.name;
          if (ptPatch.width !== undefined) u.width = ptPatch.width;
          if (ptPatch.height !== undefined) u.height = ptPatch.height;
          if (ptPatch.disposition !== undefined) u.disposition = ptPatch.disposition;
          if (ptPatch.texture) {
            u.texture = {
              ...(t.texture?.toObject?.() ?? t.texture ?? {}),
              ...(ptPatch.texture.src !== undefined ? { src: ptPatch.texture.src } : {}),
              ...(ptPatch.texture.scaleX !== undefined ? { scaleX: ptPatch.texture.scaleX } : {}),
              ...(ptPatch.texture.scaleY !== undefined ? { scaleY: ptPatch.texture.scaleY } : {}),
            };
          }
          updates.push(u);
        }
        if (updates.length > 0) {
          await scene.updateEmbeddedDocuments('Token', updates);
          syncedTokens = updates.length;
        }
      }
    }

    return {
      ok: true,
      id: actor.id,
      uuid: actor.uuid,
      name: actor.name,
      img: actor.img,
      folder: actor.folder?.name ?? null,
      syncedTokens,
      prototypeToken: formatManagedToken(actor.prototypeToken),
    };
  }

  if (op === 'clone_actor') {
    requireGmForManage('复制角色卡需要 GM/Assistant GM 权限（请 DM 在 Foundry User Management 将当前 Bot 账号设为 Assistant GM）');
    let actor = resolveActorForManage(params);
    let sourceObj = null;
    let clonedFromId = null;
    const rawUuid = String(params.uuid || params.actorId || '').trim();
    if (!actor && rawUuid && /^(Compendium\.|Actor\.)/.test(rawUuid) && typeof globalThis.fromUuid === 'function') {
      const src = await globalThis.fromUuid(rawUuid).catch(() => null);
      if (src) {
        sourceObj = (typeof src.toObject === 'function' ? src.toObject() : structuredClone(src));
        clonedFromId = src.id || sourceObj._id || null;
      }
    }
    if (!actor && !sourceObj) {
      const err = new Error(`找不到源角色: ${params.actorId || params.actorName || params.uuid || 'self'}`);
      err.code = 'NOT_FOUND';
      throw err;
    }
    let targetFolderId = null;
    let targetFolderName = null;
    if (params.folderId !== undefined || params.folderName) {
      const resolved = await resolveFolderPatch();
      if (resolved) {
        targetFolderId = resolved.folderId;
        targetFolderName = resolved.folderName;
      }
    } else {
      const defaultName = typeof params.defaultFolderName === 'string' ? params.defaultFolderName.trim() : '';
      if (defaultName) {
        const defaultFolder = await ensureFolderByName(defaultName, 'Actor');
        targetFolderId = defaultFolder?.id ?? null;
        targetFolderName = defaultFolder?.name ?? null;
      }
    }
    const data = actor ? actor.toObject() : structuredClone(sourceObj);
    delete data._id;
    if (!actor) {
      data._stats = { ...(data._stats || {}), compendiumSource: data._stats?.compendiumSource || rawUuid };
    }
    data.name = String(params.newName || actor?.name || data.name).trim() || data.name;
    data.folder = targetFolderId;
    const created = await globalThis.Actor.create(data);
    let boundToSelf = false;
    if (params.bindToSelf === true && typeof game.user?.update === 'function') {
      await game.user.update({ character: created.id });
      boundToSelf = true;
    }
    return {
      ok: true,
      clonedFromId: actor ? actor.id : clonedFromId,
      id: created.id,
      uuid: created.uuid,
      name: created.name,
      folderId: targetFolderId,
      folder: targetFolderName,
      boundToSelf,
    };
  }

  if (op === 'bind_character') {
    const rawUserId = String(params.userId || '').trim();
    const rawUserName = String(params.userName || '').trim();
    let targetUser = game.user;
    if ((rawUserId && rawUserId !== game.user?.id) || (rawUserName && rawUserName !== game.user?.name)) {
      requireGmForManage('绑定其他用户角色卡需要 GM/Assistant GM 权限');
      targetUser = rawUserId
        ? game.users?.get?.(rawUserId)
        : Array.from(game.users?.values?.() ?? []).find(
          (u) => String(u.name || '').trim().toLowerCase() === rawUserName.toLowerCase(),
        );
      if (!targetUser) {
        const err = new Error(`找不到目标用户: ${rawUserId || rawUserName}`);
        err.code = 'USER_NOT_FOUND';
        throw err;
      }
    }
    if (params.unbind === true) {
      await targetUser.update({ character: null });
      return { ok: true, userId: targetUser.id, userName: targetUser.name, characterId: null, characterName: null };
    }
    const actor = resolveActorForManage(params);
    if (!actor) {
      const err = new Error(`找不到待绑定的角色: ${params.actorId || params.actorName || 'self'}`);
      err.code = 'NOT_FOUND';
      throw err;
    }
    await targetUser.update({ character: actor.id });
    return {
      ok: true,
      userId: targetUser.id,
      userName: targetUser.name,
      characterId: actor.id,
      characterName: actor.name,
    };
  }

  const err = new Error(`未知 actor.manage op: ${op}`);
  err.code = 'UNKNOWN_OP';
  throw err;
}

export async function handleDocumentGet(params = {}) {
  const doc = await resolveTargetDocument(params);
  if (!doc) {
    const err = new Error('找不到目标文档');
    err.code = 'NOT_FOUND';
    throw err;
  }
  const mode = String(params.mode || 'summary');
  if (mode === 'raw') {
    const rawObj = doc.toObject();
    const itemFilter = typeof params.itemFilter === 'string' ? params.itemFilter.trim() : '';
    if (doc.documentName === 'Actor' && itemFilter && Array.isArray(rawObj.items)) {
      const needle = itemFilter.toLowerCase();
      const matchedItems = rawObj.items.filter((it) => {
        const name = String(it?.name || '').toLowerCase();
        const identifier = String(it?.system?.identifier || '').toLowerCase();
        return name.includes(needle) || (identifier && identifier.includes(needle));
      });
      rawObj.items = rawObj.items.map((it) => ({
        _id: it?._id ?? null,
        name: it?.name ?? '',
        type: it?.type ?? '',
        img: it?.img || null,
      }));
      return {
        id: doc.id,
        uuid: doc.uuid,
        docType: doc.documentName,
        itemFilter,
        matchedItems,
        raw: rawObj,
      };
    }
    return {
      id: doc.id,
      uuid: doc.uuid,
      docType: doc.documentName,
      raw: rawObj,
    };
  }
  return {
    id: doc.id,
    uuid: doc.uuid,
    docType: doc.documentName,
    summary: summarizeDocument(doc),
  };
}

export async function handleDocumentUpsert(params = {}) {
  requireGm();
  const docType = String(params.docType || 'Item');
  let parentActorId = params.parentActorId || null;
  const parentTokenId = params.parentTokenId || null;
  let parentTokenActor = null;

  if (parentTokenId) {
    parentTokenActor = resolveParentTokenActor(parentTokenId, params.sceneId);
    if (!parentTokenActor) {
      const err = new Error(`找不到父 Token 对应的运行时 Actor: ${parentTokenId}`);
      err.code = 'PARENT_TOKEN_NOT_FOUND';
      throw err;
    }
    if (!parentActorId) parentActorId = parentTokenActor.id || null;
  }

  // 支持按 parentActorName（含 "self"）解析父角色
  if (!parentTokenActor && !parentActorId && params.parentActorName) {
    const parentActor = resolveActorForManage({ actorName: params.parentActorName });
    if (!parentActor) {
      const err = new Error(`找不到父 Actor: ${params.parentActorName}`);
      err.code = 'PARENT_ACTOR_NOT_FOUND';
      throw err;
    }
    parentActorId = parentActor.id;
  }

  const hasParent = Boolean(parentTokenActor || parentActorId);

  let data = params.data ? structuredClone(params.data) : {};
  if (params.fromUuid) {
    const src = await globalThis.fromUuid(params.fromUuid);
    if (!src) {
      const err = new Error(`找不到源 UUID: ${params.fromUuid}`);
      err.code = 'SOURCE_UUID_NOT_FOUND';
      throw err;
    }
    const srcObj = src.toObject();
    delete srcObj._id;
    srcObj._stats = { ...(srcObj._stats || {}), compendiumSource: srcObj._stats?.compendiumSource || params.fromUuid };
    data = { ...srcObj, ...data };
  }

  // 快捷 img / tokenImg 透传
  const shortcutImg = typeof params.img === 'string' && params.img.trim() ? params.img.trim() : '';
  const shortcutTokenImg = typeof params.tokenImg === 'string' && params.tokenImg.trim() ? params.tokenImg.trim() : '';
  if (shortcutImg && !data.img) {
    data.img = shortcutImg;
  }
  if (docType === 'Actor' && !hasParent) {
    const tokenSrc = shortcutTokenImg || (!data.prototypeToken?.texture?.src ? shortcutImg : '');
    if (tokenSrc) {
      const curPt = data.prototypeToken && typeof data.prototypeToken === 'object' ? data.prototypeToken : {};
      const curTex = curPt.texture && typeof curPt.texture === 'object' ? curPt.texture : {};
      data.prototypeToken = {
        ...curPt,
        texture: { ...curTex, src: tokenSrc },
      };
    }
  }

  // JournalEntry 快捷 content 包装为 pages
  if (docType === 'JournalEntry' && !hasParent) {
    const hasPages = Array.isArray(data.pages) && data.pages.length > 0;
    const rawContent = data.content !== undefined ? data.content : params.content;
    if (!hasPages && rawContent !== undefined && rawContent !== null && String(rawContent).length > 0) {
      data.pages = [{
        name: String(data.name || '正文').trim() || '正文',
        type: 'text',
        text: { content: String(rawContent), format: 1 },
      }];
      delete data.content;
    }
  }

  // 自动解析或创建文件夹（支持 Actor / Item / JournalEntry / Macro）
  const supportsFolder = docType === 'Actor' || docType === 'Item' || docType === 'JournalEntry' || docType === 'Macro';
  if (!hasParent && !data.folder && params.rootFolder !== true) {
    if (params.folderId) {
      data.folder = params.folderId;
    } else if (params.folderName && supportsFolder) {
      const folder = await ensureFolderByName(params.folderName, docType);
      if (folder) data.folder = folder.id;
    }
  }

  // 写入前自动规范化内嵌 activities / effects / advancement 的 16 位 _id
  normalizeEmbeddedIds(data);

  // 嵌入式 Item（挂在指定 Actor 或场景 Token 运行时 Actor 上）
  if (hasParent) {
    const actor = parentTokenActor || game.actors.get(parentActorId);
    if (!actor) {
      const err = new Error(`找不到父 Actor: ${parentActorId}`);
      err.code = 'PARENT_ACTOR_NOT_FOUND';
      throw err;
    }
    const unlinkedNpcWarning = (!parentTokenId && actor.type === 'npc' && actor.prototypeToken?.actorLink === false)
      ? '注意：你修改的是未链接 NPC 的世界原型 Actor，场上已放置的 Token 不会同步变化；若要修改场上怪物实例，请传 parentTokenId（或使用 player.manage_item + tokenId）。'
      : null;
    rebindDataConsumptionsForActor(data, actor);
    const targetId = params.id || data._id;
    const existing = targetId ? actor.items.get(targetId) : null;
    if (existing) {
      const beforeSnapshot = existing.toObject();
      await actor.updateEmbeddedDocuments('Item', [{ ...data, _id: existing.id }]);
      const updated = actor.items.get(existing.id);
      return {
        created: false,
        docType: 'Item',
        parentActorId,
        ...(parentTokenId ? { parentTokenId } : {}),
        ...(unlinkedNpcWarning ? { warning: unlinkedNpcWarning } : {}),
        id: updated.id,
        uuid: updated.uuid,
        name: updated.name,
        beforeSnapshot,
        summary: summarizeDocument(updated),
      };
    }
    const keepId = Boolean(data._id && /^[A-Za-z0-9]{16}$/.test(data._id));
    const [created] = await actor.createEmbeddedDocuments('Item', [data], { keepId });
    const createdType = String(created.type || data.type || '');
    const advOriginTypes = ['class', 'subclass', 'race', 'background'];
    const createdAdvMap = created.system?.advancement || data.system?.advancement || {};
    const hasAdvancement = createdAdvMap && typeof createdAdvMap === 'object'
      && (typeof createdAdvMap.values === 'function' ? Array.from(createdAdvMap.values()).length > 0 : Object.keys(createdAdvMap).length > 0);

    if (advOriginTypes.includes(createdType) && params.expandAdvancements === true) {
      const maxLevel = Number(params.maxLevel ?? params.level ?? actor.system?.details?.level ?? 20) || 20;
      const { applyTraitKeyToUpdate, extractAdvancementChoicesFromItem } = await import('./pc-advancement.mjs');
      const grantedCount = { value: 0 };
      const missingUuids = [];
      const createdItemIds = [];
      // 1) 展开 ItemGrant：写入 compendiumSource、advancementOrigin 与 value.added
      const obj = created.toObject();
      const advMap = obj.system?.advancement || {};
      const advList = typeof advMap.values === 'function' ? Array.from(advMap.values()) : Object.values(advMap);
      for (const adv of advList) {
        if (!adv || adv.type !== 'ItemGrant') continue;
        const lvl = Number(adv.level ?? 1);
        if (lvl > maxLevel) continue;
        const items = adv.configuration?.items || [];
        const toCreate = [];
        for (const entry of items) {
          const uuid = typeof entry === 'string' ? entry : entry?.uuid;
          if (!uuid) continue;
          try {
            const doc = await globalThis.fromUuid(uuid);
            if (!doc) { missingUuids.push(uuid); continue; }
            const childObj = doc.toObject();
            delete childObj._id;
            childObj._stats = { ...(childObj._stats || {}), compendiumSource: childObj._stats?.compendiumSource || uuid };
            childObj.flags = {
              ...(childObj.flags || {}),
              dnd5e: { ...(childObj.flags?.dnd5e || {}), advancementOrigin: `${created.id}.${adv._id}` },
            };
            toCreate.push(childObj);
          } catch { missingUuids.push(uuid); }
        }
        if (toCreate.length === 0) continue;
        const made = await actor.createEmbeddedDocuments('Item', toCreate);
        grantedCount.value += made.length;
        const added = {};
        for (let i = 0; i < made.length; i += 1) {
          added[made[i].id] = toCreate[i]._stats.compendiumSource;
          createdItemIds.push(made[i].id);
        }
        const existingAdded = adv.value?.added || {};
        const mergedAdded = { ...existingAdded, ...added };
        await created.update({ [`system.advancement.${adv._id}.value.added`]: mergedAdded });
      }
      // 2) 应用固定 Trait grants
      const actorUpdate = {};
      for (const adv of advList) {
        if (!adv || adv.type !== 'Trait') continue;
        if (Number(adv.level ?? 1) > maxLevel) continue;
        for (const gk of Array.from(adv.configuration?.grants || [])) {
          applyTraitKeyToUpdate(actor, gk, actorUpdate);
        }
      }
      if (Object.keys(actorUpdate).length > 0) await actor.update(actorUpdate);
      // 3) class 等级 / HitPoints
      if (createdType === 'class') {
        const ident = created.system?.identifier || created.system?.identifier;
        const lvl = Number(params.classLevels?.[ident] ?? params.classLevels?.[created.name] ?? (Number(params.level) > 0 ? Number(params.level) : maxLevel));
        if (Number.isFinite(lvl) && lvl >= 1) {
          const hpPatch = {};
          hpPatch['system.levels'] = lvl;
          const advNow = created.toObject().system?.advancement || {};
          const list2 = typeof advNow.values === 'function' ? Array.from(advNow.values()) : Object.values(advNow);
          for (const a of list2) {
            if (!a || a.type !== 'HitPoints') continue;
            const existingVal = a.value && typeof a.value === 'object' ? Object.keys(a.value) : [];
            if (existingVal.length === 0) {
              const hpVal = { 1: 'max' };
              for (let k = 2; k <= lvl; k += 1) hpVal[String(k)] = 'avg';
              hpPatch[`system.advancement.${a._id}.value`] = hpVal;
            }
          }
          await created.update(hpPatch);
        }
      }
      // 4) 重绑 itemUses 消耗引用
      const uuidToItemId = new Map();
      for (const it of actor.items.values()) {
        const src = it.flags?.core?.sourceId || it._stats?.compendiumSource || it.toObject?.()._stats?.compendiumSource;
        if (src && it.id) uuidToItemId.set(src, it.id);
      }
      uuidToItemId.set(data._stats?.compendiumSource || '', created.id);
      let reboundConsumptions = [];
      try {
        const rebindRes = rebindConsumptionTargets(Array.from(actor.items.values()), uuidToItemId);
        if (rebindRes.updates.length > 0) {
          await actor.updateEmbeddedDocuments('Item', rebindRes.updates);
          reboundConsumptions = rebindRes.rebound;
        }
      } catch { /* 重绑失败不阻断 */ }
      // 5) pendingAdvancements
      const pendingAdvancements = [];
      const originTypes2 = new Set(['class', 'subclass', 'race', 'background', 'feat']);
      for (const it of actor.items.values()) {
        if (!originTypes2.has(it.type)) continue;
        const ito = it.toObject();
        ito.id = it.id;
        for (const adv of extractAdvancementChoicesFromItem(ito, maxLevel)) {
          if (adv.pending === true) pendingAdvancements.push(adv);
        }
      }
      return {
        created: true,
        docType: 'Item',
        parentActorId,
        id: created.id,
        uuid: created.uuid,
        name: created.name,
        beforeSnapshot: null,
        grantedCount: grantedCount.value,
        missingUuids,
        reboundConsumptions,
        pendingAdvancements,
        summary: summarizeDocument(created),
      };
    }

    const result = {
      created: true,
      docType: 'Item',
      parentActorId,
      id: created.id,
      uuid: created.uuid,
      name: created.name,
      beforeSnapshot: null,
      summary: summarizeDocument(created),
    };
    if (advOriginTypes.includes(createdType) && hasAdvancement && params.expandAdvancements !== true) {
      result.hint = '该条目含升级推进项（advancement），如需自动展开特性与熟练，请传 expandAdvancements: true 或使用 pc.assemble / fvtt_pc';
    }
    return result;
  }

  const col = getCollection(docType);
  const DocClass = getDocClass(docType);
  if (!col || !DocClass) {
    const err = new Error(`不支持的 docType: ${docType}`);
    err.code = 'UNSUPPORTED_DOC_TYPE';
    throw err;
  }

  const targetId = params.id || data._id;
  const existing = targetId ? col.get(targetId) : null;
  if (existing) {
    if (docType === 'Actor' && Array.isArray(data.items) && data.items.length > 0) {
      const err = new Error('不要通过 Actor.update({ items }) 硬塞嵌入物品；新建/拼装角色请用 pc.assemble / pc.import_from_spec（fvtt_pc），单个添加请用 document.upsert(parentActorId=...)');
      err.code = 'INVALID_ACTOR_ITEMS_UPDATE';
      throw err;
    }
    const beforeSnapshot = existing.toObject();
    await existing.update(data);
    return {
      created: false,
      docType,
      parentActorId: null,
      id: existing.id,
      uuid: existing.uuid,
      name: existing.name,
      folder: existing.folder?.name ?? null,
      beforeSnapshot,
      summary: summarizeDocument(existing),
    };
  }

  // 新建顶层文档未显式指定文件夹时，若传了 defaultFolderName 则兜底归档
  if (!data.folder && params.rootFolder !== true && params.defaultFolderName && supportsFolder) {
    const folder = await ensureFolderByName(params.defaultFolderName, docType);
    if (folder) data.folder = folder.id;
  }

  const keepId = Boolean(data._id && /^[A-Za-z0-9]{16}$/.test(data._id));
  const created = await DocClass.create(data, { keepId });
  return {
    created: true,
    docType,
    parentActorId: null,
    id: created.id,
    uuid: created.uuid,
    name: created.name,
    folder: created.folder?.name ?? null,
    beforeSnapshot: null,
    summary: summarizeDocument(created),
  };
}

export async function handleDocumentDelete(params = {}) {
  requireGm();
  const doc = await resolveTargetDocument(params);
  if (!doc) {
    const err = new Error('找不到待删除文档');
    err.code = 'NOT_FOUND';
    throw err;
  }
  const docType = doc.documentName;
  const isRealPc = docType === 'Actor' && doc.type === 'character' && !String(doc.name || '').startsWith('ZZZ_');
  if (isRealPc && params.confirmRealEntity !== true) {
    const err = new Error('拒绝删除非 ZZZ_ 前缀的真实玩家角色卡，如需删除请显式传 confirmRealEntity: true');
    err.code = 'REAL_PC_PROTECTED';
    err.details = { id: doc.id, name: doc.name };
    throw err;
  }

  const beforeSnapshot = doc.toObject();
  const info = { id: doc.id, uuid: doc.uuid, name: doc.name, docType };
  await doc.delete();
  return { deleted: true, ...info, beforeSnapshot };
}

export async function handleDocumentRestoreSnapshot(params = {}) {
  requireGm();
  const snap = params.snapshot;
  if (!snap || typeof snap !== 'object') {
    const err = new Error('缺少 snapshot 对象');
    err.code = 'MISSING_PARAM';
    throw err;
  }

  const docType = snap.docType || 'Item';
  const parentActorId = snap.parentActorId || null;
  const parentTokenId = snap.parentTokenId || null;
  const before = snap.beforeSnapshot;

  // 撤销「新建」：删除对应新建文档（跳过真实 PC 保护）
  if (before === null || before === undefined) {
    const doc = await resolveTargetDocument({
      uuid: snap.uuid,
      docType,
      id: snap.afterId || snap.id,
      parentActorId,
      parentTokenId,
    });
    if (!doc) return { restored: true, action: 'already-absent' };
    await doc.delete();
    return { restored: true, action: 'deleted-created', id: doc.id, docType };
  }

  // 撤销「更新/删除」：更新现有文档或按 keepId 重建
  if (parentTokenId || parentActorId) {
    const actor = parentTokenId
      ? resolveParentTokenActor(parentTokenId)
      : game.actors.get(parentActorId);
    if (!actor) {
      const err = new Error(`找不到父 Actor: ${parentTokenId || parentActorId}`);
      err.code = 'PARENT_ACTOR_NOT_FOUND';
      throw err;
    }
    const existing = actor.items.get(before._id || snap.id);
    if (existing) {
      await actor.updateEmbeddedDocuments('Item', [before]);
      return { restored: true, action: 'updated-embedded', id: existing.id };
    }
    const [created] = await actor.createEmbeddedDocuments('Item', [before], { keepId: true });
    return { restored: true, action: 'recreated-embedded', id: created.id };
  }

  const col = getCollection(docType);
  const DocClass = getDocClass(docType);
  if (!col || !DocClass) {
    const err = new Error(`不支持恢复的 docType: ${docType}`);
    err.code = 'UNSUPPORTED_DOC_TYPE';
    throw err;
  }
  const existing = col.get(before._id || snap.id);
  if (existing) {
    await existing.update(before);
    return { restored: true, action: 'updated', id: existing.id, uuid: existing.uuid };
  }
  const created = await DocClass.create(before, { keepId: true });
  return { restored: true, action: 'recreated', id: created.id, uuid: created.uuid };
}

export async function handleGmOp(params = {}, ctx = {}) {
  const op = String(params.op || '').trim();

  if (op === 'list_folders') {
    const type = params.type ? String(params.type) : '';
    const folders = Array.from(game.folders?.values?.() ?? [])
      .filter((f) => !type || f.type === type)
      .map((f) => ({ id: f.id, name: f.name, type: f.type, parentId: f.folder?.id ?? null, color: f.color ?? null }));
    return { total: folders.length, folders };
  }

  if (op === 'ensure_folder') {
    requireGm();
    const folder = await ensureFolderByName(params.name, params.type || 'Actor');
    return { id: folder.id, name: folder.name, type: folder.type };
  }

  if (op === 'inspect_token_effects') {
    const scene = (params.sceneId ? game.scenes.get(params.sceneId) : null) || game.scenes?.active || globalThis.canvas?.scene;
    if (!scene) {
      const err = new Error('当前无活跃场景');
      err.code = 'NO_SCENE';
      throw err;
    }
    const placeable = params.tokenId ? globalThis.canvas?.tokens?.get?.(params.tokenId) : null;
    const tokDoc = params.tokenId ? scene.tokens?.get?.(params.tokenId) : null;
    const actor = placeable?.actor || tokDoc?.actor;
    if (!actor) {
      const err = new Error(`找不到 Token 对应的运行时 actor: ${params.tokenId}`);
      err.code = 'NOT_FOUND';
      throw err;
    }
    return {
      tokenId: params.tokenId,
      actorId: actor.id,
      name: actor.name,
      hp: actor.system?.attributes?.hp ?? null,
      effects: Array.from(actor.effects?.values?.() ?? []).map((e) => ({
        id: e.id,
        name: e.name,
        disabled: Boolean(e.disabled),
        statuses: Array.from(e.statuses || []),
        origin: e.origin || null,
        changes: e.changes || [],
      })),
    };
  }

  if (op === 'get_module_setting') {
    const moduleId = String(params.moduleId || '').trim();
    const key = String(params.key || '').trim();
    if (!moduleId || !key) {
      const err = new Error('需要 moduleId 和 key');
      err.code = 'MISSING_PARAM';
      throw err;
    }
    return { moduleId, key, value: game.settings.get(moduleId, key) };
  }

  if (op === 'set_canvas_mode') {
    if (typeof ctx.setCanvasMode === 'function') {
      return await ctx.setCanvasMode(params.enabled);
    }
    return { canvasActive: Boolean(globalThis.canvas?.ready && globalThis.canvas?.scene) };
  }

  if (op === 'rebind_consumptions') {
    requireGm();
    const actor = params.actorId ? game.actors.get(params.actorId) : null;
    if (!actor) {
      const err = new Error(`找不到目标 Actor: ${params.actorId}`);
      err.code = 'ACTOR_NOT_FOUND';
      throw err;
    }
    const items = Array.from(actor.items.values());
    const extraUuidMap = new Map();
    const localIds = new Set(items.map((it) => it.id));
    for (const it of items) {
      const acts = it.system?.activities;
      const list = acts && typeof acts.values === 'function' ? Array.from(acts.values()) : Object.values(acts || {});
      for (const act of list) {
        for (const t of act?.consumption?.targets || []) {
          if (t?.type !== 'itemUses' || !t.target || localIds.has(t.target) || extraUuidMap.has(t.target)) continue;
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
            if (hit) extraUuidMap.set(t.target, hit.id);
          } catch {
            // 忽略无法解析的外部 UUID
          }
        }
      }
    }
    const res = rebindConsumptionTargets(items, extraUuidMap);
    if (res.updates.length > 0) {
      await actor.updateEmbeddedDocuments('Item', res.updates);
    }
    return {
      ok: true,
      actorId: actor.id,
      name: actor.name,
      reboundCount: res.rebound.length,
      rebound: res.rebound,
    };
  }

  if (op === 'request_roll') {
    requireGm();
    const rollType = String(params.rollType || 'save').toLowerCase();
    const key = String(params.key || 'con').trim();
    const dc = params.dc !== undefined && params.dc !== null ? Number(params.dc) : null;
    const flavor = String(params.flavor || '').trim();
    const scene = (params.sceneId ? game.scenes.get(params.sceneId) : null) || game.scenes?.active || globalThis.canvas?.scene;

    const targetDocs = [];
    for (const tid of Array.isArray(params.tokenIds) ? params.tokenIds : []) {
      const tok = scene?.tokens?.get?.(tid) || globalThis.canvas?.tokens?.get?.(tid);
      if (tok) targetDocs.push(tok);
    }
    for (const aid of Array.isArray(params.actorIds) ? params.actorIds : []) {
      const act = game.actors.get(aid);
      if (act) targetDocs.push(act);
    }
    const targetNames = targetDocs.map((d) => d.name).filter(Boolean);

    if (params.useMonksTokenBar !== false && typeof globalThis.game?.MonksTokenBar?.requestRoll === 'function' && targetDocs.length > 0) {
      const reqStr = rollType === 'save' ? `save:${key}` : (rollType === 'skill' ? `skill:${key}` : `ability:${key}`);
      await globalThis.game.MonksTokenBar.requestRoll(targetDocs, {
        request: reqStr,
        dc: dc ?? undefined,
        flavor: flavor || undefined,
        silent: false,
      });
      return { ok: true, via: 'monks-tokenbar', targets: targetNames, rollType, key, dc };
    }

    const content = `<p><strong>【GM 检定请求】</strong>${flavor ? ` ${flavor}` : ''}</p><ul>${targetNames.length ? `<li><strong>目标</strong>：${targetNames.join('、')}</li>` : ''}<li><strong>检定</strong>：${rollType.toUpperCase()} ${key.toUpperCase()}${dc !== null ? ` DC ${dc}` : ''}</li></ul>`;
    const msg = await ChatMessage.create({ content, speaker: ChatMessage.getSpeaker() });
    return { ok: true, via: 'chat-card', messageId: msg?.id ?? null, targets: targetNames, rollType, key, dc };
  }

  if (op === "list_scene_tokens") {
    const sc = (params.sceneId ? game.scenes?.get?.(params.sceneId) : null) || (params.sceneName ? Array.from(game.scenes?.values?.() ?? []).find((x) => x.name === params.sceneName) : null) || game.scenes?.active || globalThis.canvas?.scene;
    if (!sc) { const err = new Error("未找到目标场景"); err.code = "NOT_FOUND"; throw err; }
    const tokens = Array.from(sc.tokens?.values?.() ?? []).map((t) => ({ id: t.id, name: t.name, actorId: t.actorId ?? null, x: t.x, y: t.y, hidden: Boolean(t.hidden), disposition: t.disposition ?? null }));
    return { ok: true, sceneId: sc.id, sceneName: sc.name, total: tokens.length, tokens };
  }
  if (op === "place_tokens") {
    requireGm();
    const sc = (params.sceneId ? game.scenes?.get?.(params.sceneId) : null) || (params.sceneName ? Array.from(game.scenes?.values?.() ?? []).find((x) => x.name === params.sceneName) : null) || game.scenes?.active || globalThis.canvas?.scene;
    if (!sc) { const err = new Error("未找到目标场景"); err.code = "NOT_FOUND"; throw err; }
    const specs = Array.isArray(params.tokens) ? params.tokens : [];
    if (!specs.length) { const err = new Error("place_tokens 需要非空 tokens 数组"); err.code = "MISSING_PARAM"; throw err; }
    const grid = Number(sc.grid?.size) || 100, bx = Number(sc.dimensions?.sceneX) || 0, by = Number(sc.dimensions?.sceneY) || 0;
    const docs = [];
    const metas = [];
    for (let i = 0; i < specs.length; i += 1) {
      const sp = specs[i] || {};
      const rawActorId = sp.actorId ? String(sp.actorId).trim() : "";
      const rawUuid = String(sp.uuid || sp.actorUuid || (rawActorId.startsWith("Compendium.") ? rawActorId : "")).trim();
      const worldIdFromUuid = rawUuid.startsWith("Actor.") ? rawUuid.slice("Actor.".length) : "";
      const worldActors = Array.from(game.actors?.values?.() ?? []);
      let actor = (rawActorId && !rawActorId.startsWith("Compendium.") ? game.actors?.get?.(rawActorId) : null)
        || (worldIdFromUuid ? game.actors?.get?.(worldIdFromUuid) : null)
        || (!sp.packId && sp.actorName ? (worldActors.find((a) => a.name === sp.actorName) || worldActors.find((a) => String(a.name || "").toLowerCase() === String(sp.actorName).toLowerCase())) : null);
      let importMeta = null;
      if (!actor && (rawUuid.startsWith("Compendium.") || sp.packId || sp.actorName)) {
        try {
          importMeta = await importCompendiumDocument({
            uuid: rawUuid.startsWith("Compendium.") ? rawUuid : "",
            packId: sp.packId || "",
            entryId: sp.entryId || (!rawUuid && sp.packId ? rawActorId : ""),
            name: sp.actorName || "",
            docType: "Actor",
            cr: sp.cr,
            folder: sp.folder || sp.folderId || "",
            preferredPacks: sp.preferredPacks || params.preferredPacks,
            reuseExisting: sp.reuseExisting !== false,
          });
          actor = importMeta.doc;
        } catch (impErr) {
          if (impErr?.code !== "NOT_FOUND") throw impErr;
        }
      }
      if (!actor) { const err = new Error(`未找到 Actor: ${sp.actorId || sp.actorName || "?"}`); err.code = "NOT_FOUND"; throw err; }
      const extra = { x: Number.isFinite(Number(sp.x)) ? Number(sp.x) : bx + (i + 1) * grid, y: Number.isFinite(Number(sp.y)) ? Number(sp.y) : by + grid };
      if (sp.name) extra.name = String(sp.name);
      if (typeof sp.hidden === "boolean") extra.hidden = sp.hidden;
      if (sp.disposition !== undefined && Number.isFinite(Number(sp.disposition))) extra.disposition = Number(sp.disposition);
      const td = typeof actor.getTokenDocument === "function" ? ((await actor.getTokenDocument(extra))?.toObject?.() ?? { actorId: actor.id, name: actor.name, ...extra }) : { ...(actor.prototypeToken?.toObject?.() ?? {}), actorId: actor.id, name: actor.name, ...extra };
      docs.push(td);
      metas.push(importMeta);
    }
    const created = await sc.createEmbeddedDocuments("Token", docs);
    return { ok: true, sceneId: sc.id, sceneName: sc.name, created: (created || []).map((t, idx) => ({ id: t.id, uuid: t.uuid, actorId: t.actorId ?? null, name: t.name, x: t.x, y: t.y, hidden: Boolean(t.hidden), disposition: t.disposition ?? null, ...(metas[idx] ? { importedFromCompendium: metas[idx].imported, reusedWorldActor: metas[idx].reused, sourceUuid: metas[idx].sourceUuid } : {}) })) };
  }
  if (op === "remove_tokens") {
    requireGm();
    const sc = (params.sceneId ? game.scenes?.get?.(params.sceneId) : null) || game.scenes?.active || globalThis.canvas?.scene;
    const ids = Array.isArray(params.tokenIds) ? params.tokenIds.map(String).filter(Boolean) : [];
    if (!sc || !ids.length) { const err = new Error("remove_tokens 需要 scene 与 tokenIds"); err.code = "MISSING_PARAM"; throw err; }
    const deleted = await sc.deleteEmbeddedDocuments("Token", ids);
    return { ok: true, sceneId: sc.id, deletedCount: deleted?.length ?? 0, deletedIds: (deleted || []).map((t) => t.id) };
  }
    if (op === "combat_control") {
    requireGm();
    const cOp = String(params.combatOp || "start").toLowerCase();
    const sc = (params.sceneId ? game.scenes?.get?.(params.sceneId) : null) || game.scenes?.active || globalThis.canvas?.scene;
    let combat = game.combat || game.combats?.active || null;
    if (cOp === "end") {
      if (!combat) return { ok: true, ended: false, note: "当前无活跃战斗" };
      const cid = combat.id; await combat.delete();
      return { ok: true, ended: true, combatId: cid };
    }
    if (!combat && ["start", "start_all", "add", "add_all", "roll_all", "roll_npc"].includes(cOp)) {
      const CombatCls = globalThis.Combat || globalThis.getDocumentClass?.("Combat");
      combat = await CombatCls.create({ scene: sc?.id ?? null });
      if (typeof combat?.activate === "function") await combat.activate();
    }
    if (!combat) { const err = new Error("当前无活跃战斗"); err.code = "NOT_FOUND"; throw err; }
    if (cOp === "add" || cOp === "add_all" || cOp === "start_all") {
      const ids = (cOp === "add_all" || cOp === "start_all") ? Array.from(sc?.tokens?.values?.() ?? []).map((t) => t.id) : (Array.isArray(params.tokenIds) ? params.tokenIds.map(String).filter(Boolean) : []);
      const existing = new Set(Array.from(combat.combatants?.values?.() ?? []).map((c) => c.tokenId));
      const toAdd = ids.filter((id) => !existing.has(id)).map((tokenId) => ({ tokenId, sceneId: sc?.id ?? null }));
      if (toAdd.length) await combat.createEmbeddedDocuments("Combatant", toAdd);
    }
    let autoRolledInitiativeCount = 0;
    const skippedDefeated = [];
    if (cOp === "start" || cOp === "start_all") {
      const unrolled = Array.from(combat.combatants?.values?.() ?? [])
        .filter((c) => c.initiative === null || c.initiative === undefined)
        .map((c) => c.id);
      if (unrolled.length > 0 && typeof combat.rollInitiative === "function") {
        await combat.rollInitiative(unrolled);
        autoRolledInitiativeCount = unrolled.length;
      } else if (cOp === "start_all" && typeof combat.rollAll === "function" && unrolled.length > 0) {
        await combat.rollAll();
      }
      await combat.startCombat();
    }
    else if (cOp === "roll_all") await combat.rollAll();
    else if (cOp === "roll_npc") await combat.rollNPC();
    else if (cOp === "set_defeated") {
      const wantDefeated = params.defeated !== false;
      const tIds = new Set(Array.isArray(params.tokenIds) ? params.tokenIds.map(String) : []);
      const cIds = new Set(Array.isArray(params.combatantIds) ? params.combatantIds.map(String) : []);
      for (const c of Array.from(combat.combatants?.values?.() ?? [])) {
        if ((cIds.size > 0 && cIds.has(c.id)) || (tIds.size > 0 && tIds.has(c.tokenId))) {
          if (typeof c.update === "function") await c.update({ defeated: wantDefeated });
        }
      }
    }
    else if (cOp === "next_turn") {
      await combat.nextTurn();
      const maxSkips = Math.max(0, Number(combat.combatants?.size ?? 0));
      for (let i = 0; i < maxSkips; i += 1) {
        const cur = combat.combatant;
        const curActor = cur?.actor;
        const curHp = Number(curActor?.system?.attributes?.hp?.value);
        const isDownNpc = Boolean(cur && curActor?.type === "npc" && Number.isFinite(curHp) && curHp <= 0);
        if (!isDownNpc) break;
        if (!cur.defeated && typeof cur.update === "function") {
          try { await cur.update({ defeated: true }); } catch { /* ignore */ }
        }
        skippedDefeated.push(cur.name || cur.id);
        await combat.nextTurn();
      }
    }
    const combatants = Array.from(combat.combatants?.values?.() ?? []).map((c) => ({ id: c.id, name: c.name, tokenId: c.tokenId, actorId: c.actorId, initiative: c.initiative ?? null, defeated: Boolean(c.defeated) }));
    return {
      ok: true,
      combatId: combat.id,
      round: combat.round ?? 0,
      turn: combat.turn ?? 0,
      started: Boolean(combat.started),
      ...(autoRolledInitiativeCount ? { autoRolledInitiativeCount } : {}),
      ...(skippedDefeated.length > 0 ? { skippedDefeated } : {}),
      combatants,
    };
  }
    const err = new Error(`未知 gm.op: ${op}`);
  err.code = 'UNKNOWN_OP';
  throw err;
}

const UPLOAD_MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

/**
 * file.upload：经由当前已登录的 Foundry 浏览器会话调用 FilePicker.upload('data', targetDir, file)
 * 把图片直接上传到远程/本地 FVTT 服务器，支持客户端分离部署（Hub 与 FVTT 不在同一台机器）。
 */
export async function handleFileUpload(params = {}) {
  const rawDir = String(params.targetDir || 'fvtt-bridge-uploads').trim().replace(/^\/+|\/+$/g, '');
  if (!rawDir || rawDir.includes('\\')) {
    const err = new Error(`非法 targetDir: ${rawDir}`);
    err.code = 'INVALID_PATH';
    throw err;
  }
  const dirParts = rawDir.split('/').map((s) => s.trim()).filter(Boolean);
  if (dirParts.length === 0 || dirParts.some((s) => s === '.' || s === '..' || /[<>:"|?*]/.test(s))) {
    const err = new Error(`非法 targetDir: ${rawDir}`);
    err.code = 'INVALID_PATH';
    throw err;
  }
  const targetDir = dirParts.join('/');

  const rawName = String(params.filename || '').trim();
  if (!rawName || rawName.includes('/') || rawName.includes('\\') || rawName.includes('..') || /[<>:"|?*]/.test(rawName)) {
    const err = new Error(`非法文件名: ${rawName}`);
    err.code = 'INVALID_FILE_NAME';
    throw err;
  }
  const dotIdx = rawName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? rawName.slice(dotIdx).toLowerCase() : '';
  const mimeFromExt = UPLOAD_MIME_BY_EXT[ext];
  if (!mimeFromExt) {
    const err = new Error(`不支持的图片扩展名: ${ext || '(无)'}（仅支持 .png/.jpg/.jpeg/.webp/.gif）`);
    err.code = 'INVALID_FILE_TYPE';
    throw err;
  }
  const mimeType = String(params.mimeType || mimeFromExt).trim() || mimeFromExt;

  const rawData = String(params.dataBase64 || '').trim();
  const uriMatch = /^data:([^;,]+);base64,/i.exec(rawData);
  const b64 = uriMatch ? rawData.slice(uriMatch[0].length) : rawData;
  if (!b64) {
    const err = new Error('上传文件内容为空');
    err.code = 'EMPTY_FILE';
    throw err;
  }

  let bytes;
  if (typeof globalThis.Buffer !== 'undefined') {
    bytes = Uint8Array.from(globalThis.Buffer.from(b64, 'base64'));
  } else {
    const bin = globalThis.atob(b64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  }
  if (!bytes.length) {
    const err = new Error('上传文件内容为空');
    err.code = 'EMPTY_FILE';
    throw err;
  }
  if (bytes.length > 10 * 1024 * 1024) {
    const err = new Error('上传文件超过 10MB 上限');
    err.code = 'FILE_TOO_LARGE';
    throw err;
  }

  const FP = globalThis.foundry?.applications?.apps?.FilePicker?.implementation || globalThis.FilePicker;
  if (!FP || typeof FP.upload !== 'function') {
    const err = new Error('当前环境不可用 Foundry FilePicker.upload');
    err.code = 'FILEPICKER_UNAVAILABLE';
    throw err;
  }

  if (typeof FP.createDirectory === 'function') {
    let acc = '';
    for (const part of dirParts) {
      acc = acc ? `${acc}/${part}` : part;
      try {
        await FP.createDirectory('data', acc);
      } catch {
        // 目录已存在时 Foundry 会抛错，忽略即可
      }
    }
  }

  const file = typeof globalThis.File === 'function'
    ? new globalThis.File([bytes], rawName, { type: mimeType })
    : { name: rawName, type: mimeType, size: bytes.length, bytes };

  const res = await FP.upload('data', targetDir, file, {}, { notify: false });
  return {
    ok: true,
    filename: rawName,
    relPath: res?.path || `${targetDir}/${rawName}`,
    sizeBytes: bytes.length,
    mimeType,
    via: 'foundry-filepicker',
  };
}
