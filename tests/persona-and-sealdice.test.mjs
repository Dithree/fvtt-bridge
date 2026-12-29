import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { parseDotEnv, loadUnifiedConfig } from '../bot-sdk/env-config.mjs';
import { buildPortableSystemPrompt, splitBrainAndMouth, createScopedStore } from '../bot-sdk/persona-runtime.mjs';
import { evaluateSilentGate, createSilentWakeScheduler } from '../bot-sdk/silent-gate.mjs';
import { createSealDiceFvttServer, formatSealDiceImageCode } from '../sealdice/bridge/server.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');

test('env-config：默认开关（人设/脑口分离/静默守卫/截图开，多群隔离关）与网关继承', () => {
  const parsed = parseDotEnv(`
    LLM_API_BASE=https://shared.example/v1
    LLM_API_KEY=sk-shared
    LLM_MODEL=deepseek-chat
    TACTICAL_LLM_MODEL=deepseek-flash
  `);
  const cfg = loadUnifiedConfig({ envMap: parsed });

  assert.equal(cfg.persona.enabled, true);
  assert.equal(cfg.brainMouthSplit.enabled, true);
  assert.equal(cfg.silentGate.enabled, true);
  assert.equal(cfg.screenshot.enabled, true);
  assert.equal(cfg.multiGroupIsolation.enabled, false);
  assert.equal(cfg.combat.mobRule, false);
  assert.equal(cfg.combat.tacticalSubagent, true);
  assert.equal(cfg.combat.vanillaFallback, true);

  assert.equal(cfg.llm.fvtt.apiKey, 'sk-shared');
  assert.equal(cfg.llm.dnd.apiKey, 'sk-shared');
  assert.equal(cfg.llm.tactical.model, 'deepseek-flash');
  assert.equal(cfg.silentGate.llm.model, 'deepseek-flash');
});

test('persona-runtime：3 层拼装、脑口分离剥离 <thought>、多群隔离默认关/开启隔离', () => {
  const sys = buildPortableSystemPrompt({
    personaEnabled: true,
    brainMouthSplitEnabled: true,
    personaName: '阿花',
    tacticsCards: ['地精弓手优先躲掩体后放冷箭'],
  });
  assert.ok(sys.includes('阿花'));
  assert.ok(sys.includes('<thought>'));
  assert.ok(sys.includes('地精弓手优先躲掩体后放冷箭'));

  const split = splitBrainAndMouth('<thought>先集火残血法师，保留二环位</thought>\n我举起短弓瞄准角落里的施法者，松开弓弦！', { enabled: true });
  assert.equal(split.thought, '先集火残血法师，保留二环位');
  assert.equal(split.mouth, '我举起短弓瞄准角落里的施法者，松开弓弦！');

  const sharedStore = createScopedStore({ multiGroupIsolation: false });
  sharedStore.pushMessage({ groupId: '1001' }, 'user', 'A群消息');
  assert.equal(sharedStore.getScope({ groupId: '2002' }).history.length, 1);

  const isolatedStore = createScopedStore({ multiGroupIsolation: true });
  isolatedStore.pushMessage({ groupId: '1001' }, 'user', 'A群消息');
  assert.equal(isolatedStore.getScope({ groupId: '2002' }).history.length, 0);
  assert.equal(isolatedStore.getScope({ groupId: '1001' }).history.length, 1);
});

test('silent-gate：关键词零开销直通、廉价模型静默拦截与滚动合并调度器', async () => {
  const kwRes = await evaluateSilentGate({
    message: 'DM说现在轮到你行动了',
    addressed: false,
    enabled: true,
  });
  assert.equal(kwRes.pass, true);
  assert.equal(kwRes.stage, 'keyword');

  const silentRes = await evaluateSilentGate({
    message: '哈哈哈哈今晚吃啥',
    addressed: false,
    enabled: true,
    llmConfig: { apiBase: 'https://mock/v1', apiKey: 'sk-1', model: 'flash' },
    fetchImpl: async () => ({
      ok: true,
      async json() {
        return { choices: [{ message: { content: '{"decision":"SILENT","reason":"日常闲聊无关"}' } }] };
      },
    }),
  });
  assert.equal(silentRes.pass, false);
  assert.equal(silentRes.decision, 'SILENT');

  const batches = [];
  const sched = createSilentWakeScheduler({
    delayMs: 30,
    maxWaitMs: 100,
    onFire: (b) => batches.push(b),
  });
  sched.push('msg1');
  sched.push('msg2');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0], ['msg1', 'msg2']);
});

