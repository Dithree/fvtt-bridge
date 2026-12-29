/**
 * 将 fvtt-bridge/host-plugins/ 单一事实源同步到 Antigravity 与 DSH 两端。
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

const SYNC_PAIRS = [
  // Antigravity 插件
  { src: join(SRC_ROOT, 'agy-plugin'), dst: AGY_TARGET, clean: false, label: 'AGY manifests' },
  { src: join(SRC_ROOT, 'shared', 'rules'), dst: join(AGY_TARGET, 'rules'), clean: true, label: 'AGY rules' },
  { src: join(SRC_ROOT, 'shared', 'skills'), dst: join(AGY_TARGET, 'skills'), clean: true, label: 'AGY skills' },
  // DSH 原生插件
  { src: join(SRC_ROOT, 'dsh-plugin'), dst: DSH_PLUGIN_TARGET, clean: false, label: 'DSH plugin' },
  { src: join(SRC_ROOT, 'shared', 'skills'), dst: join(DSH_PLUGIN_TARGET, 'skills'), clean: true, label: 'DSH plugin skills' },
  // DSH 全局技能目录
  { src: join(SRC_ROOT, 'shared', 'skills', 'fvtt-gm-forge'), dst: DSH_SKILL_TARGET, clean: true, label: 'DSH global skill' },
];

function sha256(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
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
      if (sha256(sf) !== sha256(df)) {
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

  console.log(JSON.stringify({
    ok: true,
    mode: 'sync',
    syncedFiles: copiedCount,
    targets: {
      agyPlugin: AGY_TARGET,
      dshPlugin: DSH_PLUGIN_TARGET,
      dshSkill: DSH_SKILL_TARGET,
    },
    corticoReminder: '若本次同时修改了 bridge-hub/、module/ 或 docs/EXTERNAL_BOT_API.md，请同步核对 D:\\cortico\\bots\\cortico\\fvtt\\ 与云端 /opt/fvtt-bridge/。',
  }, null, 2));
}

if (checkOnly) {
  checkPairs();
} else {
  syncPairs();
}
