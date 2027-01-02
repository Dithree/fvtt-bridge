/**
 * 通用怪物战术卡存储与跑团态常驻提示块生成器（零第三方依赖，平台无关）。
 * 按调用方传入的 tacticsDir 落盘为 `<monsterName>.md`，适合多群/多战役隔离。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function sanitizeMonsterFilename(name) {
  const cleaned = String(name ?? '')
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\.+$/g, '')
    .slice(0, 64);
  return cleaned || 'unnamed-monster';
}

export function tacticsDirOf(baseDir) {
  return join(baseDir, 'note', 'tactics');
}

function resolveDir(dir) {
  return String(dir || '').trim();
}

export function listTacticalCards(tacticsDir) {
  const dir = resolveDir(tacticsDir);
  if (!dir || !existsSync(dir)) return [];
  const out = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.md')) continue;
    try {
      const text = readFileSync(join(dir, file), 'utf8');
      out.push({ name: file.slice(0, -3), file, chars: text.length });
    } catch { /* ignore unreadable */ }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

export function readTacticalCard(tacticsDir, monsterName) {
  const dir = resolveDir(tacticsDir);
  if (!dir || !existsSync(dir)) return null;
  const exactName = sanitizeMonsterFilename(monsterName);
  const exactPath = join(dir, `${exactName}.md`);
  if (existsSync(exactPath)) {
    return { name: exactName, content: readFileSync(exactPath, 'utf8') };
  }
  const needle = String(monsterName || '').trim().toLowerCase();
  if (!needle) return null;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.md')) continue;
    const base = file.slice(0, -3);
    if (base.toLowerCase().includes(needle) || needle.includes(base.toLowerCase())) {
      return { name: base, content: readFileSync(join(dir, file), 'utf8') };
    }
  }
  return null;
}

export function saveTacticalCard(tacticsDir, monsterName, content) {
  const dir = resolveDir(tacticsDir);
  if (!dir) throw new Error('缺少 tacticsDir 参数');
  mkdirSync(dir, { recursive: true });
  const safe = sanitizeMonsterFilename(monsterName);
  const trimmed = String(content ?? '').trim() + '\n';
  writeFileSync(join(dir, `${safe}.md`), trimmed, 'utf8');
  return { name: safe, file: `${safe}.md`, path: join(dir, `${safe}.md`), chars: trimmed.length };
}

export function deleteTacticalCard(tacticsDir, monsterName) {
  const dir = resolveDir(tacticsDir);
  if (!dir) return false;
  const safe = sanitizeMonsterFilename(monsterName);
  const p = join(dir, `${safe}.md`);
  if (!existsSync(p)) return false;
  unlinkSync(p);
  return true;
}

export function loadActiveTacticalCardsBlock(tacticsDir, activeNames = [], maxChars = 2400) {
  const dir = resolveDir(tacticsDir);
  if (!dir) return '';
  const all = listTacticalCards(dir);
  if (all.length === 0) return '';

  const needles = (Array.isArray(activeNames) ? activeNames : []).map((n) => String(n || '').trim().toLowerCase()).filter(Boolean);
  let picked = needles.length > 0
    ? all.filter((c) => {
      const cn = c.name.toLowerCase();
      return needles.some((nd) => nd.includes(cn) || cn.includes(nd));
    })
    : all;
  if (picked.length === 0) picked = all.slice(0, 4);

  const chunks = [];
  let used = 0;
  for (const c of picked) {
    const got = readTacticalCard(dir, c.name);
    if (!got) continue;
    const block = `### 战术卡：${got.name}\n${got.content.trim()}`;
    if (used + block.length > maxChars && chunks.length > 0) break;
    chunks.push(block.slice(0, Math.max(200, maxChars - used)));
    used += block.length + 2;
  }
  return chunks.join('\n\n');
}

/**
 * 通用跑团活跃态（TTRPG_ACTIVE）常驻提示块（平台无关，不含特定聊天软件函数名）。
 */
export function buildTtrpgResidentPrompt({
  tacticsDir = '',
  activeActorNames = [],
  legendaryState = null,
  extraRules = [],
} = {}) {
  const lines = [
    '【FVTT 跑团态常驻铁律（散团后自动移除）】',
    '1. **全战斗周期 IC 优先、严格保密数值**：只要处于战斗中，无论是主动行动还是受击/豁免/反应/倒地结算，正文先写无括号的跑团 RP（动作、画面与可见伤势）；除非玩家明确追问具体数字，不主动透露敌方/NPC 的剩余血量、最大血量、扣血数、AC、豁免 DC、加值与充能数。仅遇插件误判或需 DM 裁定时在末尾补一行简短 `（OOC：……）`。',
    '2. **逐单位实时播报**：同时控多只单位时，每行动完一只立刻播报，不攒完再统一汇报。',
    '3. **检定与状态核对**：动前先看上下文中的异常状态提醒（如中毒=攻击检定带劣势）；施放升环/固定环位法术前核对实际环位与射线数；法术准备采用软约束，优先施放已准备或自带法术，未准备法术仅在 DM 许可或未勾选准备栏时使用。',
    '4. **传奇动作（LA）纪律**：独立记点（不信 FVTT 内置计数），自己回合开始回满；仅在他方回合刚结束后触发。优先级：次数限制/控制或异常状态优先于纯伤害；目标对应豁免成功率 ≥ 70% 或免疫时降为最低优先级。',
    '5. **开战、移动与截图**：一键开战用 `combat_control(combatOp="start_all")`；贴近敌人移动用 `towardTokenId` + `stopDistanceFt: 5`（默认 `snapToGrid: true`）；移动端玩家想看战场时调用战场截图工具发图。',
    '6. **双端如真人（不自动复读）**：哪边频道找你说话就默认回哪边（外部聊天频道 vs FVTT 聊天框），仅在玩家明确要求跨端转发时再同步发送。',
  ];

  if (Array.isArray(extraRules)) {
    for (const r of extraRules) {
      const s = String(r || '').trim();
      if (s) lines.push(s);
    }
  }

  if (legendaryState && legendaryState.max > 0) {
    lines.push(
      `【当前传奇动作追踪】${legendaryState.actorName}：剩余 ${legendaryState.remaining}/${legendaryState.max} 点（自己回合开始重置）。`,
    );
  }

  const tacticsBlock = loadActiveTacticalCardsBlock(tacticsDir, activeActorNames);
  if (tacticsBlock) {
    lines.push('【当前战役怪物战术卡（优先遵守）】', tacticsBlock);
  }

  return lines.join('\n');
}
