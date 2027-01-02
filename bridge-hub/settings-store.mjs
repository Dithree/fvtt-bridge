/**
 * Bridge Hub 可托管的设置读写（.env 原位更新，保留注释/未托管键/密钥）。
 * 仅暴露白名单键，绝不回传 token 或玩家密码。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const ALLOWED_SETTING_KEYS = Object.freeze([
  'FVTT_BRIDGE_HOST',
  'FVTT_BRIDGE_PORT',
  'FVTT_URL',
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
  'FVTT_HEADLESS_USER',
  'FVTT_HEADLESS_ROLE',
  'FVTT_AUTO_HEADLESS_LOGIN',
  'FVTT_HEADLESS_CANVAS',
  'FVTT_HEADLESS_IDLE_SEC',
]);

export const DEFAULT_SETTINGS = Object.freeze({
  FVTT_BRIDGE_HOST: '127.0.0.1',
  FVTT_BRIDGE_PORT: '30990',
  FVTT_URL: 'http://127.0.0.1:30000',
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
  FVTT_HEADLESS_USER: '',
  FVTT_HEADLESS_ROLE: 'auto',
  FVTT_AUTO_HEADLESS_LOGIN: 'false',
  FVTT_HEADLESS_CANVAS: 'false',
  FVTT_HEADLESS_IDLE_SEC: '0',
});

const ALLOWED_SET = new Set(ALLOWED_SETTING_KEYS);
const PORT_KEYS = new Set(['FVTT_BRIDGE_PORT', 'FVTT_SSH_PORT', 'FVTT_TUNNEL_LOCAL_PORT', 'FVTT_TUNNEL_REMOTE_PORT']);
const BOOL_KEYS = new Set(['FVTT_AUTO_START_TUNNEL', 'FVTT_AUTO_HEADLESS_LOGIN', 'FVTT_HEADLESS_CANVAS']);
const HEADLESS_ROLE_SET = new Set(['auto', 'gm', 'player']);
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

/** 读取 .env（缺失不报错），返回白名单键与密钥存在标记（绝不返回值） */
export function loadBridgeSettings(envPath) {
  const fileValues = existsSync(envPath) ? parseEnvText(readFileSync(envPath, 'utf8')) : {};
  const values = {};
  for (const key of ALLOWED_SETTING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(fileValues, key)) values[key] = fileValues[key];
    else if (process.env[key] !== undefined && process.env[key] !== '') values[key] = String(process.env[key]);
    else if (key === 'FVTT_HEADLESS_USER' && (fileValues.FVTT_PLAYER_USER || process.env.FVTT_PLAYER_USER)) {
      values[key] = String(fileValues.FVTT_PLAYER_USER || process.env.FVTT_PLAYER_USER);
    } else values[key] = String(DEFAULT_SETTINGS[key] ?? '');
  }
  const hasToken = Boolean((fileValues.FVTT_BRIDGE_TOKEN || process.env.FVTT_BRIDGE_TOKEN || '').trim());
  const hasPlayerPassword = Boolean((fileValues.FVTT_PLAYER_PASSWORD || process.env.FVTT_PLAYER_PASSWORD || '').trim());
  return { envPath, values, hasToken, hasPlayerPassword };
}

/** 仅供 Hub 内部拉起无头登录进程时读取密码（绝不经 HTTP/MCP 对外回传） */
export function readHeadlessPassword(envPath) {
  const fileValues = existsSync(envPath) ? parseEnvText(readFileSync(envPath, 'utf8')) : {};
  if (Object.prototype.hasOwnProperty.call(fileValues, 'FVTT_PLAYER_PASSWORD')) {
    return String(fileValues.FVTT_PLAYER_PASSWORD || '');
  }
  return String(process.env.FVTT_PLAYER_PASSWORD || '');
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
  if (BOOL_KEYS.has(key)) {
    const s = val.trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'yes' || s === 'on') return 'true';
    if (s === 'false' || s === '0' || s === 'no' || s === 'off' || s === '') return 'false';
    throw settingError('INVALID_SETTING_VALUE', key + ' 只能是 true/false');
  }
  if (key === 'FVTT_HEADLESS_ROLE') {
    const s = val.trim().toLowerCase() || 'auto';
    if (!HEADLESS_ROLE_SET.has(s)) {
      throw settingError('INVALID_SETTING_VALUE', 'FVTT_HEADLESS_ROLE 只能是 auto/gm/player');
    }
    return s;
  }
  if (key === 'FVTT_HEADLESS_IDLE_SEC') {
    const s = val.trim();
    if (!s) return '0';
    if (!/^\d+$/.test(s)) throw settingError('INVALID_SETTING_VALUE', 'FVTT_HEADLESS_IDLE_SEC 必须是 0..86400 的整数秒');
    const n = Number(s);
    if (!Number.isInteger(n) || n < 0 || n > 86400) {
      throw settingError('INVALID_SETTING_VALUE', 'FVTT_HEADLESS_IDLE_SEC 必须是 0..86400 的整数秒');
    }
    return String(n);
  }
  if (key === 'FVTT_URL') {
    const s = val.trim().replace(/\/+$/, '');
    if (!s) return '';
    let u;
    try { u = new URL(s); } catch {
      throw settingError('INVALID_SETTING_VALUE', 'FVTT_URL 必须是合法的 http:// 或 https:// URL');
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw settingError('INVALID_SETTING_VALUE', 'FVTT_URL 仅支持 http:// 或 https:// 协议');
    }
    return s;
  }
  return val.replace(/[\r\n]+/g, '').trim();
}

/** 原位更新 .env（保留注释与未托管键/密钥），同步 process.env，返回最新设置（绝不含明文密码） */
export function saveBridgeSettings(envPath, patch = {}, opts = {}) {
  const updates = {};
  for (const [key, raw] of Object.entries(patch || {})) {
    if (!ALLOWED_SET.has(key)) continue;
    updates[key] = normalizeSetting(key, raw);
  }
  if (opts?.clearPlayerPassword === true) {
    updates.FVTT_PLAYER_PASSWORD = '';
  } else if (typeof opts?.playerPassword === 'string' && opts.playerPassword.length > 0) {
    updates.FVTT_PLAYER_PASSWORD = opts.playerPassword.replace(/[\r\n]+/g, '');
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
