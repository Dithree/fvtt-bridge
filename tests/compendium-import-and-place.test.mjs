import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCompendiumList, handleCompendiumManage, handleCompendiumSearch } from '../module/scripts/handlers/compendium.mjs';
import { handleGmOp } from '../module/scripts/handlers/documents.mjs';

function setupMockFoundry() {
  const worldActors = new Map();
  let seq = 1, importCalls = 0;
  const makeWorldActor = (data, sourceUuid) => {
    const id = `worldActor${seq++}`;
    const actor = {
      id, uuid: `Actor.${id}`, name: data.name, documentName: 'Actor',
      _stats: { compendiumSource: sourceUuid }, flags: { core: { sourceId: sourceUuid } },
      prototypeToken: { toObject: () => ({ name: data.name }) },
      async getTokenDocument(extra) { return { toObject: () => ({ actorId: id, name: extra.name || data.name, ...extra }) }; },
    };
    worldActors.set(id, actor);
    return actor;
  };
  const dragonCompDoc = {
    id: 'redDragon24', _id: 'redDragon24', uuid: 'Compendium.dnd5e.actors24.Actor.redDragon24',
    name: 'Ancient Red Dragon', documentName: 'Actor', pack: 'dnd5e.actors24',
    toObject: () => ({ _id: 'redDragon24', name: 'Ancient Red Dragon', type: 'npc', system: { details: { cr: 24 } } }),
  };
  const pack24 = {
    collection: 'dnd5e.actors24', documentName: 'Actor',
    metadata: { id: 'dnd5e.actors24', label: 'Monsters (2024)', type: 'Actor' },
    async getIndex() { return new Map([['redDragon24', { _id: 'redDragon24', name: 'Ancient Red Dragon', type: 'npc', system: { details: { cr: 24 }, identifier: 'ancient-red-dragon' } }]]); },
    async getDocument(id) { return id === 'redDragon24' ? dragonCompDoc : null; },
  };
  const createdTokens = [];
  const activeScene = {
    id: 'scene1', name: 'Volcano Lair', grid: { size: 100 }, dimensions: { sceneX: 0, sceneY: 0 },
    async createEmbeddedDocuments(docName, docs) {
      assert.equal(docName, 'Token');
      return docs.map((d, i) => {
        const tok = { id: `tok${createdTokens.length + i + 1}`, uuid: `Scene.scene1.Token.tok${createdTokens.length + i + 1}`, ...d };
        createdTokens.push(tok); return tok;
      });
    },
  };
  const actorsCollection = {
    get: (id) => worldActors.get(id) || null,
    values: () => worldActors.values(),
    async importFromCompendium(pack, id, updateData = {}) {
      importCalls += 1;
      const src = await pack.getDocument(id);
      return makeWorldActor({ ...src.toObject(), ...updateData }, src.uuid);
    },
  };
  globalThis.game = {
    user: { isGM: true }, actors: actorsCollection, collections: new Map([['Actor', actorsCollection]]),
    packs: new Map([['dnd5e.actors24', pack24]]),
    scenes: { active: activeScene, get: (id) => (id === 'scene1' ? activeScene : null), values: () => [activeScene] },
  };
  globalThis.fromUuid = async (uuid) => (uuid === dragonCompDoc.uuid ? dragonCompDoc : null);
  return { getImportCalls: () => importCalls };
}

test('compendium.manage import_entry imports and reuses existing world Actor', async () => {
  const env = setupMockFoundry();
  const r1 = await handleCompendiumManage({ op: 'import_entry', uuid: 'Compendium.dnd5e.actors24.Actor.redDragon24' });
  assert.equal(r1.imported, true); assert.equal(r1.reused, false); assert.equal(env.getImportCalls(), 1);
  const r2 = await handleCompendiumManage({ op: 'import_entry', uuid: 'Compendium.dnd5e.actors24.Actor.redDragon24' });
  assert.equal(r2.imported, false); assert.equal(r2.reused, true); assert.equal(r2.id, r1.id); assert.equal(env.getImportCalls(), 1);
});

