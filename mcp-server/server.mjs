/**
 * fvtt-bridge 本地 stdio MCP Server（纯 Node 24，零外部依赖）。
 * 同时兼容 Antigravity 的换行分隔 NDJSON 与 LSP 风格 Content-Length 帧格式。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FVTT_BRIDGE_TOOLS, callFvttBridgeTool } from './tool-specs.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SETTINGS_APP_URI = 'ui://fvtt-bridge/settings.html';
const SETTINGS_HTML_PATH = join(HERE, 'ui', 'settings.html');

const SERVER_INFO = {
  name: 'fvtt-bridge',
  version: '1.7.3',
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
    const len = Buffer.byteLength(json, 'utf8');
    process.stdout.write(`Content-Length: ${len}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

function sendResult(id, result) {
  writeMessage({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  writeMessage({ jsonrpc: '2.0', id, error });
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;

  // 通知无 id，直接忽略
  if (id === undefined || id === null) return;

  if (method === 'initialize') {
    sendResult(id, {
      protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
      capabilities: {
        tools: {},
        resources: {},
      },
      serverInfo: SERVER_INFO,
    });
    return;
  }

  if (method === 'resources/list') {
    sendResult(id, {
      resources: [
        {
          uri: SETTINGS_APP_URI,
          name: 'FVTT Bridge 设置',
          description: '方案 B SSH 回环隧道控制与 FVTT Bridge 跨平台配置面板',
          mimeType: 'text/html;profile=mcp-app',
          _meta: { ui: { prefersBorder: false } },
        },
      ],
    });
    return;
  }

  if (method === 'resources/read') {
    if (params?.uri === SETTINGS_APP_URI) {
      const html = readFileSync(SETTINGS_HTML_PATH, 'utf8');
      sendResult(id, {
        contents: [
          {
            uri: SETTINGS_APP_URI,
            mimeType: 'text/html;profile=mcp-app',
            text: html,
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      });
      return;
    }
    sendError(id, -32002, `Resource not found: ${params?.uri || ''}`);
    return;
  }

  if (method === 'ping') {
    sendResult(id, {});
    return;
  }

  if (method === 'tools/list') {
    sendResult(id, { tools: FVTT_BRIDGE_TOOLS });
    return;
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const toolArgs = params?.arguments || {};
    try {
      const payload = await callFvttBridgeTool(toolName, toolArgs);
      if (payload && Array.isArray(payload.content)) {
        sendResult(id, {
          content: payload.content,
          ...(payload.structuredContent ? { structuredContent: payload.structuredContent } : {}),
          isError: payload.isError === true,
        });
      } else {
        sendResult(id, {
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
          isError: payload?.ok === false,
        });
      }
    } catch (err) {
      sendResult(id, {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                ok: false,
                error: {
                  code: err?.code || 'TOOL_ERROR',
                  message: err?.message || String(err),
                },
              },
              null,
              2
            ),
          },
        ],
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
    .catch((err) => {
      process.stderr.write(`[fvtt-bridge-mcp] unhandled error: ${err?.stack || err}\n`);
    })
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
      const header = recvBuffer.subarray(0, headerEnd).toString('ascii');
      const m = header.match(/Content-Length:\s*(\d+)/i);
      if (!m) {
        recvBuffer = recvBuffer.subarray(headerEnd + 4);
        continue;
      }
      const len = Number(m[1]);
      const frameEnd = headerEnd + 4 + len;
      if (recvBuffer.length < frameEnd) return;
      const body = recvBuffer.subarray(headerEnd + 4, frameEnd).toString('utf8');
      recvBuffer = recvBuffer.subarray(frameEnd);
      try {
        dispatchMessage(JSON.parse(body));
      } catch (e) {
        process.stderr.write(`[fvtt-bridge-mcp] bad JSON frame: ${e.message}\n`);
      }
      continue;
    }

    const nl = recvBuffer.indexOf('\n');
    if (nl === -1) return;
    const line = recvBuffer.subarray(0, nl).toString('utf8').trim();
    recvBuffer = recvBuffer.subarray(nl + 1);
    if (!line) continue;
    try {
      dispatchMessage(JSON.parse(line));
    } catch (e) {
      process.stderr.write(`[fvtt-bridge-mcp] bad NDJSON line: ${e.message}\n`);
    }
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
