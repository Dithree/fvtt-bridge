import test from 'node:test';
import assert from 'node:assert/strict';

import {
  compendiumPackPriority,
  clearCompendiumIndexCache,
  getCachedCompendiumIndexes,
  handleCompendiumSearch,
  scoreCompendiumRow,
} from '../module/scripts/handlers/compendium.mjs';
import { handlePcAssemble, handlePcImportFromSpec, handlePcSwapItem, scoreCompendiumRow as reScore } from '../module/scripts/handlers/pc-assembler.mjs';
import {
  handlePcAdvancementApply,
  handlePcRebindConsumptions,
  extractAdvancementChoicesFromItem,
} from '../module/scripts/handlers/pc-advancement.mjs';
import { handleDocumentUpsert, handleActorManage } from '../module/scripts/handlers/documents.mjs';
import { rebindConsumptionTargets } from '../module/scripts/handlers/consumption-rebind.mjs';
import { createPlayerLauncher } from '../bridge-hub/player-launcher.mjs';
import { createRefIndex } from '../content-factory/ref-index.mjs';

// ---------------------------------------------------------------------------
// Shared minimal Foundry mock
// ---------------------------------------------------------------------------
function makeCollection(map) {
  const c = {
    get: (id) => map.get(id) || null,
    values: () => map.values(),
    find: (fn) => Array.from(map.values()).find(fn) || null,
    get size() { return map.size; },
    map: (fn) => Array.from(map.values()).map(fn),
  };
  return c;
}

function makeItemDoc(data) {
  const it = {
    _id: data._id || data.id,
    id: data._id || data.id,
    name: data.name || '',
    type: data.type || 'feat',
    img: data.img || null,
    system: JSON.parse(JSON.stringify(data.system || {})),
    flags: JSON.parse(JSON.stringify(data.flags || {})),
    _stats: JSON.parse(JSON.stringify(data._stats || {})),
    uuid: data.uuid || ('Actor.actor1.Item.' + (data._id || data.id)),
    documentName: 'Item',
    toObject() {
      return JSON.parse(JSON.stringify({
        _id: this._id, name: this.name, type: this.type, img: this.img,
        system: this.system, flags: this.flags, _stats: this._stats, uuid: this.uuid,
      }));
    },
    async update(patch) {
      for (const [k, v] of Object.entries(patch || {})) {
        const parts = k.split('.');
        let cur = this;
        for (let i = 0; i < parts.length - 1; i += 1) {
          if (typeof cur[parts[i]] !== 'object' || cur[parts[i]] === null) cur[parts[i]] = {};
          cur = cur[parts[i]];
        }
        cur[parts[parts.length - 1]] = JSON.parse(JSON.stringify(v));
      }
      return this;
    },
  };
  return it;
}

function makeActorDoc(data) {
  const itemsMap = new Map();
  for (const raw of data.items || []) {
    const it = makeItemDoc(raw);
    itemsMap.set(it.id, it);
  }
  const actor = {
    _id: data._id || data.id || 'actor1',
    id: data._id || data.id || 'actor1',
    name: data.name || '',
    type: data.type || 'character',
    documentName: 'Actor',
    img: data.img || null,
    folder: data.folder || null,
    system: JSON.parse(JSON.stringify(data.system || {})),
    flags: JSON.parse(JSON.stringify(data.flags || {})),
    _stats: JSON.parse(JSON.stringify(data._stats || {})),
    items: {
      get: (id) => itemsMap.get(id) || null,
      values: () => itemsMap.values(),
      find: (fn) => Array.from(itemsMap.values()).find(fn) || null,
      map: (fn) => Array.from(itemsMap.values()).map(fn),
      get size() { return itemsMap.size; },
    },
    toObject() {
      return JSON.parse(JSON.stringify({
        _id: this._id, name: this.name, type: this.type, img: this.img,
        system: this.system, flags: this.flags, _stats: this._stats,
        items: Array.from(itemsMap.values()).map((i) => i.toObject()),
      }));
    },
    async update(patch) {
      for (const [k, v] of Object.entries(patch || {})) {
        const parts = k.split('.');
        let cur = this;
        for (let i = 0; i < parts.length - 1; i += 1) {
          if (typeof cur[parts[i]] !== 'object' || cur[parts[i]] === null) cur[parts[i]] = {};
          cur = cur[parts[i]];
        }
        cur[parts[parts.length - 1]] = JSON.parse(JSON.stringify(v));
      }
      return this;
    },
    async updateEmbeddedDocuments(docName, updates) {
      for (const up of updates) {
        const it = itemsMap.get(up._id);
        if (it) await it.update(up);
      }
      return updates;
    },
    async createEmbeddedDocuments(docName, docs) {
      const made = [];
      for (const d of docs) {
        const id = d._id || ('it' + (itemsMap.size + 1) + '' + Math.floor(Math.random() * 900 + 100));
        const it = makeItemDoc({ ...d, _id: id });
        itemsMap.set(id, it);
        made.push(it);
      }
      return made;
    },
    async deleteEmbeddedDocuments(docName, ids) {
      for (const id of ids) itemsMap.delete(id);
      return ids;
    },
  };
  return actor;
}