test('gm.op place_tokens auto-imports from compendium and deduplicates', async () => {
  const env = setupMockFoundry();
  const res = await handleGmOp({
    op: 'place_tokens',
    tokens: [
      { uuid: 'Compendium.dnd5e.actors24.Actor.redDragon24', x: 3500, y: 1500, name: '远古红龙' },
      { actorName: 'Ancient Red Dragon', packId: 'dnd5e.actors24', cr: 24, x: 3700, y: 1500, name: '远古红龙 #2' },
    ],
  });
  assert.equal(res.ok, true); assert.equal(res.created.length, 2); assert.equal(env.getImportCalls(), 1);
  assert.equal(res.created[0].x, 3500); assert.equal(res.created[0].importedFromCompendium, true);
  assert.equal(res.created[1].reusedWorldActor, true); assert.equal(res.created[0].actorId, res.created[1].actorId);
});

test('compendium list/search respects hidden settings and Strategy 2 channel separation', async () => {
  const makePack = (id, label, items) => ({
    collection: id,
    documentName: 'Item',
    metadata: { id, name: id.split('.')[1], label, type: 'Item' },
    index: { size: items.length },
    visible: true,
    async getIndex() {
      return new Map(items.map((it) => [it._id, it]));
    },
  });

  const pCore = makePack('core.kept', '2024 Core', [{ _id: 'c1', name: 'Fireball', type: 'spell', system: { level: 3 } }]);
  const pSplit = makePack('ext.split', 'Expansion Spells', [{ _id: 's1', name: 'Silvery Barbs', type: 'spell', system: { level: 1 } }]);
  const pHidden = makePack('old.hidden', 'Legacy Classes', [{ _id: 'h1', name: 'Fighter', type: 'class', system: {} }]);

  const settings = new Map([
    ['spotlight-omnisearch.compendiumConfig', { 'old.hidden': false }],
    ['quick-insert.indexingDisabled', { packs: { 'old.hidden': [1, 2, 3, 4] } }],
    ['dnd5e.packSourceConfiguration', { 'old.hidden': false, 'ext.split': false }],
  ]);

  globalThis.game = {
    user: { isGM: true, role: 4 },
    packs: new Map([
      ['core.kept', pCore],
      ['ext.split', pSplit],
      ['old.hidden', pHidden],
    ]),
    settings: {
      get: (ns, key) => {
        const k = `${ns}.${key}`;
        if (!settings.has(k)) throw new Error('missing');
        return settings.get(k);
      },
    },
  };

  // 默认：hidden 被过滤；策略 2 的 split 仍可见
  const l1 = await handleCompendiumList();
  assert.equal(l1.total, 2);
  assert.equal(l1.hiddenSkipped, 1);
  assert.deepEqual(l1.packs.map((p) => p.id).sort(), ['core.kept', 'ext.split']);

  const sHidden = await handleCompendiumSearch({ docType: 'Item', query: 'Fighter', packId: 'old.hidden' });
  assert.equal(sHidden.total, 0);

  const sSplit = await handleCompendiumSearch({ docType: 'Item', query: 'Silvery Barbs' });
  assert.equal(sSplit.total, 1);
  assert.equal(sSplit.results[0].packId, 'ext.split');

  // respectBrowserHidden=true：同时屏蔽仅在 dnd5e 车卡器隐藏的 split 包
  const l2 = await handleCompendiumList({ respectBrowserHidden: true });
  assert.equal(l2.total, 1);
  assert.equal(l2.hiddenSkipped, 2);
  assert.deepEqual(l2.packs.map((p) => p.id), ['core.kept']);

  const sSplitStrict = await handleCompendiumSearch({ docType: 'Item', query: 'Silvery Barbs', respectBrowserHidden: true });
  assert.equal(sSplitStrict.total, 0);

  // includeHidden=true：显式包含全部隐藏包
  const l3 = await handleCompendiumList({ includeHidden: true });
  assert.equal(l3.total, 3);
  assert.equal(l3.hiddenSkipped, 0);

  const sHiddenInc = await handleCompendiumSearch({ docType: 'Item', query: 'Fighter', packId: 'old.hidden', includeHidden: true });
  assert.equal(sHiddenInc.total, 1);
});
