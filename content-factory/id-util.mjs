/**
 * Foundry VTT 16 位 [A-Za-z0-9] 文档 ID 工具。
 */
import { createHash, randomBytes } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const ID16_RE = /^[A-Za-z0-9]{16}$/;

/** 生成随机 16 位合法 ID */
export function randomId16() {
  const bytes = randomBytes(16);
  let out = '';
  for (let i = 0; i < 16; i += 1) {
    out += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return out;
}

/** 根据种子生成确定性 16 位合法 ID */
export function deterministicId16(seed) {
  const hash = createHash('sha256').update(String(seed)).digest();
  let out = '';
  for (let i = 0; i < 16; i += 1) {
    out += ALPHABET[hash[i] % ALPHABET.length];
  }
  return out;
}

/** 校验是否为合法的 16 位 [A-Za-z0-9] ID */
export function isValidId16(value) {
  return typeof value === 'string' && ID16_RE.test(value);
}
