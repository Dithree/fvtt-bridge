/**
 * 独立安全隔离的 Player-Scoped stdio MCP Server（仅暴露 20 个安全玩家动词）。
 * 物理隔离 GM 删改/世界修改/合集包写管理权限，可直接挂给任意外部 Bot。
 * 兼容 NDJSON 与 Content-Length 帧格式。
 */
import { callFvttPlayerTool, FVTT_PLAYER_TOOLS } from './player-tool-specs.mjs';

const SERVER_INFO = {
  name: 'fvtt-bridge-player',
  version: '1.8.0',
};
const PROTOCOL_VERSION = '2024-11-05';

let useContentLength = false;
let recvBuffer = Buffer.alloc(0);
let pendingCount = 0;
let stdinEnded = false;

function maybeExit() {
  if (stdinEnded && pendingCount === 0) process.exit(0);
}

function writeMessage(msg) {
  const json = JSON.stringify(msg);
  if (useContentLength) {
    process.stdout.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

function sendResult(id, result) {
  writeMessage({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  writeMessage({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
  if (id === undefined || id === null) return;

  if (method === 'initialize') {
    return sendResult(id, {
      protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    });
  }
  if (method === 'ping') return sendResult(id, {});
  if (method === 'tools/list') return sendResult(id, { tools: FVTT_PLAYER_TOOLS });

  if (method === 'tools/call') {
    try {
      const payload = await callFvttPlayerTool(params?.name, params?.arguments || {});
      sendResult(id, {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        isError: payload?.ok === false,
      });
    } catch (err) {
      sendResult(id, {
        content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: err?.code || 'TOOL_ERROR', message: err?.message || String(err) } }, null, 2) }],
        isError: true,
      });
    }
    return;
  }

  sendError(id, -32601, `Method not found: ${method}`);
}

function dispatchMessage(msg) {
  pendingCount += 1;
  Promise.resolve(handleMessage(msg))
    .catch((err) => process.stderr.write(`[fvtt-bridge-player-mcp] ${err?.stack || err}\n`))
    .finally(() => {
      pendingCount -= 1;
      maybeExit();
    });
}

function processBuffer() {
  while (recvBuffer.length > 0) {
    const preview = recvBuffer.subarray(0, Math.min(32, recvBuffer.length)).toString('ascii');
    if (preview.startsWith('Content-Length:')) {
      useContentLength = true;
      const headerEnd = recvBuffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) return;
      const m = recvBuffer.subarray(0, headerEnd).toString('ascii').match(/Content-Length:\s*(\d+)/i);
      if (!m) {
        recvBuffer = recvBuffer.subarray(headerEnd + 4);
        continue;
      }
      const len = Number(m[1]);
      const frameEnd = headerEnd + 4 + len;
      if (recvBuffer.length < frameEnd) return;
      const body = recvBuffer.subarray(headerEnd + 4, frameEnd).toString('utf8');
      recvBuffer = recvBuffer.subarray(frameEnd);
      try { dispatchMessage(JSON.parse(body)); } catch { /* ignore */ }
      continue;
    }

    const nl = recvBuffer.indexOf('\n');
    if (nl === -1) return;
    const line = recvBuffer.subarray(0, nl).toString('utf8').trim();
    recvBuffer = recvBuffer.subarray(nl + 1);
    if (!line) continue;
    try { dispatchMessage(JSON.parse(line)); } catch { /* ignore */ }
  }
}

process.stdin.on('data', (chunk) => {
  recvBuffer = Buffer.concat([recvBuffer, chunk]);
  processBuffer();
});
process.stdin.on('end', () => {
  stdinEnded = true;
  maybeExit();
});
