import test from 'node:test';
import assert from 'node:assert/strict';
import { handleActorManage, handleDocumentUpsert, handleFileUpload } from '../module/scripts/handlers/documents.mjs';
import { handlePlayerManageItem } from '../module/scripts/handlers/player-actions.mjs';
import { createFvttBotClient } from '../bot-sdk/client.mjs';

function makeCollection(store, docName) {
  return {
    get: (id) => store.get(id) || null,
    find: (fn) => Array.from(store.values()).find(fn) || null,
    values: () => store.values(),
    [Symbol.iterator]: () => store.values(),
    docName,
  };
}

function setupMockFoundry() {
  let seq = 1;
  const folders = new Map();
  const actors = new Map();
  const items = new Map();
  const journals = new Map();
  const macros = new Map();

  const wrapDoc = (docName, store, data) => {
    const id = data._id || `doc${String(seq++).padStart(13, '0')}`;
    const embeddedItems = new Map();
    const doc = {
      ...structuredClone(data),
      id,
      _id: id,
      uuid: `${docName}.${id}`,
      documentName: docName,
      get folder() {
        return doc._folderId ? folders.get(doc._folderId) || null : null;
      },
      set folder(val) {
        doc._folderId = val && typeof val === 'object' ? val.id : (val || null);
      },
      items: makeCollection(embeddedItems, 'Item'),
      toObject: () => ({ ...structuredClone(data), _id: id, name: doc.name, type: doc.type, img: doc.img, system: structuredClone(doc.system), prototypeToken: structuredClone(doc.prototypeToken), pages: structuredClone(doc.pages) }),
      async update(patch) {
        if (patch.name !== undefined) doc.name = patch.name;
        if (patch.img !== undefined) doc.img = patch.img;
        if (patch.folder !== undefined) doc._folderId = patch.folder;
        if (patch.system !== undefined) doc.system = { ...(doc.system || {}), ...patch.system };
        if (patch.prototypeToken !== undefined) doc.prototypeToken = { ...(doc.prototypeToken || {}), ...patch.prototypeToken };
        return doc;
      },
      async createEmbeddedDocuments(kind, docs) {
        assert.equal(kind, 'Item');
        return docs.map((d) => {
          const it = wrapDoc('Item', embeddedItems, d);
          embeddedItems.set(it.id, it);
          return it;
        });
      },
      async updateEmbeddedDocuments(kind, updates) {
        assert.equal(kind, 'Item');
        for (const u of updates) {
          const existing = embeddedItems.get(u._id);
          if (existing) await existing.update(u);
        }
      },
    };
    doc._folderId = data.folder || null;
    store.set(id, doc);
    return doc;
  };

  globalThis.Folder = {
    async create(data) {
      return wrapDoc('Folder', folders, data);
    },
  };
  globalThis.Actor = {
    async create(data) {
      return wrapDoc('Actor', actors, data);
    },
  };
  globalThis.Item = {
    async create(data) {
      return wrapDoc('Item', items, data);
    },
  };
  globalThis.JournalEntry = {
    async create(data) {
      return wrapDoc('JournalEntry', journals, data);
    },
  };
  globalThis.Macro = {
    async create(data) {
      return wrapDoc('Macro', macros, data);
    },
  };

  const selfActor = wrapDoc('Actor', actors, { _id: 'selfActor0000001', name: '古宫花', type: 'character', isOwner: true, system: { details: {} } });
  selfActor.isOwner = true;

  globalThis.game = {
    user: { isGM: true, id: 'gm1', name: 'GM', character: selfActor },
    folders: makeCollection(folders, 'Folder'),
    actors: makeCollection(actors, 'Actor'),
    items: makeCollection(items, 'Item'),
    journal: makeCollection(journals, 'JournalEntry'),
    macros: makeCollection(macros, 'Macro'),
    scenes: { active: null, values: () => [] },
  };
  return { folders, actors, items, journals, selfActor };
}

