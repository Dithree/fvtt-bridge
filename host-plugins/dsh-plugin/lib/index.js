/**
 * dsh-fvtt-bridge — DeepSeek Harness 原生 Cordis 插件入口（纯 ESM，零 require）。
 * 直接复用 fvtt-bridge 仓库的单一事实源（tool-specs / bridge-hub / content-factory），
 * 注册 16 个 fvtt_* 工具，与 Antigravity 及 Cortico 保持协议与逻辑一致。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const name = '@local/dsh-fvtt-bridge';
export const inject = ['tools'];

const HERE_DIR = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE_DIR, '..');
function readLocalPaths() {
  const p = join(PLUGIN_ROOT, '.local-paths.json');
  if (!existsSync(p)) return {};
  try { return JSON.parse(readFileSync(p, 'utf8')) || {}; } catch { return {}; }
}
const LOCAL_PATHS = readLocalPaths();
const DEFAULT_FVTT_BRIDGE_ROOT = process.env.FVTT_BRIDGE_ROOT || LOCAL_PATHS.fvttBridgeRoot || resolve(PLUGIN_ROOT, '..', '..');
const DEFAULT_TOOLKIT_ROOT = process.env.FVTT_TOOLKIT_ROOT || LOCAL_PATHS.toolkitRoot || '';
const DEFAULT_WORLD_FOLDER = process.env.FVTT_DEFAULT_FOLDER || LOCAL_PATHS.defaultFolder || '';
if (DEFAULT_WORLD_FOLDER && !process.env.FVTT_DEFAULT_FOLDER) process.env.FVTT_DEFAULT_FOLDER = DEFAULT_WORLD_FOLDER;

let z = null;
try {
  const mod = await import('schemastery');
  z = mod?.default ?? mod;
} catch {
  /* 非 DSH 宿主环境（独立 Node 自检）时静默跳过 */
}

export const Config = z
  ? z.object({
      fvttBridgeRoot: z.string().default(DEFAULT_FVTT_BRIDGE_ROOT)
        .description('fvtt-bridge 源码仓库根目录（与 Antigravity / Cortico 共享）。'),
      hubHost: z.string().default('127.0.0.1')
        .description('Bridge Hub 主机地址（本地默认 127.0.0.1；连云端可填 <YOUR_FVTT_SERVER_IP>）。'),
      hubPort: z.number().default(30990)
        .description('Bridge Hub 端口（默认 30990）。'),
      hubToken: z.string().role('secret').default('')
        .description('可选：Bridge Hub 鉴权 Token（本地默认可留空；连云端必填）。'),
      toolkitRoot: z.string().default(DEFAULT_TOOLKIT_ROOT)
        .description('FVTT 源码与解析工具包根目录（官方 YAML 5.3.3、图标池与金标准样例）。'),
      defaultFolder: z.string().default(DEFAULT_WORLD_FOLDER)
        .description('新建 Actor/Item/JournalEntry/Macro/PC 的默认世界文件夹（留空则放世界根目录）。'),
      uploadRelPrefix: z.string().default(process.env.FVTT_UPLOAD_REL_PREFIX || LOCAL_PATHS.uploadRelPrefix || 'fvtt-bridge-uploads')
        .description('素材上传相对目录前缀（默认 fvtt-bridge-uploads）。'),
      preferredPacks: z.string().default(process.env.FVTT_PREFERRED_PACKS || LOCAL_PATHS.preferredPacks || '')
        .description('优先合集包关键词（逗号分隔，最高检索优先级）。'),
      sshTarget: z.string().default(process.env.FVTT_SSH_TARGET || LOCAL_PATHS.sshTarget || '')
        .description('方案 B SSH 目标（user@host，如 root@<YOUR_FVTT_SERVER_IP>）。'),
      sshIdentityFile: z.string().default(process.env.FVTT_SSH_IDENTITY_FILE || LOCAL_PATHS.sshIdentityFile || '')
        .description('方案 B SSH 私钥文件路径（如 ~/.ssh/fvtt_key）。'),
      sshPort: z.number().default(Number(process.env.FVTT_SSH_PORT || 22) || 22)
        .description('方案 B SSH 端口（默认 22）。'),
      tunnelLocalPort: z.number().default(Number(process.env.FVTT_TUNNEL_LOCAL_PORT || LOCAL_PATHS.tunnelLocalPort || 30000) || 30000)
        .description('方案 B 本机映射端口（浏览器访问 http://127.0.0.1:<port>）。'),
      tunnelRemoteHost: z.string().default(process.env.FVTT_TUNNEL_REMOTE_HOST || '127.0.0.1')
        .description('方案 B 远端目标主机（默认 127.0.0.1）。'),
      tunnelRemotePort: z.number().default(Number(process.env.FVTT_TUNNEL_REMOTE_PORT || 30000) || 30000)
        .description('方案 B 远端 Foundry 端口（默认 30000）。'),
      autoStartTunnel: z.boolean().default(String(process.env.FVTT_AUTO_START_TUNNEL || LOCAL_PATHS.autoStartTunnel || 'false') === 'true')
        .description('本机 Hub 启动时是否自动拉起 SSH 回环隧道。'),
      fvttUrl: z.string().default(process.env.FVTT_URL || LOCAL_PATHS.fvttUrl || 'http://127.0.0.1:30000')
        .description('直连 Foundry VTT 地址（未配 SSH 隧道时使用）。'),
      headlessUser: z.string().default(process.env.FVTT_HEADLESS_USER || LOCAL_PATHS.headlessUser || '')
        .description('无头自动登录账号名（推荐专用 Assistant GM，如 mcp-api，避免与主浏览器顶号）。'),
      headlessPassword: z.string().role('secret').default('')
        .description('可选：无头登录密码（仅本机内存/环境变量透传，绝不写入 .local-paths.json）。'),
      headlessRole: z.union(['auto', 'gm', 'player']).default(process.env.FVTT_HEADLESS_ROLE || LOCAL_PATHS.headlessRole || 'auto')
        .description('无头会话角色模式：auto（按账号权限识别）、gm 或 player。'),
      autoHeadlessLogin: z.boolean().default(String(process.env.FVTT_AUTO_HEADLESS_LOGIN || LOCAL_PATHS.autoHeadlessLogin || 'false') === 'true')
        .description('本机 Hub 启动或首次 RPC 无会话时是否自动拉起无头 Chrome 登录。'),
      headlessCanvas: z.boolean().default(String(process.env.FVTT_HEADLESS_CANVAS || LOCAL_PATHS.headlessCanvas || 'false') === 'true')
        .description('无头登录时是否保留画布（默认 false 更省内存，截图/模板需开启）。'),
      headlessIdleSec: z.number().default(Number(process.env.FVTT_HEADLESS_IDLE_SEC || LOCAL_PATHS.headlessIdleSec || 0) || 0)
        .description('无头会话空闲自动退出秒数（0 表示常驻）。'),
      autoStartHub: z.boolean().default(true)
        .description('当 hubHost 为本机回环地址时，是否自动后台拉起本地 bridge-hub。'),
      toolProfile: z.union(['gm', 'full', 'play']).default('gm')
        .description('工具暴露模式：gm（默认 19 个 GM/备团/设置工具）、full（39 个全量工具）、play（仅 20 个跑团工具）。'),
    }).description('FVTT Bridge 通用操作与 GM 内容制造插件配置')
  : undefined;

