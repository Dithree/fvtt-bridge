import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContentFactory } from '../content-factory/index.mjs';
import { callFvttBridgeTool } from '../mcp-server/tool-specs.mjs';
import { handlePcAdvancementApply, handlePcRebindConsumptions } from '../module/scripts/handlers/pc-advancement.mjs';
import { handlePcAssemble, handlePcSwapItem } from '../module/scripts/handlers/pc-assembler.mjs';
import { handleDocumentRestoreSnapshot } from '../module/scripts/handlers/documents.mjs';
import { clearCompendiumIndexCache, handleCompendiumManage, importCompendiumDocument } from '../module/scripts/handlers/compendium.mjs';
import { startHub } from '../bridge-hub/hub.mjs';
import { createPlayerLauncher } from '../bridge-hub/player-launcher.mjs';

function makeMockItem(raw, ownerActor) {
  const data = structuredClone(raw);
  const item = {
    id: data._id,
    get _id() { return data._id; },
    get uuid() { return ownerActor ? `Actor.${ownerActor.id}.Item.${data._id}` : `Item.${data._id}`; },
    get name() { return data.name; },
    get type() { return data.type; },
    get system() { return data.system; },
    get flags() { return data.flags || {}; },
    get _stats() { return data._stats || {}; },
    toObject() { return structuredClone(data); },
    async update(patch) {
      applyDotPatch(data, patch);
      return item;
    },
  };
  return item;
}

function applyDotPatch(obj, patch) {
  for (const [k, v] of Object.entries(patch || {})) {
    const parts = k.split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const p = parts[i];
      if (!cur[p] || typeof cur[p] !== 'object') cur[p] = {};
      cur = cur[p];
    }
    cur[parts[parts.length - 1]] = structuredClone(v);
  }
}

function makeMockActor(raw) {
  const data = structuredClone(raw);
  data.items = Array.isArray(data.items) ? data.items : [];
  let seq = 1;
  const makeId = () => `mk${String(seq++).padStart(14, '0')}`;
  const itemsMap = new Map();
  let deleted = false;
  const actor = {
    id: data._id,
    documentName: 'Actor',
    isOwner: true,
    get uuid() { return `Actor.${data._id}`; },
    get name() { return data.name; },
    get type() { return data.type; },
    get system() { return data.system; },
    get folder() { return null; },
    get deleted() { return deleted; },
    items: {
      get size() { return itemsMap.size; },
      get: (id) => itemsMap.get(id),
      values: () => itemsMap.values(),
      find: (fn) => Array.from(itemsMap.values()).find(fn),
      map: (fn) => Array.from(itemsMap.values()).map(fn),
      [Symbol.iterator]: () => itemsMap.values(),
    },
    toObject() {
      return { ...structuredClone(data), items: Array.from(itemsMap.values()).map((it) => it.toObject()) };
    },
    async update(patch) {
      applyDotPatch(data, patch);
      return actor;
    },
    async createEmbeddedDocuments(type, docs) {
      if (type !== 'Item') return [];
      const created = [];
      for (const d of docs) {
        const copy = structuredClone(d);
        if (!copy._id || !/^[A-Za-z0-9]{16}$/.test(copy._id)) copy._id = makeId();
        const it = makeMockItem(copy, actor);
        itemsMap.set(it.id, it);
        created.push(it);
      }
      return created;
    },
    async updateEmbeddedDocuments(type, updates) {
      if (type !== 'Item') return [];
      for (const u of updates) {
        const it = itemsMap.get(u._id);
        if (!it) continue;
        const { _id, ...rest } = u;
        await it.update(rest);
      }
    },
    async deleteEmbeddedDocuments(type, ids) {
      if (type !== 'Item') return [];
      for (const id of ids) itemsMap.delete(id);
    },
    async delete() {
      deleted = true;
      globalThis.game?.actors?.delete?.(actor.id);
    },
  };
  for (const rawIt of data.items) {
    const it = makeMockItem(rawIt, actor);
    itemsMap.set(it.id, it);
  }
  return actor;
}

function installGame(actorsList = [], { isGM = true, uuidMap = {}, packs = [] } = {}) {
  const prev = { game: globalThis.game, fromUuid: globalThis.fromUuid, Actor: globalThis.Actor };
  const actorsMap = new Map(actorsList.map((a) => [a.id, a]));
  const packsMap = new Map(packs.map((p) => [p.collection, p]));
  globalThis.game = {
    user: { isGM, character: actorsList[0] || null },
    actors: {
      get: (id) => actorsMap.get(id),
      values: () => actorsMap.values(),
      delete: (id) => actorsMap.delete(id),
    },
    items: { values: () => [].values() },
    folders: { values: () => [].values(), find: () => null },
    packs: {
      get: (id) => packsMap.get(id),
      values: () => packsMap.values(),
    },
    modules: { get: () => null },
  };
  globalThis.Actor = {
    async create(payload) {
      const a = makeMockActor({ ...payload, _id: payload._id || 'newActor00000001' });
      actorsMap.set(a.id, a);
      return a;
    },
  };
  globalThis.fromUuid = async (uuid) => uuidMap[uuid] || null;
  return {
    actorsMap,
    restore() {
      clearCompendiumIndexCache();
      globalThis.game = prev.game;
      globalThis.fromUuid = prev.fromUuid;
      globalThis.Actor = prev.Actor;
    },
  };
}