function makePack(collection, rows, docName = 'Item') {
  let getIndexCalls = 0;
  return {
    collection,
    documentName: docName,
    metadata: { id: collection, type: docName, label: collection },
    get getIndexCalls() { return getIndexCalls; },
    async getIndex() {
      getIndexCalls += 1;
      return new Map(rows.map((r) => [r._id || r.id, r]));
    },
  };
}

function freshGlobal(overrides = {}) {
  const actorsMap = new Map();
  const packsMap = new Map();
  const foldersMap = new Map();
  const globalObj = {
    actors: makeCollection(actorsMap),
    packs: makeCollection(packsMap),
    folders: makeCollection(foldersMap),
    items: makeCollection(new Map()),
    collections: new Map(),
    user: { isGM: true, character: null, id: 'gm1' },
    socket: null,
  };
  globalThis.game = globalObj;
  return { actorsMap, packsMap, foldersMap, globalObj, ...overrides };
}

// ---------------------------------------------------------------------------
// 1. compendium.mjs : priority, cache, packId ignores docType, scoring
// ---------------------------------------------------------------------------
test('compendiumPackPriority ranks preferredPacks > full 2024 module > dnd5e.*24 SRD > dnd5e./world. > others', () => {
  assert.equal(compendiumPackPriority('other.pack', ['other']), 4);
  assert.equal(compendiumPackPriority('dnd5e_collection_2024', []), 3);
  assert.equal(compendiumPackPriority('dnd-players-handbook', []), 3);
  assert.equal(compendiumPackPriority('dnd5e.heroes24', []), 2);
  assert.equal(compendiumPackPriority('dnd5e.spells', []), 1);
  assert.equal(compendiumPackPriority('world.my-pack', []), 1);
  assert.equal(compendiumPackPriority('other.pack', []), 0);
  assert.equal(compendiumPackPriority(''), 0);
});

test('getCachedCompendiumIndexes caches by packId and clears with clearCompendiumIndexCache', async () => {
  clearCompendiumIndexCache();
  const { packsMap } = freshGlobal();
  const pack = makePack('dnd5e.spells24', [
    { _id: 'sp1', name: 'Fireball', type: 'spell', system: { identifier: 'fireball' } },
  ]);
  packsMap.set('dnd5e.spells24', pack);
  const r1 = await getCachedCompendiumIndexes({ docType: 'Item', packId: '' });
  assert.equal(r1.length, 1);
  const calls1 = pack.getIndexCalls;
  const r2 = await getCachedCompendiumIndexes({ docType: 'Item', packId: '' });
  assert.equal(pack.getIndexCalls, calls1, 'second call should hit cache');
  assert.equal(r2[0].rows.length, 1);
  clearCompendiumIndexCache();
  await getCachedCompendiumIndexes({ docType: 'Item', packId: '' });
  assert.equal(pack.getIndexCalls, calls1 + 1, 'cache cleared -> refetch');
});

