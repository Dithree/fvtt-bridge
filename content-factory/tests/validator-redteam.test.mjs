import assert from 'node:assert/strict';
import test from 'node:test';
import { createRefIndex, validateDocument } from '../index.mjs';

const refIndex = createRefIndex();

function hasError(res, code) {
  return res.errors.some((e) => e.code === code);
}

function hasWarning(res, code) {
  return res.warnings.some((w) => w.code === code);
}

test('redteam 1: invalid _id, duplicate _id, and activity key mismatch', () => {
  const res = validateDocument({
    _id: 'bad',
    name: '坏ID物品',
    type: 'feat',
    system: {
      activities: {
        AAAAAAAAAAAAAAAA: { _id: 'BBBBBBBBBBBBBBBB', type: 'utility' },
      },
    },
    effects: [
      { _id: '1234567890123456', name: 'e1' },
      { _id: '1234567890123456', name: 'e2' },
    ],
  });
  assert.equal(res.valid, false);
  assert.ok(hasError(res, 'INVALID_ID'));
  assert.ok(hasError(res, 'ACTIVITY_KEY_MISMATCH'));
  assert.ok(hasError(res, 'DUPLICATE_ID'));
});

test('redteam 2: PC forged derived values rejected', () => {
  const res = validateDocument({
    _id: 'AbCdEf1234567890',
    name: '假派生PC',
    type: 'character',
    system: {
      abilities: { str: { value: 16, mod: 3, save: 6 } },
      skills: { ath: { value: 1, total: 6 } },
      attributes: { prof: 3, spell: { dc: 14 } },
    },
  });
  assert.equal(res.valid, false);
  assert.equal(res.errors.filter((e) => e.code === 'PC_DERIVED_VALUE_FORBIDDEN').length, 5);
});

test('redteam 3: consumption.targets[].target Compendium UUID rejected', () => {
  const res = validateDocument({
    _id: 'AbCdEf1234567890',
    name: '错误消耗',
    type: 'feat',
    system: {
      activities: {
        ActId12345678901: {
          _id: 'ActId12345678901',
          type: 'utility',
          consumption: {
            targets: [{ type: 'itemUses', value: '1', target: 'Compendium.dnd5e.classfeatures.Item.AbCdEf1234567890' }],
          },
        },
      },
    },
  });
  assert.equal(res.valid, false);
  assert.ok(hasError(res, 'CONSUMPTION_COMPENDIUM_UUID'));
});

test('redteam 4: ItemGrant wrong UUID & world pack metadata.id missing world.', () => {
  const packRes = validateDocument({
    metadata: { id: 'my-bad-pack', name: 'my-bad-pack', packageType: 'world', packageName: 'world' },
    items: [
      {
        _id: 'AbCdEf1234567890',
        name: '错误子职',
        type: 'subclass',
        system: {
          advancement: {
            AdvId12345678901: {
              _id: 'AdvId12345678901',
              type: 'ItemGrant',
              configuration: {
                items: [
                  { uuid: 'not-a-uuid' },
                  { uuid: 'Compendium.wrongmod.my-pack.Item.AbCdEf1234567890' },
                ],
              },
            },
          },
        },
      },
    ],
  });
  assert.equal(packRes.valid, false);
  assert.ok(hasError(packRes, 'WORLD_PACK_METADATA_ID'));
  assert.ok(hasError(packRes, 'INVALID_ITEM_GRANT_UUID'));
  assert.ok(hasError(packRes, 'WORLD_PACK_UUID_PREFIX'));
});

test('redteam 5: aura spell all 4+1 violations caught', () => {
  const res = validateDocument({
    _id: 'AbCdEf1234567890',
    name: '坏光环',
    type: 'spell',
    flags: { 'fvtt-bridge': { isAura: true } },
    system: {
      target: { template: { type: 'circle', size: '20' } },
      activities: {
        ActId12345678901: { _id: 'ActId12345678901', type: 'utility', effects: [] },
      },
    },
    effects: [
      {
        _id: 'EffId12345678901',
        transfer: true,
        flags: { auraeffects: { distanceFormula: '10 + 5 * @item.level' } },
      },
    ],
  });
  assert.equal(res.valid, false);
  assert.ok(hasError(res, 'AURA_BAD_TEMPLATE_TYPE'));
  assert.ok(hasError(res, 'AURA_EFFECT_TRANSFER_TRUE'));
  assert.ok(hasError(res, 'AURA_MISSING_SELF_TARGET'));
  assert.ok(hasError(res, 'AURA_EMPTY_ACTIVITY_EFFECTS'));
  assert.ok(hasError(res, 'AURA_ITEM_VAR_FORBIDDEN'));
});