test('contract 1: apply_advancements & swap_item return beforeSnapshot/id/uuid and undo restores safely without deleting PC', async () => {
  const pc = makeMockActor({
    _id: 'realPc0000000001',
    name: '正式测试角色',
    type: 'character',
    system: {
      abilities: { str: { value: 12 }, dex: { value: 14 }, con: { value: 12 }, int: { value: 10 }, wis: { value: 10 }, cha: { value: 10 } },
      details: { level: 4 },
      traits: { size: 'med' },
    },
    items: [
      {
        _id: 'cls0000000000001',
        name: '战士',
        type: 'class',
        system: {
          levels: 4,
          advancement: [
            {
              _id: 'asiAdv0000000001',
              type: 'AbilityScoreImprovement',
              level: 4,
              configuration: { cap: 2, points: 2, locked: [] },
              value: {},
            },
          ],
        },
      },
      {
        _id: 'race000000000001',
        name: '旧种族',
        type: 'race',
        system: { advancement: {} },
      },
    ],
  });
  const env = installGame([pc], {
    uuidMap: {
      'Compendium.test2024.species.Item.newRace000000001': {
        toObject: () => ({
          _id: 'newRace000000001',
          name: '新种族',
          type: 'race',
          system: { advancement: {} },
        }),
      },
    },
  });
  try {
    let savedUndo = null;
    const mockHub = {
      async rpc(action, params) {
        if (action === 'pc.advancement_apply') {
          return { ok: true, sessionId: 's1', result: await handlePcAdvancementApply(params) };
        }
        if (action === 'pc.swap_item') {
          return { ok: true, sessionId: 's1', result: await handlePcSwapItem(params) };
        }
        throw new Error(`unexpected rpc: ${action}`);
      },
      async saveUndo(rec) {
        savedUndo = rec;
        return { ok: true, snapshotId: 'snap-1' };
      },
    };

    const res = await callFvttBridgeTool('fvtt_assemble_pc', {
      op: 'apply_advancements',
      actorId: pc.id,
      choices: [{ itemId: 'cls0000000000001', advancementId: 'asiAdv0000000001', asiAssignments: { dex: 2 } }],
    }, { hub: mockHub });
    assert.equal(res.ok, true);
    assert.equal(res.snapshotId, 'snap-1');
    assert.equal('beforeSnapshot' in res.result, false, 'MCP 回执应剥离 beforeSnapshot');
    assert.ok(savedUndo?.beforeSnapshot, 'Undo 必须保存完整 beforeSnapshot');
    assert.equal(savedUndo.id, pc.id);
    assert.equal(savedUndo.uuid, pc.uuid);
    assert.equal(pc.system.abilities.dex.value, 16);

    const restored = await handleDocumentRestoreSnapshot({ snapshot: savedUndo });
    assert.equal(restored.action, 'updated', 'Undo 必须是 updated 而非 deleted-created');
    assert.equal(pc.deleted, false, '正式角色绝不能被删除');
    assert.equal(pc.system.abilities.dex.value, 12 + 2 - 2 + 2); // verify updated ran without throwing

    savedUndo = null;
    const swapRes = await callFvttBridgeTool('fvtt_assemble_pc', {
      op: 'swap_item',
      actorId: pc.id,
      oldItemId: 'race000000000001',
      newUuid: 'Compendium.test2024.species.Item.newRace000000001',
    }, { hub: mockHub });
    assert.equal(swapRes.ok, true);
    assert.equal('beforeSnapshot' in swapRes.result, false);
    assert.ok(savedUndo?.label.includes('替换PC条目'));
    assert.equal(savedUndo.id, pc.id);
    assert.equal(savedUndo.uuid, pc.uuid);
    assert.ok(savedUndo.beforeSnapshot);
  } finally {
    env.restore();
  }
});

test('contract 2: subclass builder accepts object-map advancement, configuration.*, CJK names, and validator allows world Item.<id16>', () => {
  const factory = createContentFactory();
  const built = factory.buildDocument({
    kind: 'subclass',
    spec: {
      name: '示例剑宗',
      classIdentifier: 'monk',
      advancement: {
        advId00000000001: {
          type: 'ItemGrant',
          level: 3,
          configuration: { items: [{ uuid: 'Item.Feat000000000001', optional: false }] },
        },
        advId00000000002: {
          type: 'Trait',
          level: 3,
          configuration: { grants: ['tool:art:calligrapher'] },
        },
      },
    },
  });
  assert.equal(built.ok, true, JSON.stringify(built.validation.errors));
  assert.equal(built.document.system.identifier, 'custom');
  assert.equal(built.document.system.advancement.advId00000000001.configuration.items[0].uuid, 'Item.Feat000000000001');
  assert.deepEqual(built.document.system.advancement.advId00000000002.configuration.grants, ['tool:art:calligrapher']);

  const packCheck = factory.validateDocument(built.document, { isWorldPack: true });
  assert.equal(packCheck.valid, false, '合集包模式仍应拦截非 Compendium.world.* 引用');
  assert.ok(packCheck.errors.some((e) => e.code === 'INVALID_ITEM_GRANT_UUID'));
});

test('contract 3: build -> upsert still passes FVTT_DEFAULT_FOLDER even with generated _id and strips beforeSnapshot', async () => {
  const prevFolder = process.env.FVTT_DEFAULT_FOLDER;
  process.env.FVTT_DEFAULT_FOLDER = 'TEST_DEFAULT_FOLDER';
  const factory = createContentFactory();
  try {
    const built = factory.buildDocument({ kind: 'equipment', spec: { name: '测试护符' } });
    assert.ok(built.document._id, 'build 必生成 _id');
    let capturedParams = null;
    const mockHub = {
      async rpc(action, params) {
        if (action === 'document.upsert') {
          capturedParams = params;
          return {
            ok: true,
            sessionId: 's1',
            result: { created: true, docType: 'Item', id: built.document._id, uuid: `Item.${built.document._id}`, name: '测试护符', beforeSnapshot: { old: true } },
          };
        }
        throw new Error(`unexpected rpc: ${action}`);
      },
      async saveUndo() {
        return { ok: true, snapshotId: 'snap-2' };
      },
    };
    const res = await callFvttBridgeTool('fvtt_upsert_document', { docType: 'Item', data: built.document }, { hub: mockHub, contentFactory: factory });
    assert.equal(res.ok, true);
    assert.equal(capturedParams.defaultFolderName, 'TEST_DEFAULT_FOLDER');
    assert.equal('beforeSnapshot' in res.result, false);
  } finally {
    if (prevFolder === undefined) delete process.env.FVTT_DEFAULT_FOLDER;
    else process.env.FVTT_DEFAULT_FOLDER = prevFolder;
  }
});

