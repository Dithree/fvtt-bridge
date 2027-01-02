/**
 * 将 fvtt-bridge/host-plugins/ 单一事实源同步到 Antigravity 与 DSH 两端。
 * 入库模板不包含任何本机路径或个人默认值；同步时自动读取本地 .env / process.env 渲染目标配置。
 *
 * 用法：
 *   node tools/sync-host-plugins.mjs          # 执行同步
 *   node tools/sync-host-plugins.mjs --check  # 仅校验 SHA256 漂移（退出码 0=完全同步，1=有差异）
 */
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const SRC_ROOT = join(REPO_ROOT, 'host-plugins');

const HOME = homedir();
const AGY_TARGET = process.env.AGY_FVTT_PLUGIN_DIR || join(HOME, '.gemini', 'config', 'plugins', 'fvtt-bridge');
const DSH_HOME = process.env.DSH_HOME || join(HOME, '.dsh');
const DSH_PLUGIN_TARGET = process.env.DSH_FVTT_PLUGIN_DIR || join(DSH_HOME, 'plugins', 'dsh-fvtt-bridge');
const DSH_SKILL_TARGET = process.env.DSH_FVTT_SKILL_DIR || join(DSH_HOME, 'skills', 'fvtt-gm-forge');

const checkOnly = process.argv.includes('--check');

function loadLocalEnv() {
  const out = {};
  const envPath = join(REPO_ROOT, '.env');
  if (!existsSync(envPath)) return out;
  for (const raw of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    out[k] = v;
  }
  return out;
}

const localEnv = loadLocalEnv();
const envVal = (k, fallback = '') => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : (localEnv[k] ?? fallback));

function renderAgyMcpConfig(templateText) {
  const obj = JSON.parse(templateText);
  const srv = obj?.mcpServers?.['fvtt-bridge'];
  if (srv) {
    srv.command = process.execPath;
    srv.args = [join(REPO_ROOT, 'mcp-server', 'server.mjs')];
    srv.cwd = join(REPO_ROOT, 'mcp-server');
    srv.env = {
      ...(srv.env || {}),
      FVTT_BRIDGE_HOST: envVal('FVTT_BRIDGE_HOST', '127.0.0.1'),
      FVTT_BRIDGE_PORT: envVal('FVTT_BRIDGE_PORT', '30990'),
    };
    const tk = envVal('FVTT_TOOLKIT_ROOT', '');
    if (tk) srv.env.FVTT_TOOLKIT_ROOT = tk;
    const df = envVal('FVTT_DEFAULT_FOLDER', '');
    if (df) srv.env.FVTT_DEFAULT_FOLDER = df;
    const up = envVal('FVTT_UPLOAD_REL_PREFIX', '');
    if (up) srv.env.FVTT_UPLOAD_REL_PREFIX = up;
    const pp = envVal('FVTT_PREFERRED_PACKS', '');
    if (pp) srv.env.FVTT_PREFERRED_PACKS = pp;
    for (const k of [
      'FVTT_URL',
      'FVTT_SSH_TARGET',
      'FVTT_SSH_IDENTITY_FILE',
      'FVTT_SSH_PORT',
      'FVTT_TUNNEL_LOCAL_PORT',
      'FVTT_TUNNEL_REMOTE_HOST',
      'FVTT_TUNNEL_REMOTE_PORT',
      'FVTT_AUTO_START_TUNNEL',
      'FVTT_HEADLESS_USER',
      'FVTT_HEADLESS_ROLE',
      'FVTT_AUTO_HEADLESS_LOGIN',
      'FVTT_HEADLESS_CANVAS',
      'FVTT_HEADLESS_IDLE_SEC',
    ]) {
      const val = envVal(k, '');
      if (val) srv.env[k] = val;
    }
  }
  return JSON.stringify(obj, null, 2) + '\n';
}

function renderDshLocalPaths() {
  const obj = { fvttBridgeRoot: REPO_ROOT };
  const tk = envVal('FVTT_TOOLKIT_ROOT', '');
  if (tk) obj.toolkitRoot = tk;
  const df = envVal('FVTT_DEFAULT_FOLDER', '');
  if (df) obj.defaultFolder = df;
  const up = envVal('FVTT_UPLOAD_REL_PREFIX', '');
  if (up) obj.uploadRelPrefix = up;
  const pp = envVal('FVTT_PREFERRED_PACKS', '');
  if (pp) obj.preferredPacks = pp;
  const st = envVal('FVTT_SSH_TARGET', '');
  if (st) obj.sshTarget = st;
  const si = envVal('FVTT_SSH_IDENTITY_FILE', '');
  if (si) obj.sshIdentityFile = si;
  const lp = envVal('FVTT_TUNNEL_LOCAL_PORT', '');
  if (lp) obj.tunnelLocalPort = lp;
  const ast = envVal('FVTT_AUTO_START_TUNNEL', '');
  if (ast) obj.autoStartTunnel = ast;
  const fUrl = envVal('FVTT_URL', '');
  if (fUrl) obj.fvttUrl = fUrl;
  const hu = envVal('FVTT_HEADLESS_USER', '');
  if (hu) obj.headlessUser = hu;
  const hr = envVal('FVTT_HEADLESS_ROLE', '');
  if (hr) obj.headlessRole = hr;
  const ahl = envVal('FVTT_AUTO_HEADLESS_LOGIN', '');
  if (ahl) obj.autoHeadlessLogin = ahl;
  const hc = envVal('FVTT_HEADLESS_CANVAS', '');
  if (hc) obj.headlessCanvas = hc;
  const hi = envVal('FVTT_HEADLESS_IDLE_SEC', '');
  if (hi) obj.headlessIdleSec = hi;
  return JSON.stringify(obj, null, 2) + '\n';
}

