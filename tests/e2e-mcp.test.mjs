import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startHub } from '../bridge-hub/hub.mjs';
import { computeTactics } from '../module/scripts/handlers/spatial.mjs';
import { buildActorSummaryObject, formatActorSummaryMarkdown } from '../module/scripts/handlers/sheet-summary.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MCP_SCRIPT = join(HERE, '..', 'mcp-server', 'server.mjs');

class StdioMcpClient {
  constructor(env) {
    this.proc = spawn(process.execPath, [MCP_SCRIPT], {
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
      setTimeout(() => {
        try {
          this.proc.kill();
        } catch {
          // 忽略
        }
        resolve();
      }, 2000);
    });
  }
}

test('e2e: full stdio MCP -> Hub -> mock Foundry GM workflow', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fvtt-bridge-e2e-'));
  const hub = await startHub({ port: 0, dataDir: dir });

  // 内存级模拟 Foundry 世界
  const docs = new Map();
  const realPc = {
    _id: 'RealPc1234567890',
    id: 'RealPc1234567890',
    uuid: 'Actor.RealPc1234567890',
    name: 'TestHero',
    type: 'character',
    system: {
      details: { level: 5 },
      attributes: { prof: 3, ac: { value: 14 }, hp: { value: 38, max: 38, temp: 0 } },
      abilities: {
        str: { value: 8, mod: -1, save: { value: -1 } },
        dex: { value: 14, mod: 2, save: { value: 2 } },
        con: { value: 14, mod: 2, save: { value: 2 } },
        int: { value: 10, mod: 0, save: { value: 0 } },
        wis: { value: 17, mod: 3, save: { value: 6 } },
        cha: { value: 12, mod: 1, save: { value: 1 } },
      },
    },
    items: [],
    effects: [],
  };
  docs.set(realPc.id, realPc);

  const ws = new WebSocket(hub.wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({
        type: 'hello',
        token: hub.token,
        protocolVersion: 1,
        session: {
          role: 'gm',
          isGM: true,
          worldId: 'newwo',
          foundryVersion: '13.351',
          systemId: 'dnd5e',
          systemVersion: '5.3.3',
          capabilities: ['gm.write', 'gm.compendium', 'gm.sandbox', 'spatial.tactics', 'sheet.summary'],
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

      const { action, params } = msg;
      if (action === 'world.status') {
        return reply(true, { world: { id: 'newwo', systemVersion: '5.3.3' }, canvasActive: true });
      }
      if (action === 'document.upsert') {
        const id = params.id || params.data._id;
        const existed = docs.has(id);
        const before = existed ? structuredClone(docs.get(id)) : null;
        const saved = { ...structuredClone(params.data), id, _id: id, uuid: `${params.docType}.${id}` };
        docs.set(id, saved);
        return reply(true, {
          created: !existed,
          docType: params.docType,
          id,
          uuid: saved.uuid,
          name: saved.name,
          beforeSnapshot: before,
          summary: { id, name: saved.name },
        });
      }
      if (action === 'document.delete') {
        const d = docs.get(params.id);
        if (!d) return reply(false, { code: 'NOT_FOUND', message: 'not found' });
        if (d.type === 'character' && !d.name.startsWith('ZZZ_') && !params.confirmRealEntity) {
          return reply(false, { code: 'REAL_PC_PROTECTED', message: '拒绝删除真实 PC' });
        }
        docs.delete(d.id);
        return reply(true, { deleted: true, id: d.id, name: d.name, docType: 'Actor', beforeSnapshot: d });
      }
      if (action === 'document.restore_snapshot') {
        const snap = params.snapshot;
        if (snap.beforeSnapshot === null) {
          docs.delete(snap.afterId || snap.id);
          return reply(true, { restored: true, action: 'deleted-created' });
        }
        docs.set(snap.beforeSnapshot.id, snap.beforeSnapshot);
        return reply(true, { restored: true, action: 'recreated' });
      }
      if (action === 'scene.tactics') {
        return reply(true, computeTactics({
          gridSize: 100,
          gridDistance: 5,
          walls: [{ c: [150, 0, 150, 300], sight: 20, move: 20, door: 0, ds: 0, dir: 0 }],
          tokens: [
            { id: 'v1', name: 'TestHero', x: 0, y: 100, width: 1, height: 1, elevation: 0, disposition: 1 },
            { id: 'e1', name: '敌人', x: 200, y: 100, width: 1, height: 1, elevation: 0, disposition: -1 },
          ],
          viewerTokenId: params.viewerTokenId || 'v1',
        }));
      }
      if (action === 'sandbox.test') {
        return reply(true, { ok: true, derived: { name: `ZZZ_BridgeTest_${params.itemData?.name || 'ok'}` }, effects: [], leftover: 0 });
      }
      if (action === 'document.export_summary') {
        const actor = docs.get(params.actorId) || realPc;
        const sum = buildActorSummaryObject(actor);
        return reply(true, { ok: true, format: 'markdown', summary: sum, text: formatActorSummaryMarkdown(sum) });
      }
      return reply(false, { code: 'UNKNOWN_ACTION', message: action });
    });
    ws.addEventListener('error', reject, { once: true });
  });

  const mcp = new StdioMcpClient({
    FVTT_BRIDGE_HOST: hub.host,
    FVTT_BRIDGE_PORT: String(hub.port),
    FVTT_BRIDGE_TOKEN: hub.token,
  });

  try {
    const init = await mcp.send('initialize', { protocolVersion: '2024-11-05' });
    assert.equal(init.serverInfo.name, 'fvtt-bridge');

    const listed = await mcp.send('tools/list');
    assert.equal(listed.tools.length, 19, '必须暴露全部 19 个 MCP 工具');

    const resList = await mcp.send('resources/list');
    assert.ok(Array.isArray(resList.resources));
    assert.ok(resList.resources.some((r) => r.uri === 'ui://fvtt-bridge/settings.html'));
    const resRead = await mcp.send('resources/read', { uri: 'ui://fvtt-bridge/settings.html' });
    assert.equal(resRead.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(resRead.contents[0].text.includes('FVTT Bridge 设置'));

    // 1. 状态
    const status = await mcp.callTool('fvtt_status');
    assert.equal(status.ok, true);
    assert.equal(status.worldStatus.world.id, 'newwo');

    // 2. 参考检索
    const ref = await mcp.callTool('fvtt_lookup_reference', { query: 'fireball', limit: 3 });
    assert.equal(ref.ok, true);

    // 3. 构建怪物 + 光环法术 + 子职
    const monster = await mcp.callTool('fvtt_build_document', {
      kind: 'monster',
      spec: { name: '风暴亡魂', cr: 5, ac: 15, hp: 90 },
    });
    assert.equal(monster.ok, true);

    const aura = await mcp.callTool('fvtt_build_document', {
      kind: 'spell',
      spec: { name: '冻寒之雾', level: 3, aura: true, auraRadiusFt: 20 },
    });
    assert.equal(aura.ok, true);

    // 4. 校验拦截非法写入
    const badWrite = await mcp.callTool('fvtt_upsert_document', {
      docType: 'Item',
      data: { _id: 'bad', name: '坏条目', type: 'feat' },
    });
    assert.equal(badWrite.ok, false);
    assert.equal(badWrite.error.code, 'VALIDATION_FAILED');

    // 5. 合法写入怪物 + Undo 撤销
    const up = await mcp.callTool('fvtt_upsert_document', {
      docType: 'Actor',
      data: monster.document,
    });
    assert.equal(up.ok, true);
    assert.ok(docs.has(monster.document._id));
    assert.ok(up.snapshotId);

    const undone = await mcp.callTool('fvtt_undo', { op: 'restore', snapshotId: up.snapshotId });
    assert.equal(undone.ok, true);
    assert.equal(docs.has(monster.document._id), false, 'Undo 应删除刚才新建的怪物');

    // 6. 战术空间分析
    const tac = await mcp.callTool('fvtt_get_scene_tactics', { viewerTokenId: 'v1' });
    assert.equal(tac.ok, true);
    assert.equal(tac.result.targets[0].sightBlocked, true);

    // 7. ZZZ_ 隔离沙箱测试
    const sb = await mcp.callTool('fvtt_gm_sandbox_test', { itemData: aura.document });
    assert.equal(sb.ok, true);
    assert.equal(sb.result.leftover, 0);

    // 8. 导出角色卡总结
    const sum = await mcp.callTool('fvtt_export_sheet_summary', { actorId: realPc.id });
    assert.equal(sum.ok, true);
    assert.ok(sum.result.text.includes('TestHero'));

    // 9. 真实 PC 删除保护拦截
    const delReal = await mcp.callTool('fvtt_delete_document', { docType: 'Actor', id: realPc.id });
    assert.equal(delReal.ok, false);
    assert.equal(delReal.error.code, 'REAL_PC_PROTECTED');
    assert.ok(docs.has(realPc.id));
  } finally {
    await mcp.close();
    ws.close();
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