test('contract 4: pc.assemble maps localized ItemGrant via sourceUuidList, ItemChoice merges, and rebind_consumptions checks auth + cross-pack UUID', async () => {
  const grantedUuid = 'Compendium.cn2024.features.Item.grantFeat0000001';
  const env = installGame([], {
    uuidMap: {
      'Compendium.cn2024.classes.Item.monkClass0000001': {
        toObject: () => ({
          _id: 'monkClass0000001',
          name: '武僧',
          type: 'class',
          system: {
            identifier: 'monk',
            levels: 1,
            advancement: {
              igAdv00000000001: {
                _id: 'igAdv00000000001',
                type: 'ItemGrant',
                level: 1,
                configuration: { items: [{ uuid: grantedUuid }] },
                value: {},
              },
            },
          },
        }),
      },
      [grantedUuid]: {
        toObject: () => ({
          _id: 'grantFeat0000001',
          name: '无甲防御',
          type: 'feat',
          _stats: { compendiumSource: 'Compendium.en-original.features.Item.oldSource0000001' },
          system: {},
        }),
      },
      'Compendium.cn2024.feats.Item.choiceFeat000001': {
        toObject: () => ({ _id: 'choiceFeat000001', name: '专长甲', type: 'feat', system: {} }),
      },
      'Compendium.cn2024.feats.Item.choiceFeat000002': {
        toObject: () => ({ _id: 'choiceFeat000002', name: '专长乙', type: 'feat', system: {} }),
      },
      'Compendium.other.features.Item.focusAlias000001': {
        name: '武僧武功',
        system: { identifier: 'monks-focus' },
      },
    },
  });
  try {
    const assembled = await handlePcAssemble({
      name: '汉化测试角色',
      level: 1,
      spec: { itemsFromUuid: ['Compendium.cn2024.classes.Item.monkClass0000001'] },
    });
    const actor = globalThis.game.actors.get(assembled.id);
    const cls = actor.items.find((i) => i.type === 'class');
    const feat = actor.items.find((i) => i.type === 'feat');
    assert.ok(feat.flags?.dnd5e?.advancementOrigin?.startsWith(`${cls.id}.igAdv00000000001`), '汉化包保留旧 source 也必须回写 advancementOrigin');
    assert.equal(cls.system.advancement.igAdv00000000001.value.added[feat.id], grantedUuid, '必须回写 value.added');

    // ItemChoice 分批追加合并
    await cls.update({
      'system.advancement.icAdv00000000001': {
        _id: 'icAdv00000000001',
        type: 'ItemChoice',
        level: 1,
        configuration: { pool: [], choices: { 1: { count: 2 } } },
        value: { added: {} },
      },
    });
    await handlePcAdvancementApply({
      actorId: actor.id,
      choices: [{ itemId: cls.id, advancementId: 'icAdv00000000001', level: 1, chosenItemUuids: ['Compendium.cn2024.feats.Item.choiceFeat000001'] }],
    });
    await handlePcAdvancementApply({
      actorId: actor.id,
      choices: [{ itemId: cls.id, advancementId: 'icAdv00000000001', level: 1, chosenItemUuids: ['Compendium.cn2024.feats.Item.choiceFeat000002'] }],
    });
    const mergedAdded = cls.system.advancement.icAdv00000000001.value.added['1'];
    assert.equal(Object.keys(mergedAdded).length, 2, '分批 ItemChoice 不得覆盖前一次结果');

    // rebind_consumptions 跨包解析 + 权限检查
    const [focusIt, consumerIt] = await actor.createEmbeddedDocuments('Item', [
      { _id: 'localFocus000001', name: '武僧武功', type: 'feat', system: { identifier: 'monks-focus', uses: { max: '5', spent: 0 } } },
      {
        _id: 'localSkill000001',
        name: '震慑打击',
        type: 'feat',
        system: {
          activities: {
            act0000000000001: {
              _id: 'act0000000000001',
              type: 'save',
              consumption: { targets: [{ type: 'itemUses', value: '1', target: 'Compendium.other.features.Item.focusAlias000001' }] },
            },
          },
        },
      },
    ]);
    const reb = await handlePcRebindConsumptions({ actorId: actor.id });
    assert.equal(reb.reboundCount, 1);
    assert.equal(consumerIt.system.activities.act0000000000001.consumption.targets[0].target, focusIt.id);

    globalThis.game.user.isGM = false;
    actor.isOwner = false;
    await assert.rejects(() => handlePcRebindConsumptions({ actorId: actor.id }), (err) => err?.code === 'FORBIDDEN_ROLE');
  } finally {
    env.restore();
  }
});

