/**
 * env-config.mjs — 统一单文件 .env 配置加载器（纯 Node ESM，零第三方依赖）。
 *
 * 所有开关、网关、密钥、桥接端口均集中在同一份 .env 中管理：
 * - 人设模板默认开启（PERSONA_ENABLED=true）
 * - 脑口分离默认开启（BRAIN_MOUTH_SPLIT_ENABLED=true）
 * - 静默守卫默认开启（SILENT_GATE_ENABLED=true）
 * - 战场截图默认开启（FVTT_SCREENSHOT_ENABLED=true）
 * - 多群隔离默认关闭（MULTI_GROUP_ISOLATION_ENABLED=false）
 * - 查书插件 / FVTT 插件 / 轻型战术子代理 / 静默守卫默认共用 LLM_API_BASE + LLM_API_KEY + LLM_MODEL，
 *   也支持分别用 FVTT_LLM_* / DND_LLM_* / TACTICAL_LLM_* / SILENT_GATE_* 单独覆写。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');

/** 解析 .env 文本为键值对象（支持单双引号与行尾注释） */
export function parseDotEnv(content) {
  const out = {};
  const lines = String(content || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1).replace(/\\n/g, '\n');
    } else {
      const hash = val.indexOf(' #');
      if (hash >= 0) val = val.slice(0, hash).trim();
    }
    out[key] = val;
  }
  return out;
}

function parseBool(raw, defaultValue) {
  if (raw === undefined || raw === null || raw === '') return defaultValue;
  const s = String(raw).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on', 'y'].includes(s)) return true;
  if (['0', 'false', 'no', 'off', 'n'].includes(s)) return false;
  return defaultValue;
}

function pickStr(env, keys, fallback = '') {
  for (const k of keys) {
    const v = env[k];
    if (v !== undefined && String(v).trim() !== '') return String(v).trim();
  }
  return fallback;
}

function parseList(raw, fallback = []) {
  if (!raw || !String(raw).trim()) return fallback;
  return String(raw).split(/[,，]/).map((s) => s.trim()).filter(Boolean);
}

/**
 * 加载统一配置。
 * 优先级：显式 envMap > process.env > 指定的 envPath / SHARED_ENV_PATH / 仓库根目录 .env > 默认值。
 */