test('document.upsert creates subclass/feat with defaultFolderName, npc syncing tokenImg, journal wrapping content, and embedded item by parentActorName', async () => {
  const env = setupMockFoundry();

  const subRes = await handleDocumentUpsert({
    docType: 'Item',
    defaultFolderName: '古宫花的计算机',
    data: { name: '剑圣宗', type: 'subclass', system: { identifier: 'jianshengzong', classIdentifier: 'monk' } },
    img: 'icons/skills/melee/strike-sword-slashing-red.webp',
  });
  assert.equal(subRes.created, true);
  assert.equal(subRes.docType, 'Item');
  assert.equal(subRes.folder, '古宫花的计算机');
  assert.equal(subRes.summary.img, 'icons/skills/melee/strike-sword-slashing-red.webp');

  const npcRes = await handleDocumentUpsert({
    docType: 'Actor',
    defaultFolderName: '古宫花的计算机',
    img: '玩家上传文件/古宫花的计算机/boss.png',
    data: { name: '剑圣掌门', type: 'npc' },
  });
  assert.equal(npcRes.created, true);
  const npcDoc = env.actors.get(npcRes.id);
  assert.equal(npcDoc.img, '玩家上传文件/古宫花的计算机/boss.png');
  assert.equal(npcDoc.prototypeToken.texture.src, '玩家上传文件/古宫花的计算机/boss.png');
  assert.equal(npcRes.folder, '古宫花的计算机');

  const jrRes = await handleDocumentUpsert({
    docType: 'JournalEntry',
    defaultFolderName: '古宫花的计算机',
    data: { name: '剑圣宗设定集' },
    content: '<p>宗门心法</p>',
  });
  assert.equal(jrRes.created, true);
  const jrDoc = env.journals.get(jrRes.id);
  assert.equal(jrDoc.pages.length, 1);
  assert.equal(jrDoc.pages[0].text.content, '<p>宗门心法</p>');
  assert.equal(jrRes.folder, '古宫花的计算机');

  const embRes = await handleDocumentUpsert({
    docType: 'Item',
    parentActorName: 'self',
    data: { name: '拔刀术', type: 'feat' },
  });
  assert.equal(embRes.created, true);
  assert.equal(embRes.parentActorId, env.selfActor.id);
  assert.equal(env.selfActor.items.get(embRes.id).name, '拔刀术');

  // rootFolder=true 时不自动创建默认文件夹
  const rootRes = await handleDocumentUpsert({
    docType: 'Item',
    rootFolder: true,
    defaultFolderName: '古宫花的计算机',
    data: { name: '根目录测试法术', type: 'spell' },
  });
  assert.equal(rootRes.folder, null);
});

test('actor.manage update_actor updates name and system fields', async () => {
  const env = setupMockFoundry();
  const res = await handleActorManage({
    op: 'update_actor',
    actorId: env.selfActor.id,
    name: '古宫花·剑圣',
    system: { details: { biography: { value: '剑意初成' } } },
  });
  assert.equal(res.ok, true);
  assert.equal(res.name, '古宫花·剑圣');
  assert.equal(env.selfActor.system.details.biography.value, '剑意初成');
});

test('player.manage_item unknown op guides user to document.upsert / fvtt_document', async () => {
  const env = setupMockFoundry();
  const it = await env.selfActor.createEmbeddedDocuments('Item', [{ name: '长剑', type: 'weapon' }]);
  await assert.rejects(
    () => handlePlayerManageItem({ actorId: env.selfActor.id, itemId: it[0].id, op: 'create' }),
    (err) => err.code === 'UNKNOWN_OP' && err.message.includes('document.upsert') && err.message.includes('fvtt_document'),
  );
});

test('bot-sdk exposes getDocument, upsertDocument, deleteDocument, and manageActor', () => {
  const client = createFvttBotClient({ host: '127.0.0.1', port: 30990, autoStartHub: false });
  assert.equal(typeof client.getDocument, 'function');
  assert.equal(typeof client.upsertDocument, 'function');
  assert.equal(typeof client.deleteDocument, 'function');
  assert.equal(typeof client.manageActor, 'function');
  assert.equal(typeof client.uploadFile, 'function');
  client.close();
});

test('file.upload creates nested dirs, calls FilePicker.upload, and rejects unsafe path/ext', async () => {
  const createdDirs = [];
  let uploaded = null;
  globalThis.foundry = {
    applications: {
      apps: {
        FilePicker: {
          implementation: {
            async createDirectory(source, dir) {
              assert.equal(source, 'data');
              createdDirs.push(dir);
            },
            async upload(source, targetDir, file) {
              assert.equal(source, 'data');
              uploaded = { targetDir, name: file.name, type: file.type, size: file.size };
              return { path: `${targetDir}/${file.name}` };
            },
          },
        },
      },
    },
  };

  const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/j0EAAAAASUVORK5CYII=';
  const res = await handleFileUpload({
    targetDir: '玩家上传文件/古宫花的计算机/avatars',
    filename: 'hana.png',
    mimeType: 'image/png',
    dataBase64: `data:image/png;base64,${pngB64}`,
  });
  assert.equal(res.ok, true);
  assert.equal(res.via, 'foundry-filepicker');
  assert.equal(res.relPath, '玩家上传文件/古宫花的计算机/avatars/hana.png');
  assert.deepEqual(createdDirs, [
    '玩家上传文件',
    '玩家上传文件/古宫花的计算机',
    '玩家上传文件/古宫花的计算机/avatars',
  ]);
  assert.equal(uploaded.name, 'hana.png');

  await assert.rejects(
    () => handleFileUpload({ targetDir: '../escape', filename: 'a.png', dataBase64: pngB64 }),
    (err) => err.code === 'INVALID_PATH',
  );
  await assert.rejects(
    () => handleFileUpload({ targetDir: '玩家上传文件/古宫花的计算机', filename: 'evil.exe', dataBase64: pngB64 }),
    (err) => err.code === 'INVALID_FILE_TYPE',
  );
  delete globalThis.foundry;
});