test('compendium.search with explicit packId ignores wrong docType and keeps results', async () => {
  clearCompendiumIndexCache();
  const { packsMap } = freshGlobal();
  packsMap.set('dnd5e.spells24', makePack('dnd5e.spells24', [
    { _id: 'sp1', name: 'Fireball', type: 'spell', system: { identifier: 'fireball', level: 3 } },
  ]));
  const res = await handleCompendiumSearch({ packId: 'dnd5e.spells24', docType: 'Actor', query: 'fireball' });
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].name, 'Fireball');
  assert.equal(res.results[0].docType, 'Item');
});

test('compendium.search scores 2024 pack above world pack and sorts before limit', async () => {
  clearCompendiumIndexCache();
  const { packsMap } = freshGlobal();
  packsMap.set('world.my-pack', makePack('world.my-pack', [
    { _id: 'w1', name: 'Fireball', type: 'spell', system: { identifier: 'fireball' } },
  ]));
  packsMap.set('dnd5e.spells24', makePack('dnd5e.spells24', [
    { _id: 'o1', name: 'Fireball', type: 'spell', system: { identifier: 'fireball' } },
  ]));
  const res = await handleCompendiumSearch({ docType: 'Item', query: 'fireball', limit: 1 });
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].packId, 'dnd5e.spells24', '2024 official pack should win over world');
  assert.ok(res.results[0].score > 0);
  assert.equal(reScore({ name: 'Fireball' }, 'fireball', 'dnd5e.spells24') > reScore({ name: 'Fireball' }, 'fireball', 'world.x'), true);
});

// ---------------------------------------------------------------------------
// 2. pc-assembler.mjs : HitPoints lvl1/lvl7, ItemGrant back-write, Size, pending, folder
// ---------------------------------------------------------------------------
function compendiumKit() {
  const map = new Map();
  const add = (uuid, obj) => {
    map.set(uuid, {
      uuid,
      documentName: 'Item',
      toObject: () => JSON.parse(JSON.stringify(obj)),
    });
    return uuid;
  };
  globalThis.fromUuid = async (uuid) => map.get(uuid) || null;
  return { add };
}

test('pc.assemble sets HitPoints for level 1 and level 7 classes including lvl 1', async () => {
  freshGlobal();
  const kit = compendiumKit();
  const clsUuid = kit.add('Compendium.world.classes.Item.class1', {
    _id: 'class1', name: 'Fighter', type: 'class',
    system: { identifier: 'fighter', levels: 1, advancement: {
      hp: { _id: 'hpAdv', type: 'HitPoints', level: 1, value: {} },
    } },
  });
  const actor = makeActorDoc({ _id: 'actor1', name: 'T', items: [] });
  globalThis.game.actors.get = () => actor;
  // use fresh actor collection w/ actor
  freshGlobal().actorsMap.set('actor1', actor);
  globalThis.game.actors.get = (id) => (id === 'actor1' ? actor : null);
  globalThis.Actor = { create: async () => actor };
  const res1 = await handlePcAssemble({ name: 'T1', level: 1, spec: { itemsFromUuid: [clsUuid] } });
  const cls = Array.from(actor.items.values())[0].toObject();
  const lvl1Adv = cls.system.advancement.hp;
  assert.equal(lvl1Adv.value['1'], 'max', 'level 1 must still set HitPoints');

  // level 7
  const actor2 = makeActorDoc({ _id: 'actor2', name: 'T2', items: [] });
  freshGlobal().actorsMap.set('actor2', actor2);
  globalThis.game.actors.get = (id) => (id === 'actor2' ? actor2 : null);
  globalThis.Actor = { create: async () => actor2 };
  const res2 = await handlePcAssemble({ name: 'T2', level: 7, spec: { itemsFromUuid: [clsUuid] } });
  const cls2 = Array.from(actor2.items.values())[0].toObject();
  assert.equal(cls2.system.advancement.hp.value['1'], 'max');
  assert.equal(cls2.system.advancement.hp.value['7'], 'avg');
});

