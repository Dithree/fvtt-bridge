/**
 * 永久防泄露门禁测试：确保公开仓库跟踪文件不含任何个人名字、本机路径、私服域名或 IP 硬编码。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');

// 用字符数组拼接，避免测试文件自身误触发正则扫描
const FORBIDDEN_PATTERNS = [
  ['\u53e4\u5bab\u82b1', 'personal bot name'],
  ['\u591a\u841d\u897f', 'legacy personal name'],
  ['dorothy' + '-rig', 'legacy private module name'],
  ['heimao' + '.watercollection.cn', 'personal domain'],
  ['D:\\' + '\u5e94\u7528', 'personal Windows path'],
  ['C:\\Users\\' + 'Disir', 'personal user home path'],
  ['101.43.' + '122.129', 'private server IP'],
  ['43.143.' + '20.84', 'private server IP'],
  ['106.14.' + '145.160', 'legacy server IP'],
];

test('repo tracked files contain zero personal hardcoded names, paths, domains, or IPs', () => {
  const files = execSync('git ls-files', { cwd: REPO_ROOT, encoding: 'utf8' })
    .split(/\r?\n/)
    .map((f) => f.trim())
    .filter((f) => f && f !== 'tests/no-personal-hardcode.test.mjs');

  const violations = [];
  for (const rel of files) {
    const full = join(REPO_ROOT, rel);
    if (!existsSync(full)) continue;
    const text = readFileSync(full, 'utf8');
    const lower = text.toLowerCase();
    for (const [needle, label] of FORBIDDEN_PATTERNS) {
      if (lower.includes(needle.toLowerCase())) {
        violations.push(`${rel}: matched ${label}`);
      }
    }
  }

  assert.deepEqual(violations, [], `检测到个人硬编码残留:\n${violations.join('\n')}`);
});
