/**
 * 角色卡 / 怪物卡摘要提取与 Markdown 渲染（纯函数导出，无顶层 Foundry/DOM 依赖）。
 * 严格遵循 dnd5e 5.3.3 实证：abilities[k].save 可能是对象 { value, roll }，绝不把 Number(null) 当 0！
 */
function asFiniteNum(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function fmtMod(n) {
  const v = asFiniteNum(n);
  if (v === null) return '?';
  return v >= 0 ? `+${v}` : String(v);
}

/**
 * 提取法术准备状态（兼容 dnd5e 5.3.3 的 system.prepared / system.method 及旧版 preparation）。
 * 戏法（0 环）、atwill/innate/always 模式均视为可直接施放；角色卡有环法术缺失字段时保守判未准备。
 */
export function getSpellPrepInfo(item, actorType = 'character') {
  const level = asFiniteNum(item?.system?.level) ?? 0;
  if (level === 0) return { prepared: true, prepState: 'cantrip', method: 'cantrip' };
  const method = String(item?.system?.method ?? item?.system?.preparation?.mode ?? '').trim().toLowerCase();
  if (method === 'atwill' || method === 'innate' || method === 'always') {
    return { prepared: true, prepState: method, method };
  }
  const rawPrep = item?.system?.prepared;
  if (rawPrep === 2) return { prepared: true, prepState: 'always', method: method || 'spell' };
  if (rawPrep === 1 || rawPrep === true) return { prepared: true, prepState: 'prepared', method: method || 'spell' };
  if (rawPrep === 0 || rawPrep === false) return { prepared: false, prepState: 'unprepared', method: method || 'spell' };
  if (typeof item?.system?.preparation?.prepared === 'boolean') {
    return {
      prepared: item.system.preparation.prepared,
      prepState: item.system.preparation.prepared ? 'prepared' : 'unprepared',
      method: method || 'spell',
    };
  }
  if (actorType === 'character') {
    return { prepared: false, prepState: 'unprepared', method: method || 'spell' };
  }
  return { prepared: true, prepState: 'npc', method: method || 'spell' };
}

/** 从 Actor 文档或纯 JSON 对象提取精简摘要（支持三级豁免回退，永不把 null 当 0） */
export function buildActorSummaryObject(actor) {
  const sys = actor?.system || {};
  const prof = asFiniteNum(sys.attributes?.prof);
  const abilities = {};

  for (const k of ['str', 'dex', 'con', 'int', 'wis', 'cha']) {
    const ab = sys.abilities?.[k] || {};
    const value = asFiniteNum(ab.value);
    const mod = asFiniteNum(ab.mod) ?? (value !== null ? Math.floor((value - 10) / 2) : null);

    // 三级豁免回退：① save.value / save ② mod + prof * proficient ③ mod
    let save = null;
    if (typeof ab.save === 'object' && ab.save !== null) {
      save = asFiniteNum(ab.save.value);
    } else {
      save = asFiniteNum(ab.save);
    }
    if (save === null && mod !== null) {
      const saveProf = asFiniteNum(ab.proficient) ?? 0;
      save = prof !== null ? mod + Math.round(prof * saveProf) : mod;
    }

    abilities[k] = { value, mod, save };
  }

  const slots = {};
  const spellsSys = sys.spells || {};
  for (let i = 1; i <= 9; i += 1) {
    const slot = spellsSys[`spell${i}`];
    if (slot && (asFiniteNum(slot.max) > 0 || asFiniteNum(slot.value) > 0)) {
      slots[String(i)] = {
        value: asFiniteNum(slot.value) ?? 0,
        max: asFiniteNum(slot.max) ?? 0,
      };
    }
  }

  const rawItems = actor?.items?.values ? Array.from(actor.items.values()) : (Array.isArray(actor?.items) ? actor.items : []);
  const actorType = actor?.type || 'character';
  const actions = [];
  const spells = [];
  const classes = [];
  const subclasses = [];
  let race = null;
  let background = null;
  for (const it of rawItems) {
    if (it.type === 'spell') {
      const prep = getSpellPrepInfo(it, actorType);
      spells.push({
        id: it.id || it._id,
        name: it.name,
        level: asFiniteNum(it.system?.level) ?? 0,
        prepared: prep.prepared,
        prepState: prep.prepState,
      });
    } else if (it.type === 'class') {
      classes.push({
        id: it.id || it._id,
        name: it.name,
        identifier: it.system?.identifier || '',
        levels: asFiniteNum(it.system?.levels) ?? 1,
      });
    } else if (it.type === 'subclass') {
      subclasses.push({
        id: it.id || it._id,
        name: it.name,
        identifier: it.system?.identifier || '',
        classIdentifier: it.system?.classIdentifier || '',
      });
    } else if (it.type === 'race' && !race) {
      race = it.name || null;
    } else if (it.type === 'background' && !background) {
      background = it.name || null;
    } else if (['weapon', 'feat', 'consumable'].includes(it.type)) {
      const maxUses = asFiniteNum(it.system?.uses?.max);
      const spent = asFiniteNum(it.system?.uses?.spent) ?? 0;
      actions.push({
        id: it.id || it._id,
        name: it.name,
        type: it.type,
        uses: maxUses ? `${maxUses - spent}/${maxUses}` : '',
      });
    }
  }
  if (!race) race = sys.details?.race?.name || (typeof sys.details?.race === 'string' ? sys.details.race : null) || null;
  if (!background) background = sys.details?.background?.name || (typeof sys.details?.background === 'string' ? sys.details.background : null) || null;

  const rawEffects = actor?.effects?.values ? Array.from(actor.effects.values()) : (Array.isArray(actor?.effects) ? actor.effects : []);
  const effects = rawEffects
    .filter((e) => !e.disabled)
    .map((e) => ({ id: e.id || e._id, name: e.name }));

  const movement = sys.attributes?.movement || {};
  const speedParts = [];
  if (movement.walk) speedParts.push(`${movement.walk}${movement.units || 'ft'}`);
  if (movement.fly) speedParts.push(`飞行${movement.fly}`);
  if (movement.swim) speedParts.push(`游泳${movement.swim}`);
  if (movement.climb) speedParts.push(`攀爬${movement.climb}`);

  const bioHtml = String(sys.details?.biography?.value ?? '');
  const bioPlain = bioHtml
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1500);

  return {
    id: actor?.id || actor?._id || null,
    uuid: actor?.uuid || null,
    name: actor?.name || '未命名角色',
    type: actor?.type || 'character',
    level: asFiniteNum(sys.details?.level),
    cr: asFiniteNum(sys.details?.cr),
    ac: asFiniteNum(sys.attributes?.ac?.value ?? sys.attributes?.ac?.flat),
    hp: {
      value: asFiniteNum(sys.attributes?.hp?.value),
      max: asFiniteNum(sys.attributes?.hp?.max),
      temp: asFiniteNum(sys.attributes?.hp?.temp) ?? 0,
    },
    prof,
    speed: speedParts.join(' / '),
    abilities,
    slots,
    effects,
    classes,
    subclasses,
    race,
    background,
    actions,
    spells,
    itemCount: rawItems.length,
    ...(bioPlain ? { biography: bioPlain } : {}),
  };
}