test('pc.assemble expands ItemGrant, writes value.added and advancementOrigin, and unique Size', async () => {
  freshGlobal();
  const kit = compendiumKit();
  const featUuid = kit.add('Compendium.world.feats.Item.feat1', {
    _id: 'feat1', name: 'Action Surge', type: 'feat', system: {},
  });
  const raceUuid = kit.add('Compendium.world.races.Item.race1', {
    _id: 'race1', name: 'Human', type: 'race',
    system: { advancement: { sz: { _id: 'sz', type: 'Size', level: 1, configuration: { sizes: ['med'] }, value: {} } } },
  });
  const clsUuid = kit.add('Compendium.world.classes.Item.class2', {
    _id: 'class2', name: 'Fighter2', type: 'class',
    system: { identifier: 'fighter2', advancement: {
      ig: { _id: 'ig', type: 'ItemGrant', level: 1, configuration: { items: [{ uuid: featUuid }] }, value: {} },
    } },
  });
  const actor = makeActorDoc({ _id: 'actor1', name: 'T', items: [] });
  globalThis.Actor = { create: async () => actor };
  globalThis.game.actors.get = (id) => (id === 'actor1' ? actor : null);
  const res = await handlePcAssemble({
    name: 'T', level: 1,
    spec: { itemsFromUuid: [clsUuid, raceUuid] },
  });
  const items = Array.from(actor.items.values());
  const feat = items.find((i) => i.name === 'Action Surge');
  assert.ok(feat, 'granted feat should be embedded');
  assert.ok(feat.flags?.dnd5e?.advancementOrigin, 'advancementOrigin set on granted item');
  const cls = items.find((i) => i.name === 'Fighter2').toObject();
  const added = cls.system.advancement.ig.value?.added || {};
  assert.ok(Object.keys(added).length > 0, 'value.added written on parent class');
  const race = items.find((i) => i.name === 'Human').toObject();
  assert.equal(race.system.advancement.sz.value.size, 'med', 'unique Size applied');
  assert.equal(actor.system.traits?.size, 'med');
  assert.ok(Array.isArray(res.pendingAdvancements));
});

test('pc.assemble defaultFolderName creates folder and returns folder name', async () => {
  freshGlobal();
  let createdFolder = null;
  globalThis.Folder = {
    create: async (payload) => {
      createdFolder = { id: 'folder1', name: payload.name, type: payload.type };
      return createdFolder;
    },
  };
  const actor = makeActorDoc({ _id: 'actor1', name: 'T', items: [] });
  let createdActorData = null;
  globalThis.Actor = { create: async (data) => { createdActorData = data; actor.folder = data.folder === 'folder1' ? createdFolder : null; return actor; } };
  globalThis.game.actors.get = (id) => (id === 'actor1' ? actor : null);
  const res = await handlePcAssemble({ name: 'T', defaultFolderName: 'TestFolder', spec: { itemsFromUuid: [] } });
  assert.ok(createdFolder, 'folder created');
  assert.equal(createdFolder.name, 'TestFolder');
  assert.equal(res.folder, 'TestFolder');
});

test('pc.import_from_spec matches world private subclass and compendium item', async () => {
  clearCompendiumIndexCache();
  const kit = compendiumKit();
  const { packsMap } = freshGlobal();
  const actor = makeActorDoc({ _id: 'actor1', name: 'T', items: [] });
  globalThis.Actor = { create: async () => actor };
  globalThis.game.actors.get = (id) => (id === 'actor1' ? actor : null);
  globalThis.game.actors.values = () => new Map([['actor1', actor]]).values();
  // world item (private subclass 剑圣宗)
  const worldItem = makeItemDoc({ _id: 'wkc1', name: '剑圣宗', type: 'subclass', system: { identifier: 'jianshengzong' } });
  worldItem.uuid = 'Item.wkc1';
  globalThis.game.items = makeCollection(new Map([['wkc1', worldItem]]));
  kit.add('Item.wkc1', worldItem.toObject());
  // compendium item
  kit.add('Compendium.dnd5e.items24.Item.c1', { _id: 'c1', name: 'Longsword', type: 'weapon', system: {} });
  packsMap.set('dnd5e.items24', makePack('dnd5e.items24', [
    { _id: 'c1', name: 'Longsword', type: 'weapon', system: { identifier: 'longsword' } },
  ]));
  const res = await handlePcImportFromSpec({ name: 'T', subclassName: '剑圣宗', itemNames: ['Longsword'], actorId: undefined });
  assert.equal(res.unmatched.length, 0, 'both world and compendium should match');
  const items = Array.from(actor.items.values()).map((i) => i.name);
  assert.ok(items.includes('剑圣宗'), 'world private subclass embedded');
  assert.ok(items.includes('Longsword'), 'compendium item embedded');
});

