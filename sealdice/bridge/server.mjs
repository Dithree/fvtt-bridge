#!/usr/bin/env node
/**
 * fvtt-bridge 海豹骰本地桥（纯 Foundry VTT 工具与战场截图桥，默认 127.0.0.1:8788）
 * 群聊人设、脑口分离、静默守卫与多群隔离已迁移至 dnd-workbench。
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadUnifiedConfig } from '../../bot-sdk/env-config.mjs';
import { FVTT_PLAYER_TOOLS as PLAYER_TOOLS, callFvttPlayerTool as dispatchPlayerTool } from '../../mcp-server/player-tool-specs.mjs';
import { createFvttBotClient } from '../../bot-sdk/client.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PKG = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8'));
const VERSION = PKG.version || '1.5.1';

function sendJson(res, status, obj) {
  const buf = Buffer.from(JSON.stringify(obj, null, 2), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
  res.end(buf);
}
async function readJsonBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}
function formatSealDiceImage({ id, base64, baseUrl, format = 'cq_url' }) {
  if (format === 'cq_base64') return `[CQ:image,file=base64://${base64}]`;
  if (format === 'seal_tag') return `[图:${baseUrl}/screenshot/${id}.png]`;
  return `[CQ:image,file=${baseUrl}/screenshot/${id}.png]`;
}
export function createSealDiceFvttBridge({ envMap = null, clientFactory = null, toolDispatcher = null } = {}) {
  const config = loadUnifiedConfig({ envMap });
  const screenshotCache = new Map();
  let cachedClient = null;
  const getClient = () => cachedClient || (cachedClient = clientFactory ? clientFactory(config) : createFvttBotClient({
    host: config.fvtt.host, port: config.fvtt.port, token: config.fvtt.token,
    world: config.fvtt.world, role: config.fvtt.role, actorId: config.fvtt.actorId,
  }));
  const execTool = (name, args) => (toolDispatcher ? toolDispatcher(name, args, config) : dispatchPlayerTool(name, args, { bot: getClient() }));
  const cacheShot = (b64) => {
    const id = crypto.randomBytes(8).toString('hex');
    screenshotCache.set(id, { buffer: Buffer.from(b64, 'base64') });
    if (screenshotCache.size > 30) screenshotCache.delete(screenshotCache.keys().next().value);
    return id;
  };
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = url.pathname;
      const baseUrl = `http://${req.headers.host || `${config.sealdice.fvttBridgeHost}:${config.sealdice.fvttBridgePort}`}`;
      if (req.method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, {
          ok: true, name: 'fvtt-bridge-sealdice', version: VERSION, toolsCount: PLAYER_TOOLS.length,
          switches: { screenshotEnabled: config.screenshot.enabled, vanillaFallback: config.combat.vanillaFallback, mobRule: config.combat.mobRule, tacticalSubagent: config.combat.tacticalSubagent },
          sealdiceImageFormat: config.screenshot.sealdiceImageFormat,
        });
      }
      if (req.method === 'GET' && pathname === '/tools') return sendJson(res, 200, { ok: true, tools: PLAYER_TOOLS });
      if (req.method === 'POST' && pathname === '/call') {
        const b = await readJsonBody(req);
        if (!b.name) return sendJson(res, 400, { ok: false, error: '缺少 name' });
        return sendJson(res, 200, { ok: true, result: await execTool(String(b.name), b.arguments || b.args || {}) });
      }
      if (req.method === 'POST' && pathname === '/screenshot') {
        if (!config.screenshot.enabled) return sendJson(res, 400, { ok: false, error: '战场截图已关闭' });
        const b = await readJsonBody(req); const mode = b.mode || config.screenshot.defaultMode;
        const shot = await execTool('fvtt_bot_screenshot', { mode, padding: b.padding, maxSize: b.maxSize, actorId: b.actorId });
        const payload = shot?.result && typeof shot.result === 'object' ? shot.result : shot;
        const b64 = payload?.base64 || payload?.imageBase64 || '';
        if (!b64) return sendJson(res, 502, { ok: false, error: payload?.error || shot?.error || '无截图数据' });
        const id = cacheShot(b64);
        return sendJson(res, 200, { ok: true, id, mode: payload.mode || mode, width: payload.width, height: payload.height, imageUrl: `${baseUrl}/screenshot/${id}.png`, cqCode: formatSealDiceImage({ id, base64: b64, baseUrl, format: b.format || config.screenshot.sealdiceImageFormat }) });
      }
      const m = pathname.match(/^\/screenshot\/([a-f0-9]+)(?:\.png)?$/);
      if (req.method === 'GET' && m) {
        const it = screenshotCache.get(m[1]);
        if (!it) return sendJson(res, 404, { ok: false, error: '截图不存在' });
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': it.buffer.length });
        return res.end(it.buffer);
      }
      return sendJson(res, 404, { ok: false, error: `未知路径 ${pathname}` });
    } catch (e) { return sendJson(res, 500, { ok: false, error: e?.message || String(e) }); }
  });
  return { server, config, screenshotCache };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { server, config } = createSealDiceFvttBridge();
  server.listen(config.sealdice.fvttBridgePort, config.sealdice.fvttBridgeHost, () => process.stdout.write(`[fvtt-bridge 海豹桥 v${VERSION}] http://${config.sealdice.fvttBridgeHost}:${config.sealdice.fvttBridgePort}\n`));
}
