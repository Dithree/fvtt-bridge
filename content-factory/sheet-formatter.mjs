/**
 * 中文简洁美观的角色卡 / 怪物卡 Markdown 总结渲染器（适合发 QQ 群或审阅）。
 */
function fmtMod(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '?';
  const v = Number(n);
  return v >= 0 ? `+${v}` : String(v);
}

export function formatActorSummaryMarkdown(summary = {}) {
  const lines = [];
  const typeTag = summary.type === 'character'
    ? (summary.level ? `PC · ${summary.level}级` : 'PC')
    : (summary.cr !== undefined && summary.cr !== null ? `NPC · CR ${summary.cr}` : String(summary.type || 'Actor'));

  lines.push(`### ${summary.name || '未命名角色'}（${typeTag}）`);

  const vitals = [];
  if (summary.hp) {
    const temp = summary.hp.temp ? ` (+${summary.hp.temp}临时)` : '';
    vitals.push(`**HP** ${summary.hp.value ?? '?'}/${summary.hp.max ?? '?'}${temp}`);
  }
  if (summary.ac !== undefined && summary.ac !== null) {
    vitals.push(`**AC** ${summary.ac}`);
  }
  if (summary.speed) {
    vitals.push(`**速度** ${summary.speed}`);
  }
  if (summary.prof !== undefined && summary.prof !== null) {
    vitals.push(`**熟练** ${fmtMod(summary.prof)}`);
  }
  if (vitals.length > 0) lines.push(vitals.join(' | '));

  if (summary.abilities && typeof summary.abilities === 'object') {
    const labels = { str: '力量', dex: '敏捷', con: '体质', int: '智力', wis: '感知', cha: '魅力' };
    const parts = [];
    for (const [k, label] of Object.entries(labels)) {
      const ab = summary.abilities[k];
      if (!ab) continue;
      parts.push(`${label} ${ab.value ?? '?'}(${fmtMod(ab.mod)}/豁免${fmtMod(ab.save)})`);
    }
    if (parts.length > 0) {
      lines.push('');
      lines.push(`**属性与豁免**：${parts.join(' · ')}`);
    }
  }

  if (summary.slots && typeof summary.slots === 'object') {
    const slotParts = Object.entries(summary.slots)
      .filter(([, s]) => s && (s.max > 0 || s.value > 0))
      .map(([lvl, s]) => `${lvl}环 ${s.value ?? 0}/${s.max ?? 0}`);
    if (slotParts.length > 0) {
      lines.push(`**法术位**：${slotParts.join(' | ')}`);
    }
  }

  if (Array.isArray(summary.effects) && summary.effects.length > 0) {
    lines.push(`**当前效果**：${summary.effects.map((e) => (typeof e === 'string' ? e : e.name)).filter(Boolean).join('、')}`);
  }

  if (Array.isArray(summary.actions) && summary.actions.length > 0) {
    lines.push('');
    lines.push('**主要动作与特性**：');
    for (const a of summary.actions.slice(0, 15)) {
      if (typeof a === 'string') {
        lines.push(`- ${a}`);
      } else {
        const meta = [a.type, a.uses].filter(Boolean).join(' · ');
        lines.push(`- **${a.name}**${meta ? `（${meta}）` : ''}${a.note ? `：${a.note}` : ''}`);
      }
    }
  }

  if (Array.isArray(summary.spells) && summary.spells.length > 0) {
    lines.push('');
    lines.push(`**法术列表**：${summary.spells.slice(0, 20).map((s) => (typeof s === 'string' ? s : s.name)).filter(Boolean).join('、')}`);
  }

  return lines.join('\n');
}
