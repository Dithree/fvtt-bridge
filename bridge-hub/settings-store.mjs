/**
 * Bridge Hub 可托管的设置读写（.env 原位更新，保留注释/未托管键/密钥）。
 * 仅暴露白名单键，绝不回传 token 或玩家密码。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const ALLOWED_SETTING_KEYS = Object.freeze([
  'FVTT_BRIDGE_HOST',
  'FVTT_BRIDGE_PORT',
  'FVTT_DEFAULT_FOLDER',
  'FVTT_UPLOAD_REL_PREFIX',
  'FVTT_PREFERRED_PACKS',
  'FVTT_TOOLKIT_ROOT',
  'FVTT_SSH_TARGET',
  'FVTT_SSH_IDENTITY_FILE',
  'FVTT_SSH_PORT',
  'FVTT_TUNNEL_LOCAL_PORT',
  'FVTT_TUNNEL_REMOTE_HOST',
  'FVTT_TUNNEL_REMOTE_PORT',
  'FVTT_AUTO_START_TUNNEL',
]);

export const DEFAULT_SETTINGS = Object.freeze({
  FVTT_BRIDGE_HOST: '127.0.0.1',
  FVTT_BRIDGE_PORT: '30990',
  FVTT_DEFAULT_FOLDER: '',
  FVTT_UPLOAD_REL_PREFIX: 'fvtt-bridge-uploads',
  FVTT_PREFERRED_PACKS: '',
  FVTT_TOOLKIT_ROOT: '',
  FVTT_SSH_TARGET: '',
  FVTT_SSH_IDENTITY_FILE: '',
  FVTT_SSH_PORT: '22',
  FVTT_TUNNEL_LOCAL_PORT: '30000',
  FVTT_TUNNEL_REMOTE_HOST: '127.0.0.1',
  FVTT_TUNNEL_REMOTE_PORT: '30000',
  FVTT_AUTO_START_TUNNEL: 'false',
});

const ALLOWED_SET = new Set(ALLOWED_SETTING_KEYS);
const PORT_KEYS = new Set(['FVTT_BRIDGE_PORT', 'FVTT_SSH_PORT', 'FVTT_TUNNEL_LOCAL_PORT', 'FVTT_TUNNEL_REMOTE_PORT']);
const SSH_TARGET_RE = /^[A-Za-z0-9._@:-]+$/;
const REMOTE_HOST_RE = /^[A-Za-z0-9._:-]+$/;

function settingError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function parseEnvText(text) {
  const out = {};
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

/** 读取 .env（缺失不报错），返回 13 个白名单键与密钥存在标记（绝不返回值） */
export function loadBridgeSettings(envPath) {
  const fileValues = existsSync(envPath) ? parseEnvText(readFileSync(envPath, 'utf8')) : {};
  const values = {};
  for (const key of ALLOWED_SETTING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(fileValues, key)) values[key] = fileValues[key];
    else if (process.env[key] !== undefined && process.env[key] !== '') values[key] = String(process.env[key]);
    else values[key] = String(DEFAULT_SETTINGS[key] ?? '');
  }
  const hasToken = Boolean((fileValues.FVTT_BRIDGE_TOKEN || process.env.FVTT_BRIDGE_TOKEN || '').trim());
  const hasPlayerPassword = Boolean((fileValues.FVTT_PLAYER_PASSWORD || process.env.FVTT_PLAYER_PASSWORD || '').trim());
  return { envPath, values, hasToken, hasPlayerPassword };
}

function normalizeSetting(key, rawValue) {
  let val = rawValue === undefined || rawValue === null ? '' : String(rawValue);
  if (PORT_KEYS.has(key)) {
    const s = val.trim();
    if (!/^\d+$/.test(s)) throw settingError('INVALID_SETTING_VALUE', key + ' 必须是 1..65535 的整数字符串');
    const n = Number(s);
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw settingError('INVALID_SETTING_VALUE', key + ' 必须是 1..65535 的整数字符串');
    return String(n);
  }
  if (key === 'FVTT_SSH_TARGET') {
    const s = val.trim();
    if (!s) return '';
    if (s.startsWith('-') || !SSH_TARGET_RE.test(s)) {
      throw settingError('INVALID_SSH_TARGET', 'FVTT_SSH_TARGET 格式非法（不允许以 - 开头或包含空格/非法字符）');
    }
    return s;
  }
  if (key === 'FVTT_TUNNEL_REMOTE_HOST') {
    const s = val.trim();
    if (!s) return '';
    if (s.startsWith('-') || !REMOTE_HOST_RE.test(s)) {
      throw settingError('INVALID_SETTING_VALUE', 'FVTT_TUNNEL_REMOTE_HOST 格式非法');
    }
    return s;
  }
  if (key === 'FVTT_AUTO_START_TUNNEL') {
    const s = val.trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'yes' || s === 'on') return 'true';
    if (s === 'false' || s === '0' || s === 'no' || s === 'off' || s === '') return 'false';
    throw settingError('INVALID_SETTING_VALUE', 'FVTT_AUTO_START_TUNNEL 只能是 true/false');
  }
  return val.replace(/[\r\n]+/g, '').trim();
}

/** 原位更新 .env（保留注释与未托管键/密钥），同步 process.env，返回最新设置 */
export function saveBridgeSettings(envPath, patch = {}) {
  const updates = {};
  for (const [key, raw] of Object.entries(patch || {})) {
    if (!ALLOWED_SET.has(key)) continue;
    updates[key] = normalizeSetting(key, raw);
  }
  const original = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
  const hadTrailingNewline = original.endsWith('\n');
  const lines = original ? original.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : [];
  const seen = new Set();
  const nextLines = lines.map((line) => {
    const m = /^(\s*)([A-Za-z_][A-Za-z0-9_]*)(\s*)=(.*)$/.exec(line);
    if (!m) return line;
    const key = m[2];
    if (!Object.prototype.hasOwnProperty.call(updates, key)) return line;
    seen.add(key);
    return m[1] + key + '=' + updates[key];
  });
  for (const key of Object.keys(updates)) {
    if (!seen.has(key)) nextLines.push(key + '=' + updates[key]);
  }
  let text = nextLines.join('\n');
  if (text && (hadTrailingNewline || nextLines.length > 0)) text += '\n';
  try { mkdirSync(dirname(envPath), { recursive: true }); } catch { /* ignore */ }
  writeFileSync(envPath, text, 'utf8');
  for (const [key, val] of Object.entries(updates)) process.env[key] = val;
  return loadBridgeSettings(envPath);
}