/** 渲染为适合发 QQ 群或审阅的中文 Markdown 卡片 */
export function formatActorSummaryMarkdown(summary = {}) {
  const lines = [];
  const typeTag = summary.type === 'character'
    ? (summary.level !== null && summary.level !== undefined ? `PC · ${summary.level}级` : 'PC')
    : (summary.cr !== null && summary.cr !== undefined ? `NPC · CR ${summary.cr}` : String(summary.type || 'Actor'));

  lines.push(`### ${summary.name || '未命名角色'}（${typeTag}）`);

  const identity = [];
  if (Array.isArray(summary.classes) && summary.classes.length > 0) {
    const clsTxt = summary.classes.map((c) => `${c.name}${c.levels ? ` ${c.levels}级` : ''}`).join(' / ');
    const subTxt = Array.isArray(summary.subclasses) && summary.subclasses.length > 0
      ? `（${summary.subclasses.map((s) => s.name).filter(Boolean).join(' / ')}）`
      : '';
    identity.push(`**职业与子职**：${clsTxt}${subTxt}`);
  } else if (Array.isArray(summary.subclasses) && summary.subclasses.length > 0) {
    identity.push(`**子职**：${summary.subclasses.map((s) => s.name).filter(Boolean).join(' / ')}`);
  }
  if (summary.race) identity.push(`**种族**：${summary.race}`);
  if (summary.background) identity.push(`**背景**：${summary.background}`);
  if (identity.length > 0) lines.push(identity.join(' | '));

  const vitals = [];
  if (summary.hp) {
    const temp = summary.hp.temp ? ` (+${summary.hp.temp}临时)` : '';
    vitals.push(`**HP** ${summary.hp.value ?? '?'}/${summary.hp.max ?? '?'}${temp}`);
  }
  if (summary.ac !== null && summary.ac !== undefined) vitals.push(`**AC** ${summary.ac}`);
  if (summary.speed) vitals.push(`**速度** ${summary.speed}`);
  if (summary.prof !== null && summary.prof !== undefined) vitals.push(`**熟练** ${fmtMod(summary.prof)}`);
  if (vitals.length > 0) lines.push(vitals.join(' | '));

  if (summary.abilities) {
    const labels = { str: '力量', dex: '敏捷', con: '体质', int: '智力', wis: '感知', cha: '魅力' };
    const parts = [];
    for (const [k, label] of Object.entries(labels)) {
      const ab = summary.abilities[k];
      if (!ab) continue;
      parts.push(`${label} ${ab.value ?? '?'}(${fmtMod(ab.mod)}/豁免${fmtMod(ab.save)})`);
    }
    if (parts.length > 0) lines.push('', `**属性与豁免**：${parts.join(' · ')}`);
  }

  if (summary.slots) {
    const slotParts = Object.entries(summary.slots)
      .filter(([, s]) => s && (s.max > 0 || s.value > 0))
      .map(([lvl, s]) => `${lvl}环 ${s.value ?? 0}/${s.max ?? 0}`);
    if (slotParts.length > 0) lines.push(`**法术位**：${slotParts.join(' | ')}`);
  }

  if (Array.isArray(summary.effects) && summary.effects.length > 0) {
    lines.push(`**当前效果**：${summary.effects.map((e) => (typeof e === 'string' ? e : e.name)).filter(Boolean).join('、')}`);
  }

  if (Array.isArray(summary.actions) && summary.actions.length > 0) {
    lines.push('', '**主要动作与特性**：');
    for (const a of summary.actions.slice(0, 15)) {
      if (typeof a === 'string') lines.push(`- ${a}`);
      else {
        const meta = [a.type, a.uses].filter(Boolean).join(' · ');
        lines.push(`- **${a.name}**${meta ? `（${meta}）` : ''}`);
      }
    }
  }

  if (Array.isArray(summary.spells) && summary.spells.length > 0) {
    lines.push('', `**法术列表**：${summary.spells.slice(0, 20).map((s) => (typeof s === 'string' ? s : s.name)).filter(Boolean).join('、')}`);
  }

  return lines.join('\n');
}

/** RPC 入口：document.export_summary */
export async function handleExportSummary(params = {}) {
  let actor = null;
  if (params.tokenId) {
    const scene = game.scenes?.active || globalThis.canvas?.scene;
    actor = globalThis.canvas?.tokens?.get?.(params.tokenId)?.actor || scene?.tokens?.get?.(params.tokenId)?.actor || null;
  }
  if (!actor && params.uuid) actor = await globalThis.fromUuid(params.uuid);
  if (!actor && params.actorId) actor = game.actors.get(params.actorId) || null;
  if (!actor && params.name) {
    const q = String(params.name).toLowerCase();
    actor = game.actors.find((a) => String(a.name || '').toLowerCase() === q)
      || game.actors.find((a) => String(a.name || '').toLowerCase().includes(q))
      || null;
  }
  if (!actor) {
    const err = new Error('找不到要导出的角色卡');
    err.code = 'NOT_FOUND';
    throw err;
  }
  const format = String(params.format || 'markdown');
  const summary = buildActorSummaryObject(actor);
  return {
    ok: true,
    format,
    summary,
    text: format === 'json' ? JSON.stringify(summary, null, 2) : formatActorSummaryMarkdown(summary),
  };
}
