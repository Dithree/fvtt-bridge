import test from 'node:test';
import assert from 'node:assert/strict';
import { handleSandboxTest } from '../module/scripts/handlers/sandbox-test.mjs';

function setupMockFoundry(uuidMap = {}) {
  const prev = {
    game: globalThis.game,
    Actor: globalThis.Actor,
    fromUuid: globalThis.fromUuid,
    canvas: globalThis.canvas,
  };

  const actors = new Map();
  const tokens = new Map();
  let seq = 1;

  const scene = {
    tokens: { values: () => tokens.values() },
    async createEmbeddedDocuments(type, docs) {
      if (type === 'Token') {
        return docs.map((d) => {
          const id = `tok_${seq++}`;
          const tok = {
            id,
            name: d.name,
            actor: actors.get(d.actorId),
          };
          tokens.set(id, tok);
          return tok;
        });
      }
      return [];
    },
    async deleteEmbeddedDocuments(type, ids) {
      if (type === 'Token') {
        for (const id of ids) tokens.delete(id);
      }
    },
  };

  globalThis.game = {
    user: { isGM: true },
    scenes: { active: scene },
    actors: { values: () => actors.values() },
    messages: { size: 0 },
  };
  globalThis.canvas = { scene, tokens: { get: (id) => tokens.get(id) } };

  globalThis.Actor = {
    async create(payload) {
      const id = `act_${seq++}`;
      const embeddedItems = [];
      const actorObj = {
        id,
        name: payload.name,
        type: payload.type,
        system: structuredClone(payload.system || {}),
        effects: { values: () => [] },
        items: { values: () => embeddedItems.values() },
        lastCreatedItems: embeddedItems,
        async createEmbeddedDocuments(type, docs) {
          if (type === 'Item') {
            return docs.map((d) => {
              const it = {
                ...structuredClone(d),
                id: `itm_${seq++}`,
                system: {
                  ...structuredClone(d.system || {}),
                  activities: Object.fromEntries(
                    Object.entries(d.system?.activities || {}).map(([k, v]) => [
                      k,
                      {
                        ...v,
                        async use() {
                          globalThis.game.messages.size += 1;
                          return { used: true };
                        },
                      },
                    ])
                  ),
                },
              };
              embeddedItems.push(it);
              return it;
            });
          }
          return [];
        },
        async getTokenDocument(opts = {}) {
          return {
            toObject: () => ({ name: actorObj.name, actorId: id, ...opts }),
          };
        },
        async delete() {
          actors.delete(id);
        },
      };
      actors.set(id, actorObj);
      return actorObj;
    },
  };

  globalThis.fromUuid = async (uuid) => uuidMap[uuid] || null;

  return {
    actors,
    tokens,
    restore() {
      globalThis.game = prev.game;
      globalThis.Actor = prev.Actor;
      globalThis.fromUuid = prev.fromUuid;
      globalThis.canvas = prev.canvas;
    },
  };
}

test('sandbox.test resolves item uuid, auto-equips/attunes equipment, runs activity, and cleans up', async () => {
  let createdActorSnapshot = null;
  const mock = setupMockFoundry({
    'Item.belt000000000001': {
      documentName: 'Item',
      toObject: () => ({
        _id: 'belt000000000001',
        name: '测试腰带',
        type: 'equipment',
        system: {
          attunement: 'required',
          activities: {
            act0000000000001: { _id: 'act0000000000001', type: 'utility', name: '恢复' },
          },
        },
      }),
    },
  });
  const origCreate = globalThis.Actor.create;
  globalThis.Actor.create = async (payload) => {
    const a = await origCreate(payload);
    createdActorSnapshot = a;
    return a;
  };
  try {
    const res = await handleSandboxTest({ uuid: 'Item.belt000000000001', runActivity: true });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.leftover, 0);
    assert.equal(res.testedTarget.itemUuid, 'Item.belt000000000001');
    assert.equal(res.testedTarget.itemName, '测试腰带');
    assert.equal(res.derived.type, 'character');
    assert.equal(createdActorSnapshot.lastCreatedItems[0].system.equipped, true);
    assert.equal(createdActorSnapshot.lastCreatedItems[0].system.attuned, true);
    assert.equal(res.activityResult.ok, true);
    assert.equal(res.activityResult.chatDelta, 1);
  } finally {
    mock.restore();
  }
});

test('sandbox.test clones actor uuid under ZZZ_BridgeTest_ prefix without touching original', async () => {
  const originalActor = {
    documentName: 'Actor',
    name: '正式角色',
    type: 'character',
    _id: 'realActor0000001',
    system: { attributes: { ac: { value: 17 }, hp: { value: 42, max: 42 } }, abilities: {} },
    toObject() {
      return { _id: this._id, name: this.name, type: this.type, system: structuredClone(this.system) };
    },
  };
  const mock = setupMockFoundry({ 'Actor.realActor0000001': originalActor });
  try {
    const res = await handleSandboxTest({ uuid: 'Actor.realActor0000001' });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.leftover, 0);
    assert.equal(res.testedTarget.actorUuid, 'Actor.realActor0000001');
    assert.equal(res.testedTarget.actorName, '正式角色');
    assert.ok(res.derived.name.startsWith('ZZZ_BridgeTest_'));
    assert.equal(originalActor.name, '正式角色');
  } finally {
    mock.restore();
  }
});

test('sandbox.test fails clearly on missing uuid and empty params', async () => {
  const mock = setupMockFoundry({});
  try {
    const missing = await handleSandboxTest({ uuid: 'Item.nonexistent00001' });
    assert.equal(missing.ok, false);
    assert.ok(missing.error.includes('找不到测试目标 UUID'));

    const empty = await handleSandboxTest({ runActivity: true });
    assert.equal(empty.ok, false);
    assert.ok(empty.error.includes('itemData'));
  } finally {
    mock.restore();
  }
});