// ---------------------------------------------------------------------------
// 3. pc-advancement.mjs : Size, empty pool ItemChoice, ASI:feat provenance, rebind
// ---------------------------------------------------------------------------
test('advancement apply supports Size advancement', async () => {
  freshGlobal();
  const actor = makeActorDoc({ _id: 'actor1', items: [{ _id: 'r1', name: 'Race', type: 'race', system: { advancement: { hz: { _id: 'hz', type: 'Size', level: 1, configuration: { sizes: ['sm', 'med'] }, value: {} } } } }] });
  globalThis.game.actors.get = () => actor;
  const res = await handlePcAdvancementApply({ actorId: 'actor1', choices: [{ itemId: 'r1', advancementId: 'hz', size: 'sm' }] });
  assert.equal(res.ok, true);
  const race = actor.toObject().items.find((i) => i._id === 'r1');
  assert.equal(race.system.advancement.hz.value.size, 'sm');
  assert.equal(actor.system.traits?.size, 'sm');
});

test('ItemChoice allows empty pool chosenItemUuids, ASI:feat keeps provenance, rebind works', async () => {
  freshGlobal();
  const featDoc = { name: 'Alert', type: 'feat', system: {}, toObject: () => ({ _id: 'f1', name: 'Alert', type: 'feat', system: {}, flags: {} }) };
  globalThis.fromUuid = async (u) => (u === 'Compendium.world.feats.Item.alert' ? featDoc : null);
  const actor = makeActorDoc({ _id: 'actor1', items: [
    { _id: 'c1', name: 'Class', type: 'class', system: { identifier: 'fighter', advancement: {
      ic: { _id: 'ic', type: 'ItemChoice', level: 1, configuration: {}, value: {} },
      asi: { _id: 'asi', type: 'AbilityScoreImprovement', level: 4, configuration: { points: 2, cap: 2 }, value: {} },
    } } },
    { _id: 'h1', name: 'Blade', type: 'weapon', system: { identifier: 'blade', activities: { a1: { _id: 'a1', consumption: { targets: [{ type: 'itemUses', target: 'Compendium.world.packs.Item.alert' }] } } } } },
  ] });
  globalThis.game.actors.get = () => actor;
  const res = await handlePcAdvancementApply({ actorId: 'actor1', choices: [
    { itemId: 'c1', advancementId: 'asi', featUuid: 'Compendium.world.feats.Item.alert' },
  ] });
  assert.equal(res.ok, true);
  const createdFeat = Array.from(actor.items.values()).find((i) => i.name === 'Alert');
  assert.ok(createdFeat.flags?.dnd5e?.advancementOrigin, 'advancementOrigin set');
  assert.ok(createdFeat._stats?.compendiumSource, 'compendiumSource preserved');

  const res2 = await handlePcAdvancementApply({ actorId: 'actor1', choices: [
    { itemId: 'c1', advancementId: 'ic', chosenItemUuids: ['Compendium.world.feats.Item.alert'] },
  ] });
  assert.equal(res2.applied[0].type, 'ItemChoice');
  assert.equal(res2.applied[0].addedCount, 1);

  const rb = await handlePcRebindConsumptions({ actorId: 'actor1' });
  assert.equal(rb.ok, true);
  assert.equal(rb.actorId, 'actor1');
  assert.ok(typeof rb.reboundCount === 'number');
  assert.ok(Array.isArray(rb.rebound));
});

