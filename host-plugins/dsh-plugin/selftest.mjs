/**
 * @local/dsh-fvtt-bridge 纯 ESM 离线自检。
 * 验证：零 require()、16 工具注册、JSON Schema 合规、构建/校验/参考检索端到端可用、dispose 干净释放。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const entrySrc = readFileSync(join(HERE, 'lib', 'index.js'), 'utf8');
assert.equal(/\brequire\s*\(/.test(entrySrc), false, 'lib/index.js 不得包含 require() 调用');

const mod = await import('./lib/index.js');
assert.equal(mod.name, '@local/dsh-fvtt-bridge');
assert.deepEqual(mod.inject, ['tools']);
assert.equal(typeof mod.apply, 'function');

const registered = new Map();
const disposers = [];
const mockCtx = {
  tools: {
    register(tool) {
      assert.equal(registered.has(tool.name), false, `重复注册工具: ${tool.name}`);
      registered.set(tool.name, tool);
      return () => {
        registered.delete(tool.name);
      };
    },
  },
  effect(fn) {
    const dispose = fn();
    if (typeof dispose === 'function') disposers.push(dispose);
  },
  logger: {
    info() {},
    warn() {},
  },
};

mod.apply(mockCtx, {});
assert.equal(registered.size, 19, `预期注册 19 个 fvtt_* 工具，实际 ${registered.size}`);
assert.equal(registered.has('fvtt_gm_prep'), true, '默认 gm profile 必须包含 fvtt_gm_prep');
assert.equal(registered.has('fvtt_settings_panel'), true, '默认 gm profile 必须包含 fvtt_settings_panel');
assert.equal(registered.has('fvtt_bridge_settings'), true, '默认 gm profile 必须包含 fvtt_bridge_settings');

for (const [name, tool] of registered) {
  assert.match(name, /^fvtt_/);
  assert.equal(tool.parameters?.type, 'object', `${name} schema.type 必须为 object`);
  assert.equal(typeof tool.parameters?.properties, 'object', `${name} schema.properties 必须为对象`);
  assert.equal(typeof tool.output?.render, 'function', `${name} output.render 必须存在`);
}

async function call(name, args) {
  const tool = registered.get(name);
  assert.ok(tool, `缺少工具 ${name}`);
  const text = await tool.execute(args);
  assert.equal(typeof text, 'string');
  return JSON.parse(text);
}

// 1. 参考检索
const refRes = await call('fvtt_lookup_reference', { category: 'icon', query: 'fire', limit: 3 });
assert.ok(refRes && typeof refRes === 'object', 'fvtt_lookup_reference 应返回 JSON 对象');

// 2. 构建怪物
const monRes = await call('fvtt_build_document', {
  kind: 'monster',
  spec: {
    name: '自检灰狼',
    cr: 0.25,
    type: 'beast',
    size: 'med',
    ac: 13,
    hp: 11,
    abilities: { str: 12, dex: 15, con: 12, int: 3, wis: 12, cha: 6 },
  },
});
assert.equal(monRes.ok, true, `怪物构建未通过: ${JSON.stringify(monRes.validation?.errors)}`);

// 3. 构建光环法术（自动验证 4+1 铁律）
const auraRes = await call('fvtt_build_document', {
  kind: 'spell',
  spec: {
    name: '自检冻寒之雾',
    level: 3,
    school: 'evo',
    description: '<p>半径 20 尺光环。</p>',
    aura: { radiusFt: 20, stepFt: 10 },
  },
});
assert.equal(auraRes.ok, true, `光环法术构建未通过: ${JSON.stringify(auraRes.validation?.errors)}`);

// 4. 构建子职
const subRes = await call('fvtt_build_document', {
  kind: 'subclass',
  spec: {
    name: '自检晨曦领域',
    identifier: 'selftest-dawn',
    classIdentifier: 'cleric',
    description: '<p>自检子职。</p>',
  },
});
assert.equal(subRes.ok, true, `子职构建未通过: ${JSON.stringify(subRes.validation?.errors)}`);

// 5. 独立门禁校验
const valRes = await call('fvtt_validate_document', { document: monRes.document });
assert.equal(valRes.ok, true, 'fvtt_validate_document 应判定有效');

// 6. 干净卸载
for (const d of disposers) d();
assert.equal(registered.size, 0, 'dispose 后应清空全部已注册工具');

console.log('DSH_FVTT_BRIDGE_SELFTEST_PASS (19 tools, monster/aura/subclass/validate/dispose OK)');