test('sealdice bridge：静默守卫、战场截图 CQ 码 + 图片拉取、/aipl/chat 工具循环与 aiplugin4 20 工具注册', async () => {
  const cfg = loadUnifiedConfig({
    envMap: {
      LLM_API_BASE: 'https://mock-llm.local/v1',
      LLM_API_KEY: 'sk-mock',
      LLM_MODEL: 'mock-model',
      PERSONA_ENABLED: 'true',
      BRAIN_MOUTH_SPLIT_ENABLED: 'true',
      SILENT_GATE_ENABLED: 'true',
      FVTT_SCREENSHOT_ENABLED: 'true',
      MULTI_GROUP_ISOLATION_ENABLED: 'false',
    },
  });

  const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  assert.equal(
    formatSealDiceImageCode({ imageUrl: 'http://127.0.0.1:8788/screenshot/a.jpg', format: 'cq_url' }),
    '[CQ:image,file=http://127.0.0.1:8788/screenshot/a.jpg]',
  );
  assert.equal(
    formatSealDiceImageCode({ base64: 'AAA', format: 'cq_base64' }),
    '[CQ:image,file=base64://AAA]',
  );

  let llmCallCount = 0;
  const mockFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    // 静默守卫调用识别
    if (body.messages?.[0]?.content?.includes('静默守卫')) {
      return {
        ok: true,
        async json() {
          return { choices: [{ message: { content: '{"decision":"SILENT","reason":"无关闲聊"}' } }] };
        },
      };
    }
    llmCallCount += 1;
    if (llmCallCount === 1) {
      return {
        ok: true,
        async json() {
          return {
            choices: [{
              message: {
                content: '',
                tool_calls: [{
                  id: 'tc_1',
                  type: 'function',
                  function: { name: 'fvtt_bot_status', arguments: '{}' },
                }],
              },
            }],
          };
        },
      };
    }
    return {
      ok: true,
      async json() {
        return {
          choices: [{
            message: {
              content: '<thought>状态正常，直接汇报给队友</thought>我看了眼桌上的棋盘，全员都在位置上，随时可以开打！',
            },
          }],
        };
      },
    };
  };

  const { server } = createSealDiceFvttServer({
    config: cfg,
    toolCaller: async (name) => {
      if (name === 'fvtt_bot_screenshot') {
        return { ok: true, result: { base64: fakeJpeg.toString('base64'), width: 1440, height: 900, mode: 'combat' } };
      }
      return { ok: true, tool: name, sessions: ['mock_player'] };
    },
    fetchImpl: mockFetch,
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const health = await (await fetch(`${base}/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.toolsCount, 20);
    assert.equal(health.switches.silentGateEnabled, true);
    assert.equal(health.switches.screenshotEnabled, true);

    // 战场截图 + 二进制拉取验证
    const shotRes = await (await fetch(`${base}/screenshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'combat' }),
    })).json();
    assert.equal(shotRes.ok, true);
    assert.ok(shotRes.cqCode.startsWith('[CQ:image,file=http://'));
    const imgResp = await fetch(shotRes.imageUrl);
    assert.equal(imgResp.status, 200);
    assert.equal(imgResp.headers.get('content-type'), 'image/jpeg');

    // 静默守卫拦截无关闲聊（不触发主模型）
    const silenced = await (await fetch(`${base}/aipl/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '今天天气不错啊', checkGate: true, addressed: false }),
    })).json();
    assert.equal(silenced.ok, true);
    assert.equal(silenced.silenced, true);
    assert.equal(llmCallCount, 0);

    // 正常对话走工具循环 + 脑口分离
    const chatRes = await (await fetch(`${base}/aipl/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '看看 FVTT 状态', groupId: 'g1', userId: 'u1', senderName: 'DM' }),
    })).json();
    assert.equal(chatRes.ok, true);
    assert.equal(chatRes.toolCallsUsed.length, 1);
    assert.equal(chatRes.mouth, '我看了眼桌上的棋盘，全员都在位置上，随时可以开打！');

    // 验证海豹骰 fvtt-bridge.js 自动向 aiplugin4 注册 20 个工具
    const registeredTools = [];
    const registeredExts = {};
    const sandbox = {
      fetch,
      Promise,
      console,
      globalThis: {},
      seal: {
        ext: {
          find: (n) => registeredExts[n] || null,
          new: (n, a, v) => ({ name: n, author: a, version: v, cmdMap: {} }),
          register: (e) => { registeredExts[e.name] = e; },
          registerStringConfig: () => {},
          getStringConfig: () => base,
          newCmdItemInfo: () => ({}),
          newCmdExecuteResult: (s) => ({ solved: s }),
        },
        replyToSender: () => {},
      },
    };
    sandbox.globalThis = sandbox;
    sandbox.aiplugin4 = {
      registerTool: (t) => registeredTools.push(t.function.name),
      registerPrompt: () => {},
    };
    const jsCode = readFileSync(resolve(REPO_ROOT, 'sealdice/fvtt-bridge.js'), 'utf8');
    vm.runInNewContext(jsCode, sandbox);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(registeredTools.length, 20);
    assert.ok(registeredTools.includes('fvtt_bot_screenshot'));
    assert.ok(registeredTools.includes('fvtt_bot_batch_act'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});