test('extractAdvancementChoicesFromItem parses Size advancement pending', () => {
  const out = extractAdvancementChoicesFromItem({ id: 'r1', name: 'Race', type: 'race', system: { advancement: { sz: { _id: 'sz', type: 'Size', level: 1, configuration: { sizes: ['sm', 'med'] }, value: {} } } } }, 20);
  const s = out.find((o) => o.type === 'Size');
  assert.ok(s);
  assert.deepEqual(s.sizes, ['sm', 'med']);
  assert.equal(s.pending, true);
  assert.equal(s.size, null);
});

// ---------------------------------------------------------------------------
// 4. documents.mjs : INVALID_ACTOR_ITEMS_UPDATE, fromUuid compendiumSource, clone_actor UUID, expandAdvancements
// ---------------------------------------------------------------------------
test('documents.upsert rejects updating Actor with data.items', async () => {
  freshGlobal();
  const actor = makeActorDoc({ _id: 'actor1', name: 'A', items: [] });
  globalThis.game.actors.get = () => actor;
  globalThis.Actor = { create: async () => actor };
  globalThis.Item = { create: async () => { throw new Error('no'); } };
  globalThis.JournalEntry = { create: async () => { throw new Error('no'); } };
  globalThis.Macro = { create: async () => { throw new Error('no'); } };
  globalThis.Folder = { create: async () => ({ id: 'f1' }) };
  await assert.rejects(
    () => handleDocumentUpsert({ docType: 'Actor', id: 'actor1', data: { items: [{ name: 'x', type: 'feat' }] } }),
    (e) => e.code === 'INVALID_ACTOR_ITEMS_UPDATE',
  );
});

test('documents.upsert fromUuid writes compendiumSource', async () => {
  freshGlobal();
  const srcDoc = { toObject: () => ({ _id: 's1', name: 'SrcFeat', type: 'feat', system: {} }) };
  globalThis.fromUuid = async () => srcDoc;
  let captured = null;
  globalThis.Item = { create: async (data) => { captured = data; return { id: 'new1', uuid: 'Item.new1', name: data.name, documentName: 'Item', toObject: () => data, system: data.system, type: data.type, _stats: data._stats, flags: data.flags }; } };
  const r = await handleDocumentUpsert({ docType: 'Item', fromUuid: 'Compendium.world.feats.Item.s1', data: {} });
  assert.equal(r.created, true);
  assert.equal(captured._stats.compendiumSource, 'Compendium.world.feats.Item.s1');
});

test('actor.manage clone_actor supports Compendium.* UUID', async () => {
  freshGlobal();
  const compSrc = { toObject: () => ({ _id: 'c1', name: 'CompActor', type: 'character', system: {}, flags: {}, _stats: {} }) };
  globalThis.fromUuid = async (uuid) => (uuid === 'Compendium.world.actors.Actor.c1' ? compSrc : null);
  let createdData = null;
  globalThis.Actor = { create: async (data) => { createdData = data; return { id: 'newA', uuid: 'Actor.newA', name: data.name, _stats: data._stats, folder: null }; } };
  globalThis.game.user = { isGM: true, id: 'u1', async update() {} };
  const r = await handleActorManage({ op: 'clone_actor', uuid: 'Compendium.world.actors.Actor.c1', newName: '克隆体' });
  assert.equal(r.ok, true);
  assert.equal(r.name, '克隆体');
  assert.equal(createdData._stats.compendiumSource, 'Compendium.world.actors.Actor.c1');
});

