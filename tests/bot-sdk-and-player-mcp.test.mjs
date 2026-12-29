import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createFvttBotClient, formatBotError } from '../bot-sdk/client.mjs';
import { startHub } from '../bridge-hub/hub.mjs';
import { parsePromptFromChatMessage } from '../module/scripts/handlers/player-prompts.mjs';
import { computeTactics } from '../module/scripts/handlers/spatial.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLAYER_MCP_SCRIPT = join(HERE, '..', 'mcp-server', 'player-server.mjs');

class StdioMcpClient {
  constructor(script, env) {
    this.proc = spawn(process.execPath, [script], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.nextId = 1;
    this.pending = new Map();
    this.buf = '';
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => {
      this.buf += chunk;
      while (true) {
        const nl = this.buf.indexOf('\n');
        if (nl === -1) break;
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message));
          else p.resolve(msg.result);
        }
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  async callTool(name, args = {}) {
    const res = await this.send('tools/call', { name, arguments: args });
    return JSON.parse(res.content[0].text);
  }

  async close() {
    this.proc.stdin.end();
    await new Promise((resolve) => {
      this.proc.once('exit', () => resolve());
      setTimeout(() => { try { this.proc.kill(); } catch { /* ignore */ } resolve(); }, 2000);
    });
  }
}

test('spatial: non-GM strictly hides hidden tokens (anti-spoiler)', () => {
  const tokens = [
    { id: 't1', name: 'PC', x: 0, y: 0, width: 1, height: 1, hidden: false },
    { id: 't2', name: '明怪', x: 200, y: 0, width: 1, height: 1, hidden: false },
    { id: 't3', name: '潜行刺客', x: 100, y: 0, width: 1, height: 1, hidden: true },
  ];
  const gmView = computeTactics({ tokens, viewerTokenId: 't1', isGM: true, includePaths: false });
  assert.equal(gmView.targets.length, 2);

  const playerView = computeTactics({ tokens, viewerTokenId: 't1', isGM: false, includePaths: false });
  assert.equal(playerView.targets.length, 1);
  assert.equal(playerView.targets[0].name, '明怪');
});

test('prompts: parsePromptFromChatMessage supports monks-tokenbar & epic-rolls-5e', () => {
  const mtb = parsePromptFromChatMessage({
    id: 'msg1',
    flags: { 'monks-tokenbar': { roll: 'save:dex', dc: 14, tokens: [{ id: 'tk1', actorId: 'ac1' }] } },
  });
  assert.equal(mtb.source, 'monks-tokenbar');
  assert.equal(mtb.kind, 'save');
  assert.equal(mtb.key, 'dex');
  assert.equal(mtb.dc, 14);

  const epic = parsePromptFromChatMessage({
    id: 'msg2',
    flags: { 'epic-rolls-5e': { type: 'skill', key: 'prc', dc: 15, actors: ['ac1'] } },
  });
  assert.equal(epic.source, 'epic-rolls-5e');
  assert.equal(epic.kind, 'skill');
  assert.equal(epic.key, 'prc');
  assert.equal(epic.dc, 15);
});

test('bot-sdk & player-server MCP: 12 isolated player tools + SSE events + friendly errors', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fvtt-bridge-bot-test-'));
  const hub = await startHub({ port: 0, dataDir: dir });

  const ws = new WebSocket(hub.wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({
        type: 'hello',
        token: hub.token,
        protocolVersion: 1,
        session: {
          role: 'player',
          isGM: false,
          worldId: 'newwo',
          userName: '[pc]测试',
          capabilities: ['spatial.tactics', 'sheet.summary', 'player.events'],
        },
      }));
    }, { once: true });
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.type === 'welcome') return resolve();
      if (msg.type !== 'rpc_request') return;
      const reply = (ok, payload) => {
        ws.send(JSON.stringify(ok
          ? { type: 'rpc_response', id: msg.id, ok: true, result: payload }
          : { type: 'rpc_response', id: msg.id, ok: false, error: payload }));
      };
      if (msg.action === 'player.get_context') return reply(true, { actor: { name: '测试PC' }, actions: [] });
      if (msg.action === 'player.roll') return reply(true, { ok: true, kind: msg.params.kind, total: 17 });
      if (msg.action === 'player.use_action') return reply(true, { ok: true, itemName: msg.params.itemName, chatDelta: 1 });
      if (msg.action === 'pc.import_from_spec') return reply(true, { ok: true, name: msg.params.name, markdownSummary: `### ${msg.params.name}` });
      if (msg.action === 'player.say') return reply(false, { code: 'NOT_OWNER', message: 'no owner' });
      return reply(true, { action: msg.action });
    });
    ws.addEventListener('error', reject, { once: true });
  });

  const bot = createFvttBotClient({ host: hub.host, port: hub.port, token: hub.token, role: 'player', autoStartHub: false });
  const mcp = new StdioMcpClient(PLAYER_MCP_SCRIPT, {
    FVTT_BRIDGE_HOST: hub.host,
    FVTT_BRIDGE_PORT: String(hub.port),
    FVTT_BRIDGE_TOKEN: hub.token,
  });

  try {
    // 1. 校验 formatBotError 人话
    assert.ok(formatBotError({ code: 'NOT_OWNER' }).includes('OWNER'));

    // 2. 校验 SSE 实时收到 combat.my_turn
    const gotTurn = new Promise((resolve) => {
      bot.on('combat.my_turn', (ev) => resolve(ev));
    });
    bot.subscribeEvents();
    await new Promise((r) => setTimeout(r, 120));
    ws.send(JSON.stringify({ type: 'event', event: 'combat.my_turn', payload: { round: 1, name: '测试PC' } }));
    const ev = await gotTurn;
    assert.equal(ev.payload.name, '测试PC');

    // 3. 校验 Player SDK 友好错误
    const denied = await bot.say({ content: 'hi' });
    assert.equal(denied.ok, false);
    assert.ok(denied.friendlyMessage.includes('OWNER'));

    // 4. 校验 Player-Scoped MCP 严格只暴露 20 个安全工具，物理隔离 GM 删改
    const init = await mcp.send('initialize', { protocolVersion: '2024-11-05' });
    assert.equal(init.serverInfo.name, 'fvtt-bridge-player');
    const list = await mcp.send('tools/list');
    assert.equal(list.tools.length, 20);
    const toolNames = list.tools.map((t) => t.name);
    assert.ok(!toolNames.includes('fvtt_delete_document'));
    assert.ok(!toolNames.includes('fvtt_manage_compendium'));
    assert.ok(!toolNames.includes('fvtt_raw_bridge_rpc'));

    const ctx = await mcp.callTool('fvtt_bot_get_context');
    assert.equal(ctx.ok, true);
    assert.equal(ctx.result.actor.name, '测试PC');

    const roll = await mcp.callTool('fvtt_bot_roll', { kind: 'skill', key: 'prc' });
    assert.equal(roll.ok, true);
    assert.equal(roll.result.total, 17);

    const imp = await mcp.callTool('fvtt_bot_sheet', { op: 'import', name: '新导入PC', spec: { spellNames: ['疗伤术'] } });
    assert.equal(imp.ok, true);
    assert.ok(imp.result.markdownSummary.includes('新导入PC'));
  } finally {
    bot.close();
    await mcp.close();
    ws.close();
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
