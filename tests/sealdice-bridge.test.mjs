import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadUnifiedConfig } from '../bot-sdk/env-config.mjs';
import { createSealDiceFvttBridge } from '../sealdice/bridge/server.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

test('fvtt-bridge env-config: combat & screenshot defaults', () => {
  const cfg = loadUnifiedConfig({ envMap: {} });
  assert.equal(cfg.screenshot.enabled, true);
  assert.equal(cfg.combat.vanillaFallback, true);
  assert.equal(cfg.combat.tacticalSubagent, true);
  assert.equal(cfg.combat.mobRule, false);
});

test('sealdice bridge: screenshot CQ code + PNG fetch + aiplugin4 20-tool registration', async () => {
  const fakePngB64 = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
  const { server } = createSealDiceFvttBridge({
    envMap: { FVTT_SCREENSHOT_ENABLED: 'true', SEALDICE_IMAGE_FORMAT: 'cq_url' },
    toolDispatcher: async (name) => (name === 'fvtt_bot_screenshot' ? { ok: true, mode: 'combat', width: 800, height: 600, base64: fakePngB64 } : { ok: true, name }),
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const h = await (await fetch(`${base}/health`)).json();
    assert.equal(h.ok, true);
    assert.equal(h.toolsCount, 20);
    const shot = await (await fetch(`${base}/screenshot`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'combat' }) })).json();
    assert.equal(shot.ok, true);
    assert.match(shot.cqCode, /\[CQ:image,file=http:\/\/127\.0\.0\.1:\d+\/screenshot\/[a-f0-9]+\.png\]/);
    const imgResp = await fetch(shot.imageUrl);
    assert.equal(imgResp.status, 200);

    const registeredTools = [];
    const jsSrc = readFileSync(resolve(__dirname, '../sealdice/fvtt-bridge.js'), 'utf8');
    const sandbox = {
      fetch: (u, o) => fetch(u.replace('http://127.0.0.1:8788', base), o),
      seal: { ext: { find: () => null, new: () => ({ cmdMap: {} }), register: () => {}, registerStringConfig: () => {}, getStringConfig: () => base, newCmdItemInfo: () => ({}), newCmdExecuteResult: (ok) => ({ ok }) }, replyToSender: () => {} },
      aiplugin4: { registerTool: (t) => registeredTools.push(t), registerPrompt: () => {} },
      setTimeout, clearTimeout, console,
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(jsSrc, sandbox);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(registeredTools.length, 20);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