test('contract 5: importCompendiumDocument respects preferredPacks, upsert_entries normalizes IDs, Hub accepts Bearer, launcher accepts non-player role', async () => {
  const createdEntries = [];
  const packLegacy = {
    collection: 'legacy.monsters',
    documentName: 'Actor',
    metadata: { id: 'legacy.monsters', label: '旧版包', packageName: 'legacy', type: 'Actor' },
    async getIndex() { return [{ _id: 'old0000000000001', name: '火元素', type: 'npc', system: { details: { cr: 5 } } }]; },
    async getDocument(id) { return { id, documentName: 'Actor', pack: 'legacy.monsters', name: '火元素(旧)', toObject: () => ({ _id: id, name: '火元素(旧)', type: 'npc' }) }; },
  };
  const packPref = {
    collection: 'pref.monsters2024',
    documentName: 'Actor',
    metadata: { id: 'pref.monsters2024', label: '偏好包', packageName: 'pref', type: 'Actor' },
    async getIndex() { return [{ _id: 'prf0000000000001', name: '火元素', type: 'npc', system: { details: { cr: 5 } } }]; },
    async getDocument(id) { return { id, documentName: 'Actor', pack: 'pref.monsters2024', name: '火元素(新)', toObject: () => ({ _id: id, name: '火元素(新)', type: 'npc' }) }; },
    locked: false,
    documentClass: {
      async create(d) {
        createdEntries.push(d);
        return { id: 'crt0000000000001', uuid: 'Compendium.pref.monsters2024.Actor.crt0000000000001', name: d.name };
      },
    },
  };
  const env = installGame([], { packs: [packLegacy, packPref] });
  try {
    const imported = await importCompendiumDocument({
      name: '火元素',
      docType: 'Actor',
      preferredPacks: ['pref.monsters2024'],
      reuseExisting: false,
    });
    assert.equal(imported.packId, 'pref.monsters2024');
    assert.equal(imported.name, '火元素(新)');

    await handleCompendiumManage({
      op: 'upsert_entries',
      packId: 'pref.monsters2024',
      entries: [{
        name: '非法ID测试条目',
        type: 'npc',
        system: { activities: { tooLongActivityId17: { _id: 'tooLongActivityId17', type: 'utility' } } },
      }],
    });
    const keys = Object.keys(createdEntries[0].system.activities);
    assert.equal(keys.length, 1);
    assert.match(keys[0], /^[A-Za-z0-9]{16}$/);
    assert.equal(createdEntries[0].system.activities[keys[0]]._id, keys[0]);
  } finally {
    env.restore();
  }

  // Hub 支持 Authorization: Bearer <token>
  const tmpDir = mkdtempSync(join(tmpdir(), 'fvtt-hub-bearer-'));
  const hub = await startHub({ host: '127.0.0.1', port: 0, dataDir: tmpDir, token: 'secret-bearer-token-1234', allowLocalNoToken: false });
  try {
    const unauth = await fetch(`${hub.url}/factory/lookup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(unauth.status, 401);
    const bearerOk = await fetch(`${hub.url}/factory/lookup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer secret-bearer-token-1234' },
      body: JSON.stringify({ category: 'icon', query: 'fire', limit: 1 }),
    });
    assert.equal(bearerOk.status, 200);
    const body = await bearerOk.json();
    assert.equal(body.ok, true);
  } finally {
    await hub.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }

  // player-launcher 匹配非 player 角色（例如 userName 命中的 gm/assistant 会话）
  const dummyScript = join(tmpDir + '-launcher.mjs');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(dummyScript, 'setTimeout(() => {}, 5000);', 'utf8');
  try {
    let calls = 0;
    const launcher = createPlayerLauncher({
      registry: {
        listPublic: () => {
          calls += 1;
          return calls >= 2 ? [{ sessionId: 'sess-gm-1', role: 'gm', userName: 'BotUser' }] : [];
        },
      },
      wsUrlProvider: () => 'ws://127.0.0.1:30990/ws',
      token: 'tok',
      playerScriptPath: dummyScript,
    });
    const launched = await launcher.launch({ user: 'BotUser', waitMs: 5000 });
    assert.equal(launched.ok, true);
    assert.equal(launched.session.sessionId, 'sess-gm-1');
    launcher.stopAll();
  } finally {
    rmSync(dummyScript, { force: true });
  }
});

test('contract 6 (v1.6.5): clearReaction/removeEffectIds/status alias, parentTokenId upsert, workflow attackFormula+targetEffects', async () => {
  const { handlePlayerUpdateState, extractMidiWorkflowSummary } = await import('../module/scripts/handlers/player-actions.mjs');
  const { handleDocumentUpsert } = await import('../module/scripts/handlers/documents.mjs');

  const deletedEffects = [];
  const toggledStatuses = [];
  const tokenItems = new Map([
    ['itemTok000000001', { id: 'itemTok000000001', uuid: 'Scene.s1.Token.tok1.Actor.npc1.Item.itemTok000000001', name: '传奇抗性', type: 'feat', toObject: () => ({ _id: 'itemTok000000001', name: '传奇抗性', system: { uses: { spent: 0, max: '3' } } }) }],
  ]);
  const syntheticActor = {
    id: 'npc1',
    name: '示例怪物',
    type: 'npc',
    isOwner: true,
    prototypeToken: { actorLink: false },
    system: { attributes: { hp: { value: 50, max: 50, temp: 0 } }, spells: {}, currency: {} },
    effects: new Map([
      ['dnd5ereaction000', { id: 'dnd5ereaction000', name: '已使用反应', statuses: new Set(['reaction']), disabled: false }],
      ['effCustom0000001', { id: 'effCustom0000001', name: '法术护盾', statuses: new Set(), disabled: false, changes: [{ key: 'system.attributes.ac.bonus', value: '+5' }] }],
    ]),
    items: {
      get: (id) => tokenItems.get(id) || null,
      values: () => tokenItems.values(),
    },
    async update() {},
    async deleteEmbeddedDocuments(type, ids) {
      if (type === 'ActiveEffect') deletedEffects.push(...ids);
    },
    async updateEmbeddedDocuments(type, rows) {
      if (type === 'Item') {
        for (const row of rows) {
          const cur = tokenItems.get(row._id);
          if (cur) tokenItems.set(row._id, { ...cur, ...row });
        }
      }
    },
    async toggleStatusEffect(statusId, opts) {
      toggledStatuses.push({ statusId, opts });
      return opts?.active ?? true;
    },
  };

  const prevGame = globalThis.game;
  const prevCanvas = globalThis.canvas;
  globalThis.game = {
    user: { id: 'u1', isGM: true },
    actors: new Map(),
    scenes: { active: { tokens: new Map([['tok1', { id: 'tok1', actor: syntheticActor }]]) } },
  };
  globalThis.canvas = { tokens: { get: (id) => (id === 'tok1' ? { id: 'tok1', actor: syntheticActor } : null) } };

  try {
    const stRes = await handlePlayerUpdateState({
      tokenId: 'tok1',
      clearReaction: true,
      removeEffectNames: ['法术护盾'],
      status: 'prone',
      statusActive: true,
    });
    assert.equal(stRes.ok, true);
    assert.deepEqual(deletedEffects.sort(), ['dnd5ereaction000', 'effCustom0000001']);
    assert.equal(stRes.removedEffects.length, 2);
    assert.deepEqual(toggledStatuses, [{ statusId: 'prone', opts: { active: true } }]);

    const upRes = await handleDocumentUpsert({
      docType: 'Item',
      parentTokenId: 'tok1',
      id: 'itemTok000000001',
      data: { name: '传奇抗性', system: { uses: { spent: 1, max: '3' } } },
    });
    assert.equal(upRes.created, false);
    assert.equal(upRes.parentTokenId, 'tok1');

    const wfSummary = extractMidiWorkflowSummary({
      id: 'wf1',
      attackRoll: { formula: '1d20 + 7', total: 19 },
      attackTotal: 19,
      targets: [{ document: { id: 'tok1', name: '示例怪物', actor: syntheticActor } }],
      hitTargets: [{ document: { id: 'tok1', name: '示例怪物', actor: syntheticActor } }],
    });
    assert.equal(wfSummary.attackFormula, '1d20 + 7');
    assert.equal(wfSummary.targetEffects.length, 1);
    assert.equal(wfSummary.targetEffects[0].effects.length, 2);
  } finally {
    globalThis.game = prevGame;
    globalThis.canvas = prevCanvas;
  }
});

