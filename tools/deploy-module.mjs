/**
 * 将 fvtt-bridge/module 部署到本地 Foundry VTT modules 目录。
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC_DIR = join(HERE, '..', 'module');
const TARGET_DIR = process.env.FVTT_MODULES_DIR
  ? join(process.env.FVTT_MODULES_DIR, 'fvtt-bridge')
  : 'D:\\fvttdata\\Data\\modules\\fvtt-bridge';

function listFiles(dir, base = dir, out = []) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) listFiles(full, base, out);
    else if (ent.isFile()) out.push(relative(base, full).replace(/\\/g, '/'));
  }
  return out.sort();
}

const manifest = JSON.parse(readFileSync(join(SRC_DIR, 'module.json'), 'utf8'));
if (manifest.id !== 'fvtt-bridge') {
  throw new Error(`module.json id 异常: ${manifest.id}`);
}

mkdirSync(dirname(TARGET_DIR), { recursive: true });
if (existsSync(TARGET_DIR)) {
  rmSync(TARGET_DIR, { recursive: true, force: true });
}
cpSync(SRC_DIR, TARGET_DIR, { recursive: true });

const srcFiles = listFiles(SRC_DIR);
const dstFiles = listFiles(TARGET_DIR);
const missing = srcFiles.filter((f) => !dstFiles.includes(f));
if (missing.length > 0) {
  throw new Error(`部署后缺少文件: ${missing.join(', ')}`);
}

const totalBytes = dstFiles.reduce((acc, f) => acc + statSync(join(TARGET_DIR, f)).size, 0);
console.log(JSON.stringify({
  ok: true,
  moduleId: manifest.id,
  version: manifest.version,
  targetDir: TARGET_DIR,
  fileCount: dstFiles.length,
  totalKB: Math.round(totalBytes / 102.4) / 10,
  files: dstFiles,
}, null, 2));