// 顶层默认加载工具定义（与 default root 一致，保证同步注册所有 16 个工具）
const defaultSpecsMod = await import(pathToFileURL(join(DEFAULT_FVTT_BRIDGE_ROOT, 'mcp-server', 'tool-specs.mjs')).href);
const DEFAULT_TOOLS = defaultSpecsMod.FVTT_BRIDGE_TOOLS;

function textOutput() {
  return {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
  };
}

function normalizeSchema(src) {
  const cloned = src ? JSON.parse(JSON.stringify(src)) : {};
  if (cloned.type !== 'object') cloned.type = 'object';
  if (!cloned.properties || typeof cloned.properties !== 'object') {
    cloned.properties = {};
  }
  return cloned;
}

function isLoopbackHost(host) {
  const h = String(host || '').trim().toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

function formatToolResult(payload) {
  if (typeof payload === 'string') return payload;
  return JSON.stringify(payload, null, 2);
}

function logApplyError(err) {
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
  try {
    writeFileSync(
      join(dshHome, 'fvtt-bridge-apply.log'),
      `[${new Date().toISOString()}] apply 失败:\n${err?.stack || String(err)}\n\n`,
      { encoding: 'utf8', flag: 'a' },
    );
  } catch {
    /* ignore */
  }
}

export function apply(ctx, config = {}) {
  try {
    applyInner(ctx, config);
  } catch (err) {
    logApplyError(err);
    throw err;
  }
}

function applyInner(ctx, config = {}) {
  const bridgeRoot = String(config?.fvttBridgeRoot || DEFAULT_FVTT_BRIDGE_ROOT).trim() || DEFAULT_FVTT_BRIDGE_ROOT;
  const hubHost = String(config?.hubHost || process.env.FVTT_BRIDGE_HOST || '127.0.0.1').trim() || '127.0.0.1';
  const hubPort = Number(config?.hubPort ?? process.env.FVTT_BRIDGE_PORT ?? 30990) || 30990;
  const hubToken = String(config?.hubToken ?? process.env.FVTT_BRIDGE_TOKEN ?? '').trim();
  const toolkitRoot = String(config?.toolkitRoot ?? DEFAULT_TOOLKIT_ROOT).trim();
  const autoStartHub = isLoopbackHost(hubHost) && config?.autoStartHub !== false;

  const setEnvIfPresent = (key, val) => {
    if (val === undefined || val === null) return;
    const s = String(val).trim();
    if (s !== '') process.env[key] = s;
  };
  setEnvIfPresent('FVTT_DEFAULT_FOLDER', config?.defaultFolder);
  setEnvIfPresent('FVTT_UPLOAD_REL_PREFIX', config?.uploadRelPrefix);
  setEnvIfPresent('FVTT_PREFERRED_PACKS', config?.preferredPacks);
  setEnvIfPresent('FVTT_SSH_TARGET', config?.sshTarget);
  setEnvIfPresent('FVTT_SSH_IDENTITY_FILE', config?.sshIdentityFile);
  if (config?.sshPort !== undefined) setEnvIfPresent('FVTT_SSH_PORT', config.sshPort);
  if (config?.tunnelLocalPort !== undefined) setEnvIfPresent('FVTT_TUNNEL_LOCAL_PORT', config.tunnelLocalPort);
  setEnvIfPresent('FVTT_TUNNEL_REMOTE_HOST', config?.tunnelRemoteHost);
  if (config?.tunnelRemotePort !== undefined) setEnvIfPresent('FVTT_TUNNEL_REMOTE_PORT', config.tunnelRemotePort);
  if (typeof config?.autoStartTunnel === 'boolean') process.env.FVTT_AUTO_START_TUNNEL = config.autoStartTunnel ? 'true' : 'false';
  setEnvIfPresent('FVTT_URL', config?.fvttUrl);
  setEnvIfPresent('FVTT_HEADLESS_USER', config?.headlessUser);
  setEnvIfPresent('FVTT_PLAYER_PASSWORD', config?.headlessPassword);
  setEnvIfPresent('FVTT_HEADLESS_ROLE', config?.headlessRole);
  if (typeof config?.autoHeadlessLogin === 'boolean') process.env.FVTT_AUTO_HEADLESS_LOGIN = config.autoHeadlessLogin ? 'true' : 'false';
  if (typeof config?.headlessCanvas === 'boolean') process.env.FVTT_HEADLESS_CANVAS = config.headlessCanvas ? 'true' : 'false';
  if (config?.headlessIdleSec !== undefined) setEnvIfPresent('FVTT_HEADLESS_IDLE_SEC', config.headlessIdleSec);

  // 延迟按实际配置的 bridgeRoot 构造 hub / contentFactory（支持运行时覆盖目录与云端连接）
  let runtimePromise = null;
  function getRuntime() {
    if (!runtimePromise) {
      runtimePromise = (async () => {
        const specsMod = bridgeRoot === DEFAULT_FVTT_BRIDGE_ROOT
          ? defaultSpecsMod
          : await import(pathToFileURL(join(bridgeRoot, 'mcp-server', 'tool-specs.mjs')).href);
        const hubMod = await import(pathToFileURL(join(bridgeRoot, 'bridge-hub', 'client.mjs')).href);
        const factoryMod = await import(pathToFileURL(join(bridgeRoot, 'content-factory', 'index.mjs')).href);
        const hub = hubMod.createHubClient({
          host: hubHost,
          port: hubPort,
          token: hubToken,
          autoStart: autoStartHub,
        });
        const contentFactory = factoryMod.createContentFactory({ toolkitRoot });
        return {
          callFvttBridgeTool: specsMod.callFvttBridgeTool,
          hub,
          contentFactory,
        };
      })();
    }
    return runtimePromise;
  }

  ctx.effect(() => () => {
    runtimePromise = null;
  }, 'fvtt-bridge: runtime-cleanup');

  const safeRegister = (tool) => {
    try {
      return ctx.tools.register(tool);
    } catch (err) {
      const msg = String(err?.message || err);
      if (!/already registered/i.test(msg)) throw err;
      try {
        ctx.logger?.warn?.(`[dsh-fvtt-bridge] 工具 ${tool?.name} 已被占用，本代跳过注册`);
      } catch {
        /* ignore */
      }
      return () => {};
    }
  };

  const profile = String(config?.toolProfile || process.env.FVTT_TOOL_PROFILE || 'gm').trim().toLowerCase();
  const activeTools = typeof defaultSpecsMod.getFvttToolsForProfile === 'function'
    ? defaultSpecsMod.getFvttToolsForProfile(profile)
    : DEFAULT_TOOLS;

  for (const spec of activeTools) {
    ctx.effect(() => safeRegister({
      name: spec.name,
      description: spec.description,
      parameters: normalizeSchema(spec.inputSchema),
      output: textOutput(),
      async execute(args) {
        try {
          const rt = await getRuntime();
          const payload = await rt.callFvttBridgeTool(spec.name, args || {}, {
            hub: rt.hub,
            contentFactory: rt.contentFactory,
          });
          return formatToolResult(payload);
        } catch (err) {
          return formatToolResult({
            ok: false,
            error: {
              code: err?.code || 'TOOL_ERROR',
              message: err?.message || String(err),
            },
          });
        }
      },
    }), `fvtt-bridge: ${spec.name}`);
  }

  ctx.logger?.info?.(`[dsh-fvtt-bridge] 已加载：${activeTools.length} 个 FVTT 工具（profile=${profile}）（Hub=${hubHost}:${hubPort}, autoStart=${autoStartHub}）`);
}