test('redteam 6: Roll formula containing ?? rejected', () => {
  const res = validateDocument({
    _id: 'AbCdEf1234567890',
    name: '空值合并公式',
    type: 'spell',
    system: {
      activities: {
        ActId12345678901: {
          _id: 'ActId12345678901',
          type: 'heal',
          healing: { custom: { formula: '2d8 + (@item.flags.dnd5e.scaling ?? 0)' } },
        },
      },
    },
  });
  assert.equal(res.valid, false);
  assert.ok(hasError(res, 'ROLL_NULLISH_OP'));
});

test('redteam 7: unbalanced HTML tags rejected', () => {
  const res = validateDocument({
    _id: 'AbCdEf1234567890',
    name: '坏HTML',
    type: 'feat',
    system: {
      description: { value: '<p><strong>没有闭合</p>' },
    },
  });
  assert.equal(res.valid, false);
  assert.ok(hasError(res, 'HTML_UNBALANCED'));
});

test('redteam 8: invalid icon path warning by default, error in strict mode', () => {
  const doc = {
    _id: 'AbCdEf1234567890',
    name: '坏图标',
    type: 'feat',
    img: 'icons/not-real/nonexistent-999999.webp',
  };
  const warnRes = validateDocument(doc, { refIndex, strictIcons: false });
  assert.equal(warnRes.valid, true);
  assert.ok(hasWarning(warnRes, 'ICON_NOT_IN_POOL'));

  const errRes = validateDocument(doc, { refIndex, strictIcons: true });
  assert.equal(errRes.valid, false);
  assert.ok(hasError(errRes, 'ICON_NOT_IN_POOL'));
});

test('redteam 9: midi-qol external macro warning & [all] missing guard error', () => {
  const res = validateDocument({
    _id: 'AbCdEf1234567890',
    name: '危险宏',
    type: 'feat',
    flags: {
      'midi-qol': {
        onUseMacroName: '[all]SomeWorldMacro',
      },
    },
    system: {
      activities: {
        ActId12345678901: {
          _id: 'ActId12345678901',
          type: 'utility',
          macroData: { name: 'danger', command: 'console.log("oops");' },
        },
      },
    },
  });
  assert.equal(res.valid, false);
  assert.ok(hasWarning(res, 'MIDI_EXTERNAL_WORLD_MACRO'));
  assert.ok(hasError(res, 'MIDI_ALL_PASS_NO_GUARD'));
});

test('redteam 10: broken 2-segment @scale.<class>.die rejected in AE changes and activity formulas', () => {
  const bad = validateDocument({
    _id: 'AbCdEf1234567890',
    name: '坏成长骰特性',
    type: 'feat',
    system: {
      activities: {
        ActId12345678901: {
          _id: 'ActId12345678901',
          type: 'damage',
          damage: {
            parts: [{ custom: { enabled: true, formula: '@scale.rogue.die' } }],
          },
        },
      },
    },
    effects: [
      {
        _id: 'EffId12345678901',
        name: '错误加值',
        changes: [
          { key: 'system.bonuses.rwak.attack', mode: 2, value: '+@scale.monk.die' },
        ],
      },
    ],
  });
  assert.equal(bad.valid, false);
  const scaleErrs = bad.errors.filter((e) => e.code === 'INVALID_SCALE_VAR');
  assert.equal(scaleErrs.length, 2);
  assert.ok(scaleErrs.some((e) => e.message.includes('1@scale.monk.martial-arts')));
  assert.ok(scaleErrs.some((e) => e.message.includes('@scale.rogue.sneak-attack')));

  const good = validateDocument({
    _id: 'AbCdEf1234567890',
    name: '合规成长骰特性',
    type: 'feat',
    effects: [
      {
        _id: 'EffId12345678901',
        name: '正确加值',
        changes: [
          { key: 'system.bonuses.rwak.attack', mode: 2, value: '+1@scale.monk.martial-arts' },
        ],
      },
    ],
  });
  assert.equal(good.valid, true, JSON.stringify(good.errors));
});