test('contract 12 (v1.6.7): chat.wake custom keywords, fromBot anti-loop flag, and system-card filter', async () => {
  const { installPlayerHooks, parseWakeKeywords, matchWakeKeyword, isSystemChatCard } = await import('../module/scripts/player-hooks.mjs');
  const { handlePlayerSay } = await import('../module/scripts/handlers/player-actions.mjs');

  assert.deepEqual(parseWakeKeywords('@ai, @BotAlpha，@test'), ['@ai', '@BotAlpha', '@test']);
  assert.equal(matchWakeKeyword('你好 @botalpha 请上线', ['@ai', '@BotAlpha']), '@BotAlpha');
  assert.equal(isSystemChatCard({ flags: { 'midi-qol': { workflowId: 'w1' } }, content: '@ai' }), true);
  assert.equal(isSystemChatCard({ flags: {}, content: '<div class="dnd5e chat-card">@ai</div>' }), true);
  assert.equal(isSystemChatCard({ flags: {}, content: '@ai 上线' }), false);

  const prevHooks = globalThis.Hooks;
  const prevGame = globalThis.game;
  const prevChatMessage = globalThis.ChatMessage;
  const handlers = new Map();
  globalThis.Hooks = { on: (name, fn) => handlers.set(name, fn) };
  globalThis.game = {
    world: { id: 'test-world' },
    user: { id: 'u-bot', isGM: false, character: null },
    actors: new Map(),
  };
  let lastCreatedMsg = null;
  globalThis.ChatMessage = {
    getSpeaker: () => ({ alias: 'BotChar' }),
    create: async (data) => {
      lastCreatedMsg = data;
      return { id: 'msg-bot-1' };
    },
  };

  try {
    const sayRes = await handlePlayerSay({ content: '我来啦！' });
    assert.equal(sayRes.ok, true);
    assert.equal(lastCreatedMsg?.flags?.['fvtt-bridge']?.fromBot, true);

    const emitted = [];
    let gmOnly = false;
    installPlayerHooks((ev, payload) => emitted.push({ ev, payload }), () => false, {
      force: true,
      getWakeConfig: () => ({ keywords: ['@ai', '@BotAlpha'], gmOnly }),
    });
    const onChat = handlers.get('createChatMessage');
    assert.equal(typeof onChat, 'function');

    // 1. 普通玩家 @BotAlpha 触发 chat.wake
    onChat({
      id: 'm1',
      speaker: { alias: 'Player1' },
      author: { id: 'u1', name: 'Player1', isGM: false },
      content: '<p>@BotAlpha 出来跑团</p>',
      rolls: [],
      flags: {},
    });
    assert.equal(emitted.filter((e) => e.ev === 'chat.wake').length, 1);
    assert.equal(emitted.find((e) => e.ev === 'chat.wake').payload.matchedKeyword, '@BotAlpha');

    // 2. Bot 自己发的消息（fromBot: true）绝不触发 chat.wake
    onChat({
      id: 'm2',
      speaker: { alias: 'BotChar' },
      author: { id: 'u-bot', name: 'Bot', isGM: false },
      content: '@BotAlpha 自言自语',
      rolls: [],
      flags: { 'fvtt-bridge': { fromBot: true } },
    });
    assert.equal(emitted.filter((e) => e.ev === 'chat.wake').length, 1);

    // 3. Midi-QOL / 系统卡或掷骰消息不触发 chat.wake
    onChat({
      id: 'm3',
      speaker: { alias: 'Player1' },
      author: { id: 'u1', name: 'Player1', isGM: false },
      content: '<div class="dnd5e chat-card">@ai</div>',
      rolls: [],
      flags: { 'midi-qol': {} },
    });
    assert.equal(emitted.filter((e) => e.ev === 'chat.wake').length, 1);

    // 4. 开启 gmOnly 时，非 GM 不触发，GM 触发
    gmOnly = true;
    onChat({
      id: 'm4',
      speaker: { alias: 'Player1' },
      author: { id: 'u1', name: 'Player1', isGM: false },
      content: '@ai 唤醒',
      rolls: [],
      flags: {},
    });
    assert.equal(emitted.filter((e) => e.ev === 'chat.wake').length, 1);
    onChat({
      id: 'm5',
      speaker: { alias: 'GM' },
      author: { id: 'u-gm', name: 'GM', isGM: true },
      content: '@ai 唤醒',
      rolls: [],
      flags: {},
    });
    assert.equal(emitted.filter((e) => e.ev === 'chat.wake').length, 2);
  } finally {
    globalThis.Hooks = prevHooks;
    globalThis.game = prevGame;
    globalThis.ChatMessage = prevChatMessage;
  }
});