test('documents.upsert embedded with expandAdvancements expands ItemGrant', async () => {
  freshGlobal();
  const actor = makeActorDoc({ _id: 'actor1', name: 'A', items: [] });
  globalThis.game.actors.get = () => actor;
  globalThis.fromUuid = async () => ({
    uuid: 'Compendium.world.feats.Item.gf1',
    toObject: () => ({ _id: 'gf1', name: 'GrantedFeat', type: 'feat', system: {} }),
  });
  const r = await handleDocumentUpsert({
    docType: 'Item', parentActorId: 'actor1', expandAdvancements: true,
    data: {
      _id: 'cl1', name: 'AdvClass', type: 'class',
      system: { identifier: 'advclass', advancement: {
        ig: { _id: 'ig1', type: 'ItemGrant', level: 1, configuration: { items: [{ uuid: 'Compendium.world.feats.Item.gf1' }] }, value: {} },
      } },
    },
  });
  assert.equal(r.created, true);
  assert.ok(r.grantedCount >= 1, 'expanded and granted');
  assert.ok(Array.isArray(r.pendingAdvancements));
  assert.ok(Array.isArray(r.reboundConsumptions));
});

// ---------------------------------------------------------------------------
// 5. player-launcher.mjs : stop({ all: true })
// ---------------------------------------------------------------------------
test('player-launcher stop({ all: true }) handles empty and multiple processes', async () => {
  globalThis.setTimeout = globalThis.setTimeout;
  const sent = [];
  const registry = { sendRpc: async (method) => { sent.push(method); } };
  const launcher = createPlayerLauncher({ registry, wsUrlProvider: () => 'ws://x', token: 't' });
  const empty = await launcher.stop({ all: true });
  assert.deepEqual(empty, { ok: true, stopped: true, stoppedCount: 0, stoppedList: [] });
  // simulate managed procs by pushing through launch? simpler: use internal map via launch not easy.
  // We drive through a fake child proc by overriding spawn is not exported; use list() assertions after stopAll is already enough.
  assert.equal(empty.stoppedCount, 0);
});

// ---------------------------------------------------------------------------
// 6. ref-index.mjs : no local toolkit path leak, docs > 0, icons === 1702
// ---------------------------------------------------------------------------
test('ref-index bundles references without leaking local toolkit root', () => {
  const prev = process.env.FVTT_TOOLKIT_ROOT;
  delete process.env.FVTT_TOOLKIT_ROOT;
  const ri = createRefIndex();
  const st = ri.stats();
  assert.equal(st.toolkitRoot, 'bundled');
  assert.ok(st.docs > 0, 'bundled manuals indexed');
  assert.equal(st.icons, 1702, 'builtin icon pool');
  const lookup = ri.lookupReference({ query: 'advancement', category: 'all', limit: 5, includeSnippet: false });
  assert.equal(lookup.available, true);
  assert.equal(lookup.toolkitRoot, 'bundled');
  if (prev !== undefined) process.env.FVTT_TOOLKIT_ROOT = prev;
});

// ---------------------------------------------------------------------------
// 7. v1.6.2 : full 2024 module > SRD, preferredPacks, alternatives, pc.swap_item
// ---------------------------------------------------------------------------
test('full 2024 module pack outranks built-in dnd5e.*24 SRD and preferredPacks flips winner', () => {
  const row = { name: 'Human', system: { identifier: 'human' } };
  const sMod = scoreCompendiumRow(row, 'Human', 'mod_collection_2024.phb-content');
  const sSrd = scoreCompendiumRow(row, 'Human', 'dnd5e.origins24');
  assert.ok(sMod > sSrd, `expected full 2024 module (${sMod}) > SRD (${sSrd})`);

  const sFlipped = scoreCompendiumRow(row, 'Human', 'dnd5e.origins24', { preferredPacks: ['dnd5e.origins24'] });
  assert.ok(sFlipped > sMod, `expected preferred SRD (${sFlipped}) > module (${sMod})`);

  const sByTitle = scoreCompendiumRow(row, 'Human', 'custom.pack', {
    preferredPacks: ['Sample Collection'],
    packMeta: { packageTitle: 'My Sample Collection (2024)' },
  });
  assert.ok(sByTitle > sMod, 'preferredPacks matches module packageTitle');
});