const SYNC_PAIRS = [
  { src: join(SRC_ROOT, 'agy-plugin'), dst: AGY_TARGET, clean: false, label: 'AGY manifests' },
  { src: join(SRC_ROOT, 'shared', 'rules'), dst: join(AGY_TARGET, 'rules'), clean: true, label: 'AGY rules' },
  { src: join(SRC_ROOT, 'shared', 'skills'), dst: join(AGY_TARGET, 'skills'), clean: true, label: 'AGY skills' },
  { src: join(SRC_ROOT, 'dsh-plugin'), dst: DSH_PLUGIN_TARGET, clean: false, label: 'DSH plugin' },
  { src: join(SRC_ROOT, 'shared', 'skills'), dst: join(DSH_PLUGIN_TARGET, 'skills'), clean: true, label: 'DSH plugin skills' },
  { src: join(SRC_ROOT, 'shared', 'skills', 'fvtt-gm-forge'), dst: DSH_SKILL_TARGET, clean: true, label: 'DSH global skill' },
];

function sha256Buf(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  return sha256Buf(readFileSync(filePath));
}

function listFilesRecursive(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...listFilesRecursive(full));
    } else if (st.isFile()) {
      out.push(full);
    }
  }
  return out.sort();
}

function checkPairs() {
  const drifts = [];
  let checkedCount = 0;

  for (const pair of SYNC_PAIRS) {
    const srcFiles = listFilesRecursive(pair.src);
    const srcRelSet = new Set();

    for (const sf of srcFiles) {
      const rel = relative(pair.src, sf).replace(/\\/g, '/');
      srcRelSet.add(rel);
      const df = join(pair.dst, rel);
      checkedCount += 1;
      if (!existsSync(df)) {
        drifts.push({ label: pair.label, file: rel, issue: 'missing' });
        continue;
      }
      if (pair.label === 'AGY manifests' && rel === 'mcp_config.json') {
        const expected = renderAgyMcpConfig(readFileSync(sf, 'utf8'));
        if (sha256Buf(Buffer.from(expected, 'utf8')) !== sha256File(df)) {
          drifts.push({ label: pair.label, file: rel, issue: 'modified' });
        }
        continue;
      }
      if (sha256File(sf) !== sha256File(df)) {
        drifts.push({ label: pair.label, file: rel, issue: 'modified' });
      }
    }

    if (pair.clean && existsSync(pair.dst)) {
      for (const df of listFilesRecursive(pair.dst)) {
        const rel = relative(pair.dst, df).replace(/\\/g, '/');
        if (!srcRelSet.has(rel)) {
          drifts.push({ label: pair.label, file: rel, issue: 'stale' });
        }
      }
    }
  }

  const localPathsDst = join(DSH_PLUGIN_TARGET, '.local-paths.json');
  checkedCount += 1;
  if (!existsSync(localPathsDst)) {
    drifts.push({ label: 'DSH plugin', file: '.local-paths.json', issue: 'missing' });
  } else if (sha256Buf(Buffer.from(renderDshLocalPaths(), 'utf8')) !== sha256File(localPathsDst)) {
    drifts.push({ label: 'DSH plugin', file: '.local-paths.json', issue: 'modified' });
  }

  if (drifts.length > 0) {
    console.error(`[sync-host-plugins] 检测到 ${drifts.length} 处漂移（共校验 ${checkedCount} 文件）：`);
    for (const d of drifts) {
      console.error(`  - [${d.label}] ${d.issue}: ${d.file}`);
    }
    process.exit(1);
  }

  console.log(JSON.stringify({
    ok: true,
    mode: 'check',
    checkedFiles: checkedCount,
    targets: {
      agyPlugin: AGY_TARGET,
      dshPlugin: DSH_PLUGIN_TARGET,
      dshSkill: DSH_SKILL_TARGET,
    },
  }, null, 2));
}

function syncPairs() {
  let copiedCount = 0;

  for (const pair of SYNC_PAIRS) {
    if (!existsSync(pair.src)) {
      throw new Error(`源目录不存在: ${pair.src}`);
    }
    if (pair.clean && existsSync(pair.dst)) {
      rmSync(pair.dst, { recursive: true, force: true });
    }
    mkdirSync(pair.dst, { recursive: true });
    cpSync(pair.src, pair.dst, { recursive: true, force: true });
    copiedCount += listFilesRecursive(pair.src).length;
  }

  const agyTpl = readFileSync(join(SRC_ROOT, 'agy-plugin', 'mcp_config.json'), 'utf8');
  writeFileSync(join(AGY_TARGET, 'mcp_config.json'), renderAgyMcpConfig(agyTpl), 'utf8');

  writeFileSync(join(DSH_PLUGIN_TARGET, '.local-paths.json'), renderDshLocalPaths(), 'utf8');
  copiedCount += 1;

  console.log(JSON.stringify({
    ok: true,
    mode: 'sync',
    syncedFiles: copiedCount,
    targets: {
      agyPlugin: AGY_TARGET,
      dshPlugin: DSH_PLUGIN_TARGET,
      dshSkill: DSH_SKILL_TARGET,
    },
    reminder: '若本次同时修改了 bridge-hub/、module/ 或 docs/EXTERNAL_BOT_API.md，请同步核对外部 Bot 客户端与远端 Hub 部署。',
  }, null, 2));
}

if (checkOnly) {
  checkPairs();
} else {
  syncPairs();
}