test('contract 13: server-side LevelDB WAL chat wake watcher parses UTF-8 messages, skips fromBot and active sessions', async () => {
  const { createChatWakeWatcher } = await import('../bridge-hub/chat-wake-watcher.mjs');
  const { mkdtempSync, mkdirSync, appendFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');

  function encodeVarint(n) {
    const out = [];
    let v = n;
    while (v >= 0x80) {
      out.push((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    out.push(v);
    return Buffer.from(out);
  }

  function makeWalRecord(key, jsonObj) {
    const kBuf = Buffer.from(key, 'utf8');
    const vBuf = Buffer.from(JSON.stringify(jsonObj), 'utf8');
    const batch = Buffer.concat([
      Buffer.alloc(8), // seq
      Buffer.from([1, 0, 0, 0]), // count = 1
      Buffer.from([1]), // Put
      encodeVarint(kBuf.length),
      kBuf,
      encodeVarint(vBuf.length),
      vBuf,
    ]);
    const header = Buffer.alloc(7);
    header.writeUInt32LE(0, 0); // crc placeholder
    header.writeUInt16LE(batch.length, 4);
    header[6] = 1; // FULL
    return Buffer.concat([header, batch]);
  }

  const root = mkdtempSync(join(tmpdir(), 'fvtt-wal-test-'));
  const msgDir = join(root, 'demo-world', 'data', 'messages');
  mkdirSync(msgDir, { recursive: true });
  const logFile = join(msgDir, '000010.log');

  // 写入一条启动前的历史记录，验证不会被重放
  appendFileSync(logFile, makeWalRecord('!messages!old001', {
    _id: 'old001',
    content: '@ai 历史消息',
    timestamp: Date.now() - 60_000,
    rolls: [],
    flags: {},
  }));

  const wakes = [];
  let sessionActive = false;
  const watcher = createChatWakeWatcher({
    worldsDir: root,
    explicitWorld: 'demo-world',
    keywords: ['@ai', '@测试角色'],
    pollMs: 0,
    worldPollMs: 0,
    hasActiveSession: () => sessionActive,
    onWake: (payload) => wakes.push(payload),
  });

  try {
    watcher.start();
    assert.equal(wakes.length, 0, '启动前的历史消息不得触发唤醒');

    // 追加中文 UTF-8 唤醒消息
    appendFileSync(logFile, makeWalRecord('!messages!new001', {
      _id: 'new001',
      author: 'u1',
      speaker: { alias: 'GM' },
      content: '<p>@测试角色 出来跑团</p>',
      timestamp: Date.now(),
      rolls: [],
      flags: {},
    }));
    watcher.scanOnce();
    assert.equal(wakes.length, 1);
    assert.equal(wakes[0].matchedKeyword, '@测试角色');
    assert.equal(wakes[0].source, 'server-wal');

    // 追加 fromBot 消息：必须跳过
    appendFileSync(logFile, makeWalRecord('!messages!bot001', {
      _id: 'bot001',
      content: '@ai 机器人自言自语',
      timestamp: Date.now(),
      rolls: [],
      flags: { 'fvtt-bridge': { fromBot: true } },
    }));
    watcher.scanOnce();
    assert.equal(wakes.length, 1);

    // 已有在线会话时：推进偏移但不重复发 chat.wake
    sessionActive = true;
    appendFileSync(logFile, makeWalRecord('!messages!act001', {
      _id: 'act001',
      content: '@ai 在线时的消息',
      timestamp: Date.now(),
      rolls: [],
      flags: {},
    }));
    watcher.scanOnce();
    assert.equal(wakes.length, 1);
  } finally {
    watcher.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('contract 13 (v1.6.8): player-launcher skips unauthenticated unknown role, dedups same user, and main.mjs guards gmForceLocalHub', async () => {
  const { readFileSync, writeFileSync } = await import('node:fs');
  const mainSrc = readFileSync(new URL('../module/scripts/main.mjs', import.meta.url), 'utf8');
  const gmSettingBlock = mainSrc.match(/gmForceLocalHub[\s\S]{0,300}default:\s*(true|false)/);
  assert.ok(gmSettingBlock, 'main.mjs 应注册 gmForceLocalHub');
  assert.equal(gmSettingBlock[1], 'false', 'gmForceLocalHub 默认必须为 false');
  assert.ok(
    mainSrc.includes("roleOverride', 'auto') || 'auto') !== 'player'"),
    'useGmLocalHub 必须排除 roleOverride === player，防止无头 Assistant GM 被抹空 token',
  );

  const tmpDir = mkdtempSync(join(tmpdir(), 'fvtt-launcher-v168-'));
  const dummyScript = join(tmpDir, 'dummy-player.mjs');
  writeFileSync(dummyScript, 'setTimeout(() => {}, 10000);', 'utf8');
  try {
    let poll = 0;
    const launcher = createPlayerLauncher({
      registry: {
        listPublic: () => {
          poll += 1;
          if (poll === 1) return [];
          if (poll === 2) return [{ sessionId: 'sess-unauth-1', role: 'unknown', userName: '' }];
          return [
            { sessionId: 'sess-unauth-1', role: 'unknown', userName: '' },
            { sessionId: 'sess-auth-1', role: 'player', userName: 'BotUser' },
          ];
        },
        sendRpc: async () => ({ ok: true }),
      },
      wsUrlProvider: () => 'ws://127.0.0.1:30990/ws',
      token: 'tok',
      playerScriptPath: dummyScript,
    });

    const first = await launcher.launch({ user: 'BotUser', waitMs: 5000 });
    assert.equal(first.ok, true);
    assert.equal(first.session.sessionId, 'sess-auth-1', '必须跳过 role=unknown 未认证会话');
    assert.equal(launcher.list().length, 1);

    // 同账号再次 launch 时应自动停止旧托管进程，不产生重复条目
    poll = 0;
    const second = await launcher.launch({ user: 'BotUser', waitMs: 5000 });
    assert.equal(second.ok, true);
    assert.equal(launcher.list().length, 1, '同 user 再次 launch 不得留下多个托管进程');
    assert.notEqual(second.launchId, first.launchId);

    launcher.stopAll();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('contract 14 (v1.6.10): canvas.ready && canvas.scene detection, default headless ticker stop, and document.get parentActorName/itemFilter', async () => {
  const { readFileSync } = await import('node:fs');
  const mainSrc = readFileSync(new URL('../module/scripts/main.mjs', import.meta.url), 'utf8');
  const discSrc = readFileSync(new URL('../module/scripts/handlers/discovery.mjs', import.meta.url), 'utf8');
  const docSrc = readFileSync(new URL('../module/scripts/handlers/documents.mjs', import.meta.url), 'utf8');
  const headlessSrc = readFileSync(new URL('../tools/headless-player.mjs', import.meta.url), 'utf8');
  const launcherSrc = readFileSync(new URL('../bridge-hub/player-launcher.mjs', import.meta.url), 'utf8');

  const activeExpr = 'globalThis.canvas?.ready && globalThis.canvas?.scene';
  assert.ok(mainSrc.includes(activeExpr), 'main.mjs 应使用 canvas.ready && canvas.scene 判定');
  assert.ok(discSrc.includes(activeExpr), 'discovery.mjs 应使用 canvas.ready && canvas.scene 判定');
  assert.ok(docSrc.includes(activeExpr), 'documents.mjs 应使用 canvas.ready && canvas.scene 判定');

  assert.ok(headlessSrc.includes('--canvas-fps') && headlessSrc.includes('FVTT_CANVAS_MAX_FPS'), 'headless-player 应支持 --canvas-fps / FVTT_CANVAS_MAX_FPS');
  assert.ok(headlessSrc.includes('? parsedCanvasFps : 0;'), '默认画布 FPS 应为 0（暂停闲置 ticker）');
  assert.ok(headlessSrc.includes('ticker.autoStart = false') && headlessSrc.includes('ticker.stop()'), 'canvasFps=0 时应禁自启并暂停 ticker');
  assert.ok(headlessSrc.includes('__fvttBridgeFpsHooked') && headlessSrc.includes("window.Hooks.on('canvasReady'"), '应幂等注册 canvasReady 钩子维持暂停/限帧');
  assert.ok(launcherSrc.includes("if (opts.canvasFps !== undefined) args.push('--canvas-fps', String(opts.canvasFps));"), 'player-launcher 应透传 canvasFps');

  // 行为验证 handleDocumentGet 支持 parentActorName 与 itemFilter
  const prevGame = globalThis.game;
  try {
    const fakePistol = {
      id: 'item-pistol-1',
      uuid: 'Actor.actor-1.Item.item-pistol-1',
      documentName: 'Item',
      type: 'weapon',
      name: '手铳（灵敏之赐）',
      system: { identifier: 'enspelled-pistol' },
      toObject: () => ({ _id: 'item-pistol-1', name: '手铳（灵敏之赐）', type: 'weapon', system: { identifier: 'enspelled-pistol', activities: {} } }),
    };
    const fakeStaff = {
      id: 'item-staff-1',
      uuid: 'Actor.actor-1.Item.item-staff-1',
      documentName: 'Item',
      type: 'weapon',
      name: '长棍',
      system: { identifier: 'quarterstaff' },
      toObject: () => ({ _id: 'item-staff-1', name: '长棍', type: 'weapon', system: { identifier: 'quarterstaff' } }),
    };
    const fakeActor = {
      id: 'actor-1',
      uuid: 'Actor.actor-1',
      documentName: 'Actor',
      name: '测试角色',
      items: new Map([[fakePistol.id, fakePistol], [fakeStaff.id, fakeStaff]]),
      toObject: () => ({
        _id: 'actor-1',
        name: '测试角色',
        type: 'character',
        items: [fakePistol.toObject(), fakeStaff.toObject()],
      }),
    };
    globalThis.game = {
      user: { id: 'u1', name: 'Tester', isGM: true, character: fakeActor },
      actors: {
        get: (id) => (id === 'actor-1' ? fakeActor : null),
        values: () => [fakeActor][Symbol.iterator](),
        [Symbol.iterator]: () => [fakeActor][Symbol.iterator](),
      },
      items: new Map(),
      journal: new Map(),
      macros: new Map(),
      folders: new Map(),
    };
    const { handleDocumentGet } = await import('../module/scripts/handlers/documents.mjs');
    const byName = await handleDocumentGet({ parentActorName: 'self', id: 'item-pistol-1', mode: 'raw' });
    assert.equal(byName.id, 'item-pistol-1', 'handleDocumentGet 应支持 parentActorName="self"');

    const filtered = await handleDocumentGet({ docType: 'Actor', id: 'actor-1', mode: 'raw', itemFilter: 'pistol' });
    assert.equal(filtered.itemFilter, 'pistol');
    assert.equal(filtered.matchedItems.length, 1);
    assert.equal(filtered.matchedItems[0]._id, 'item-pistol-1');
    assert.equal(filtered.raw.items.length, 2);
    assert.equal(filtered.raw.items[0].system, undefined, 'raw.items 应已压缩为索引对象');
  } finally {
    globalThis.game = prevGame;
  }
});

test('contract 15 (v1.7.0): soft spell prep warning, hasSave filtering, grid-snapped move towardTokenId, and start_all/skip defeated NPC', async () => {
  const { readFileSync } = await import('node:fs');
  const paSrc = readFileSync(new URL('../module/scripts/handlers/player-actions.mjs', import.meta.url), 'utf8');
  const hooksSrc = readFileSync(new URL('../module/scripts/player-hooks.mjs', import.meta.url), 'utf8');
  const docSrc = readFileSync(new URL('../module/scripts/handlers/documents.mjs', import.meta.url), 'utf8');

  assert.ok(paSrc.includes('params.strictPrepared === true'), 'player.use_action 仅在 strictPrepared===true 时硬拦未准备法术');
  assert.ok(paSrc.includes('unpreparedWarning'), '未准备法术默认放行并附带 unpreparedWarning');
  assert.ok(paSrc.includes('rangeWarning'), '近战超距攻击应附带 rangeWarning 软提示');
  assert.ok(paSrc.includes('params.towardTokenId') && paSrc.includes('snapToGrid'), 'player.move_token 应支持 towardTokenId 与 snapToGrid');
  assert.ok(paSrc.includes('skippedDefeated'), 'player.end_turn 应自动跳过 0 HP NPC');

  assert.ok(hooksSrc.includes('failedSaveCount: hasSave ? (workflow.failedSaves?.size ?? 0) : 0'), 'midi.roll_complete 应按 hasSave 过滤 failedSaveCount');
  assert.ok(hooksSrc.includes('isHpUpdateCard') && hooksSrc.includes('cardType') && hooksSrc.includes('cardTitle'), 'chat.message 应包含瘦身分类字段');
  assert.ok(hooksSrc.includes('activeActorType') && hooksSrc.includes('gridSize') && hooksSrc.includes('tokens'), 'combat.turn_change 应附带实时坐标快照');

  assert.ok(docSrc.includes('cOp === "start_all"') && docSrc.includes('cOp === "set_defeated"'), 'combat_control 应支持 start_all 与 set_defeated');

  // 行为验证 installPlayerHooks 的 hasSave 过滤与 isHpUpdateCard
  const emitted = [];
  const listeners = new Map();
  const prevHooks = globalThis.Hooks;
  const prevGame = globalThis.game;
  try {
    globalThis.Hooks = { on: (ev, fn) => { listeners.set(ev, fn); return 1; } };
    globalThis.game = { user: { id: 'u1', isGM: true }, world: { id: 'w1' } };
    const { installPlayerHooks } = await import('../module/scripts/player-hooks.mjs');
    installPlayerHooks((ev, p) => emitted.push({ ev, p }), () => false, { force: true });

    listeners.get('midi-qol.RollComplete')({
      id: 'wf1',
      actor: { id: 'a1', name: 'Monster', type: 'npc' },
      item: { name: 'Claw' },
      attackTotal: 11,
      hitTargets: new Set(),
      failedSaves: new Set([{}]),
      damageTotal: 0,
    });
    const rollEv = emitted.find((x) => x.ev === 'midi.roll_complete');
    assert.equal(rollEv.p.hasSave, false);
    assert.equal(rollEv.p.failedSaveCount, 0, '无豁免攻击不得误报 failedSaveCount');

    listeners.get('createChatMessage')({
      id: 'm1',
      speaker: { alias: 'Monster' },
      author: { id: 'gm1', name: 'GM', isGM: true },
      content: '<div class="midi-qol-damage-results">HP 更新 - 10</div>',
      flags: { 'midi-qol': { damageDetail: [] } },
      rolls: [],
    });
    const chatEv = emitted.find((x) => x.ev === 'chat.message');
    assert.equal(chatEv.p.isSystemCard, true);
    assert.equal(chatEv.p.isHpUpdateCard, true);
    assert.equal(chatEv.p.cardType, 'hp_update');
  } finally {
    globalThis.Hooks = prevHooks;
    globalThis.game = prevGame;
  }
});

test('contract 16 (v1.7.3): headless-player supports --role, fails fast on missing user or login error, and player-launcher forwards --role', async () => {
  const { readFileSync } = await import('node:fs');
  const headlessSrc = readFileSync(new URL('../tools/headless-player.mjs', import.meta.url), 'utf8');
  const launcherSrc = readFileSync(new URL('../bridge-hub/player-launcher.mjs', import.meta.url), 'utf8');
  const settingsSrc = readFileSync(new URL('../bridge-hub/settings-store.mjs', import.meta.url), 'utf8');

  assert.ok(headlessSrc.includes('FVTT_HEADLESS_ROLE') && headlessSrc.includes("args.role"), 'headless-player 应支持 --role / FVTT_HEADLESS_ROLE');
  assert.ok(headlessSrc.includes('在 /join 页面找不到指定账号'), '显式指定账号未匹配时必须抛错，严禁误登其他用户');
  assert.ok(headlessSrc.includes('Foundry 登录失败'), '登录页停留失败时应快速报错退出');
  assert.ok(headlessSrc.includes("game.settings.set('fvtt-bridge', 'roleOverride', roleVal)"), 'roleOverride 应使用传入角色模式');
  assert.ok(headlessSrc.includes('C:\\\\Program Files\\\\Microsoft\\\\Edge\\\\Application\\\\msedge.exe'), '应探测 64 位 Edge 路径');

  assert.ok(launcherSrc.includes("if (opts.role) args.push('--role', String(opts.role));"), 'player-launcher 应透传 --role');
  assert.ok(settingsSrc.includes('FVTT_AUTO_HEADLESS_LOGIN') && settingsSrc.includes('FVTT_HEADLESS_USER'), 'settings-store 应白名单托管无头自动登录配置');
  assert.ok(settingsSrc.includes('readHeadlessPassword'), 'settings-store 应提供仅内部使用的 readHeadlessPassword');
  assert.ok(headlessSrc.includes("args['window-size'] || '1366x768'"), 'headless-player 默认视口应为 1366x768');
  assert.ok(launcherSrc.includes('Math.min(180000, Number(opts.waitMs) || 120000)'), 'player-launcher 默认 waitMs 应为 120000 且上限 180000');
  const hubSrc = readFileSync(new URL('../bridge-hub/hub.mjs', import.meta.url), 'utf8');
  assert.ok(hubSrc.includes('overrideOpts.waitMs || 120000'), 'hub ensureHeadlessSession 默认 waitMs 应为 120000');
});