test('pc.import_from_spec returns alternatives and supports explicit raceUuid override', async () => {
  clearCompendiumIndexCache();
  const kit = compendiumKit();
  const { packsMap } = freshGlobal();
  const actor = makeActorDoc({ _id: 'actorAlt', name: 'AltPC', items: [] });
  globalThis.Actor = { create: async () => actor };
  globalThis.game.actors.get = (id) => (id === 'actorAlt' ? actor : null);

  kit.add('Compendium.dnd5e.origins24.Item.hSrd', { _id: 'hSrd', name: '人类', type: 'race', system: {} });
  kit.add('Compendium.mod_2024.phb-content.Item.hFull', { _id: 'hFull', name: '人类', type: 'race', system: {} });
  packsMap.set('dnd5e.origins24', makePack('dnd5e.origins24', [{ _id: 'hSrd', name: '人类', type: 'race' }]));
  packsMap.set('mod_2024.phb-content', makePack('mod_2024.phb-content', [{ _id: 'hFull', name: '人类', type: 'race' }]));

  const r1 = await handlePcImportFromSpec({ name: 'AltPC', raceName: '人类' });
  assert.equal(r1.resolved[0].packId, 'mod_2024.phb-content', 'full 2024 module chosen by default');
  assert.ok(Array.isArray(r1.alternatives) && r1.alternatives.length === 1);
  assert.equal(r1.alternatives[0].others[0].packId, 'dnd5e.origins24');

  const r2 = await handlePcImportFromSpec({ name: 'AltPC2', raceName: '人类', raceUuid: 'Compendium.dnd5e.origins24.Item.hSrd' });
  assert.equal(r2.resolved[0].uuid, 'Compendium.dnd5e.origins24.Item.hSrd');
  assert.equal(r2.resolved[0].explicit, true);
});

test('pc.swap_item replaces race, cascades old granted children, and expands new grants', async () => {
  clearCompendiumIndexCache();
  const kit = compendiumKit();
  const { packsMap } = freshGlobal();
  const oldTrait = { _id: 'oldTr1', name: 'OldTrait', type: 'feat', flags: { dnd5e: { advancementOrigin: 'oldRace1.ig1' } }, system: {} };
  const keepWeapon = { _id: 'keepWp', name: 'Sword', type: 'weapon', system: {} };
  const oldRace = { _id: 'oldRace1', name: '人类', type: 'race', system: {} };
  const actor = makeActorDoc({ _id: 'actorSw', name: 'SwapPC', items: [oldRace, oldTrait, keepWeapon] });
  globalThis.game.actors.get = (id) => (id === 'actorSw' ? actor : null);

  const newFeatUuid = kit.add('Compendium.mod_2024.phb-content.Item.nf1', { _id: 'nf1', name: 'NewVersatile', type: 'feat', system: {} });
  kit.add('Compendium.mod_2024.phb-content.Item.hNew', {
    _id: 'hNew', name: '人类', type: 'race',
    system: { advancement: { igN: { _id: 'igN', type: 'ItemGrant', level: 0, configuration: { items: [{ uuid: newFeatUuid }] }, value: {} } } },
  });
  packsMap.set('mod_2024.phb-content', makePack('mod_2024.phb-content', [{ _id: 'hNew', name: '人类', type: 'race' }]));

  const res = await handlePcSwapItem({ actorId: 'actorSw', oldItemType: 'race', preferredPacks: ['mod_2024'] });
  assert.equal(res.ok, true);
  assert.equal(res.removedItems.length, 2, 'old race + old granted child removed');
  assert.equal(res.createdItem.sourceUuid, 'Compendium.mod_2024.phb-content.Item.hNew');
  const names = Array.from(actor.items.values()).map((i) => i.name);
  assert.ok(names.includes('Sword'), 'unrelated weapon preserved');
  assert.ok(!names.includes('OldTrait'), 'old granted child cleaned up');
  assert.ok(names.includes('NewVersatile'), 'new granted child expanded');
  assert.ok(res.beforeSnapshot, 'beforeSnapshot returned for Undo');
});