export function loadUnifiedConfig({ envPath = '', envMap = null } = {}) {
  const fileVars = {};
  const candidates = [
    envPath,
    process.env.SHARED_ENV_PATH,
    resolve(REPO_ROOT, '.env'),
  ].filter(Boolean);

  let loadedFrom = null;
  for (const p of candidates) {
    if (existsSync(p)) {
      Object.assign(fileVars, parseDotEnv(readFileSync(p, 'utf8')));
      loadedFrom = p;
      break;
    }
  }

  const merged = { ...fileVars, ...(envMap || process.env) };

  const sharedLlm = {
    apiBase: pickStr(merged, ['LLM_API_BASE', 'OPENAI_BASE_URL'], ''),
    apiKey: pickStr(merged, ['LLM_API_KEY', 'OPENAI_API_KEY'], ''),
    model: pickStr(merged, ['LLM_MODEL', 'OPENAI_MODEL'], 'deepseek-chat'),
  };

  const fvttLlm = {
    apiBase: pickStr(merged, ['FVTT_LLM_API_BASE'], sharedLlm.apiBase),
    apiKey: pickStr(merged, ['FVTT_LLM_API_KEY'], sharedLlm.apiKey),
    model: pickStr(merged, ['FVTT_LLM_MODEL'], sharedLlm.model),
  };

  const tacticalLlm = {
    apiBase: pickStr(merged, ['TACTICAL_LLM_API_BASE'], fvttLlm.apiBase),
    apiKey: pickStr(merged, ['TACTICAL_LLM_API_KEY'], fvttLlm.apiKey),
    model: pickStr(merged, ['TACTICAL_LLM_MODEL'], fvttLlm.model),
  };

  const silentGateLlm = {
    apiBase: pickStr(merged, ['SILENT_GATE_API_BASE'], tacticalLlm.apiBase),
    apiKey: pickStr(merged, ['SILENT_GATE_API_KEY'], tacticalLlm.apiKey),
    model: pickStr(merged, ['SILENT_GATE_MODEL'], tacticalLlm.model),
  };

  const dndLlm = {
    apiBase: pickStr(merged, ['DND_LLM_API_BASE'], sharedLlm.apiBase),
    apiKey: pickStr(merged, ['DND_LLM_API_KEY'], sharedLlm.apiKey),
    model: pickStr(merged, ['DND_LLM_MODEL'], sharedLlm.model),
  };

  return {
    loadedFrom,
    persona: {
      enabled: parseBool(merged.PERSONA_ENABLED, true),
      name: pickStr(merged, ['PERSONA_NAME'], '跑团助手'),
      style: pickStr(merged, ['PERSONA_STYLE'], '自然、干脆、有画面感，不说空话套话'),
      file: pickStr(merged, ['PERSONA_FILE'], ''),
    },
    brainMouthSplit: {
      enabled: parseBool(merged.BRAIN_MOUTH_SPLIT_ENABLED, true),
    },
    multiGroupIsolation: {
      enabled: parseBool(merged.MULTI_GROUP_ISOLATION_ENABLED, false),
    },
    silentGate: {
      enabled: parseBool(merged.SILENT_GATE_ENABLED, true),
      prompt: pickStr(merged, ['SILENT_GATE_PROMPT'], ''),
      promptFile: pickStr(merged, ['SILENT_GATE_PROMPT_FILE'], ''),
      alwaysPassKeywords: parseList(
        merged.SILENT_GATE_ALWAYS_PASS_KEYWORDS,
        ['@', 'aipl', '轮到你', '先攻', '豁免', '检定', '回合'],
      ),
      wakeDelaySec: Number(pickStr(merged, ['SILENT_WAKE_DELAY_SEC'], '15')),
      wakeMaxWaitSec: Number(pickStr(merged, ['SILENT_WAKE_MAX_WAIT_SEC'], '120')),
      llm: silentGateLlm,
    },
    screenshot: {
      enabled: parseBool(merged.FVTT_SCREENSHOT_ENABLED, true),
      defaultMode: pickStr(merged, ['FVTT_SCREENSHOT_MODE'], 'combat'),
      sealdiceImageFormat: pickStr(merged, ['SEALDICE_IMAGE_FORMAT'], 'cq_url'),
    },
    combat: {
      mobRule: parseBool(merged.FVTT_MOB_RULE, false),
      tacticalSubagent: parseBool(merged.FVTT_TACTICAL_SUBAGENT, true),
      vanillaFallback: parseBool(merged.FVTT_VANILLA_FALLBACK, true),
    },
    llm: {
      shared: sharedLlm,
      fvtt: fvttLlm,
      tactical: tacticalLlm,
      silentGate: silentGateLlm,
      dnd: dndLlm,
    },
    fvtt: {
      host: pickStr(merged, ['FVTT_BRIDGE_HOST'], '127.0.0.1'),
      port: Number(pickStr(merged, ['FVTT_BRIDGE_PORT'], '30990')),
      token: pickStr(merged, ['FVTT_BRIDGE_TOKEN'], ''),
      world: pickStr(merged, ['FVTT_BOT_WORLD'], ''),
      role: pickStr(merged, ['FVTT_BOT_ROLE'], 'player'),
      actorId: pickStr(merged, ['FVTT_BOT_ACTOR_ID'], ''),
    },
    sealdice: {
      fvttBridgeHost: pickStr(merged, ['FVTT_SEALDICE_HOST'], '127.0.0.1'),
      fvttBridgePort: Number(pickStr(merged, ['FVTT_SEALDICE_PORT'], '8788')),
      dndBridgeUrl: pickStr(merged, ['DND_BRIDGE_URL'], 'http://127.0.0.1:8787'),
    },
  };
}
