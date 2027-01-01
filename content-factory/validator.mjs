/**
 * dnd5e 5.3.3 内容制造门禁校验器（9 项实证硬规则 + 红队自证）。
 * 兼容：单个 Actor/Item 文档、Compendium 导出包 JSON（含 metadata.id 检查）。
 */
import { isValidId16 } from './id-util.mjs';

const CHECK_TAGS = new Set([
  'p', 'div', 'span', 'strong', 'em', 'ul', 'ol', 'li',
  'table', 'thead', 'tbody', 'tr', 'td', 'th',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a', 'b', 'i', 'blockquote',
]);

const PC_FORBIDDEN_DERIVED_KEYS = ['mod', 'save', 'dc', 'saveBonus'];
const ABSOLUTE_UUID_RE = /^Compendium\.(world|[A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.(Item|Actor|Macro|JournalEntry|RollTable)\.([A-Za-z0-9]{16})$/;
const WORLD_DOC_UUID_RE = /^(Item|Actor|Macro|JournalEntry|RollTable)\.([A-Za-z0-9]{16})$/;

function toArrayEntries(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map((item, idx) => [String(item?._id ?? idx), item]);
  if (typeof val === 'object') return Object.entries(val);
  return [];
}

function checkHtmlBalance(html, path, errors) {
  if (typeof html !== 'string' || !html.includes('<')) return;
  const stack = [];
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const raw = m[0];
    const tag = m[1].toLowerCase();
    if (!CHECK_TAGS.has(tag)) continue;
    if (raw.endsWith('/>')) continue;
    const isClose = raw.startsWith('</');
    if (isClose) {
      if (stack.length === 0 || stack[stack.length - 1] !== tag) {
        errors.push({
          code: 'HTML_UNBALANCED',
          path,
          message: `HTML 闭合标签 </${tag}> 不匹配（栈顶: ${stack[stack.length - 1] || '空'}）`,
        });
        return;
      }
      stack.pop();
    } else {
      stack.push(tag);
    }
  }
  if (stack.length > 0) {
    errors.push({
      code: 'HTML_UNBALANCED',
      path,
      message: `HTML 标签未闭合: ${stack.map((t) => `<${t}>`).join(', ')}`,
    });
  }
}

const SCALE_VAR_HINTS = {
  monk: '1@scale.monk.martial-arts',
  rogue: '@scale.rogue.sneak-attack',
  bard: '1@scale.bard.bardic-inspiration',
  barbarian: '@scale.barbarian.rage-damage',
};

function checkFormulaForNullish(val, path, errors) {
  if (typeof val === 'string' && val.includes('??')) {
    errors.push({
      code: 'ROLL_NULLISH_OP',
      path,
      message: `Foundry Roll 公式不支持 "??" 运算符，请改用 max(0, ...): ${val}`,
    });
  }
}

function checkFormulaForScaleVar(val, path, errors) {
  if (typeof val !== 'string' || !val.includes('@scale.')) return;
  const re = /@scale\.([a-z0-9_-]+)\.die\b/gi;
  let m;
  while ((m = re.exec(val)) !== null) {
    const cls = m[1].toLowerCase();
    const suggestion = SCALE_VAR_HINTS[cls] || `1@scale.${cls}.<scaleIdentifier>`;
    errors.push({
      code: 'INVALID_SCALE_VAR',
      path,
      message: `dnd5e 5.3.3 的 ScaleValue 必须写三段路径 @scale.<classIdentifier>.<scaleIdentifier>（且骰子型需补前导 1），"${m[0]}" 缺少 scaleIdentifier 会解析为 0 或报错，请改为 "${suggestion}": ${val}`,
    });
  }
}

function isAuraItem(doc) {
  if (doc?.flags?.['fvtt-bridge']?.isAura === true) return true;
  if (doc?.flags?.auraeffects || doc?.system?.target?.template?.type === 'emanationNoTemplate') return true;
  const effects = Array.isArray(doc?.effects) ? doc.effects : [];
  for (const ef of effects) {
    if (ef?.flags?.auraeffects || ef?.flags?.ActiveAuras) return true;
  }
  return false;
}

function validateEffects(effects, basePath, errors, warnings, options) {
  const { isAura, activityEffectsCount, refIndex, strictIcons } = options;
  const seen = new Set();

  for (let i = 0; i < effects.length; i += 1) {
    const ef = effects[i];
    const ep = `${basePath}.effects[${i}]`;
    if (ef?._id !== undefined) {
      if (!isValidId16(ef._id)) {
        errors.push({ code: 'INVALID_ID', path: `${ep}._id`, message: `ActiveEffect _id 必须是 16 位 [A-Za-z0-9]: ${ef._id}` });
      } else if (seen.has(ef._id)) {
        errors.push({ code: 'DUPLICATE_ID', path: `${ep}._id`, message: `ActiveEffect _id 重复: ${ef._id}` });
      } else {
        seen.add(ef._id);
      }
    }

    if (ef?.img) checkIcon(ef.img, `${ep}.img`, refIndex, strictIcons, errors, warnings);

    // 规则 5: 光环法术铁律
    if (isAura) {
      if (ef.transfer === true) {
        errors.push({
          code: 'AURA_EFFECT_TRANSFER_TRUE',
          path: `${ep}.transfer`,
          message: '光环法术的 ActiveEffect.transfer 必须为 false（否则持有物品即常驻生效）',
        });
      }
      if (ef.flags?.dae?.selfTarget !== true) {
        errors.push({
          code: 'AURA_MISSING_SELF_TARGET',
          path: `${ep}.flags.dae.selfTarget`,
          message: '光环法术的 ActiveEffect 必须设置 flags.dae.selfTarget = true',
        });
      }
    }

    // 检查 changes 与 distanceFormula 里的 ?? 和 @item.
    const changes = Array.isArray(ef?.changes) ? ef.changes : [];
    for (let c = 0; c < changes.length; c += 1) {
      const ch = changes[c];
      const val = String(ch?.value ?? '');
      checkFormulaForNullish(val, `${ep}.changes[${c}].value`, errors);
      checkFormulaForScaleVar(val, `${ep}.changes[${c}].value`, errors);
      if (isAura && val.includes('@item.')) {
        errors.push({
          code: 'AURA_ITEM_VAR_FORBIDDEN',
          path: `${ep}.changes[${c}].value`,
          message: `光环效果转移到 Actor 后 @item.* 上下文为 null，会解析为 0，请改用宏写死数值: ${val}`,
        });
      }
    }

    const auraDist = ef?.flags?.auraeffects?.distanceFormula ?? ef?.flags?.auraeffects?.distance;
    if (typeof auraDist === 'string') {
      checkFormulaForNullish(auraDist, `${ep}.flags.auraeffects.distanceFormula`, errors);
      if (auraDist.includes('@item.')) {
        errors.push({
          code: 'AURA_ITEM_VAR_FORBIDDEN',
          path: `${ep}.flags.auraeffects.distanceFormula`,
          message: `auraeffects distanceFormula 禁止使用 @item.*（转移后解析为 0）: ${auraDist}`,
        });
      }
    }
    if (ef?.system?.distanceFormula !== undefined) {
      const df = String(ef.system.distanceFormula);
      checkFormulaForNullish(df, `${ep}.system.distanceFormula`, errors);
      if (df.includes('@item.')) {
        errors.push({
          code: 'AURA_ITEM_VAR_FORBIDDEN',
          path: `${ep}.system.distanceFormula`,
          message: `distanceFormula 禁止使用 @item.*（转移后解析为 0）: ${df}`,
        });
      }
    }
  }

  if (isAura && effects.length > 0 && activityEffectsCount === 0) {
    errors.push({
      code: 'AURA_EMPTY_ACTIVITY_EFFECTS',
      path: `${basePath}.system.activities`,
      message: '光环法术存在 ActiveEffect，但没有任何 activity.effects 关联它（效果永不施加）',
    });
  }
}

function checkIcon(img, path, refIndex, strictIcons, errors, warnings) {
  if (!img || !refIndex) return;
  if (!refIndex.isIconValid(img)) {
    const target = strictIcons ? errors : warnings;
    target.push({
      code: 'ICON_NOT_IN_POOL',
      path,
      message: `图标路径不在官方图标池内: ${img}`,
    });
  }
}

function validateItem(doc, basePath, errors, warnings, options) {
  const { refIndex, strictIcons, isWorldPack } = options;

  // 1. _id 合法性
  if (doc?._id !== undefined && !isValidId16(doc._id)) {
    errors.push({ code: 'INVALID_ID', path: `${basePath}._id`, message: `Item _id 必须是 16 位 [A-Za-z0-9]: ${doc._id}` });
  }

  // 7. 图标路径
  if (doc?.img) checkIcon(doc.img, `${basePath}.img`, refIndex, strictIcons, errors, warnings);

  // 8. HTML 标签配平
  checkHtmlBalance(doc?.system?.description?.value, `${basePath}.system.description.value`, errors);
  checkHtmlBalance(doc?.system?.description?.chat, `${basePath}.system.description.chat`, errors);

  // 5. 光环法术检查
  const isAura = isAuraItem(doc);
  if (isAura) {
    const tplType = doc?.system?.target?.template?.type;
    if (tplType === 'circle' || tplType !== 'emanationNoTemplate') {
      errors.push({
        code: 'AURA_BAD_TEMPLATE_TYPE',
        path: `${basePath}.system.target.template.type`,
        message: `光环法术 system.target.template.type 必须为 "emanationNoTemplate"（当前: ${tplType ?? '缺失'}）`,
      });
    }
  }

  // 检查 activities
  const actEntries = toArrayEntries(doc?.system?.activities);
  const actIds = new Set();
  let totalActEffects = 0;

  for (const [key, act] of actEntries) {
    const ap = `${basePath}.system.activities.${key}`;
    if (!act || typeof act !== 'object') continue;
    if (!isValidId16(act._id)) {
      errors.push({ code: 'INVALID_ID', path: `${ap}._id`, message: `Activity _id 必须是 16 位 [A-Za-z0-9]: ${act._id}` });
    } else {
      if (actIds.has(act._id)) {
        errors.push({ code: 'DUPLICATE_ID', path: `${ap}._id`, message: `Activity _id 重复: ${act._id}` });
      }
      actIds.add(act._id);
      if (!Array.isArray(doc.system.activities) && key !== act._id) {
        errors.push({
          code: 'ACTIVITY_KEY_MISMATCH',
          path: ap,
          message: `Activity 键名 "${key}" 与内部 _id "${act._id}" 不一致`,
        });
      }
    }

    // 3. consumption.targets[].target 禁写 Compendium UUID
    const targets = Array.isArray(act?.consumption?.targets) ? act.consumption.targets : [];
    for (let t = 0; t < targets.length; t += 1) {
      const tgt = String(targets[t]?.target ?? '');
      if (tgt.startsWith('Compendium.')) {
        errors.push({
          code: 'CONSUMPTION_COMPENDIUM_UUID',
          path: `${ap}.consumption.targets[${t}].target`,
          message: `consumption.targets[].target 不能写 Compendium UUID（dnd5e 只认角色身上条目 16 位 id）: ${tgt}`,
        });
      }
    }

    // 6. Roll 公式禁 ?? 与非法二段 @scale.<class>.die
    checkFormulaForNullish(act?.healing?.custom?.formula, `${ap}.healing.custom.formula`, errors);
    checkFormulaForScaleVar(act?.healing?.custom?.formula, `${ap}.healing.custom.formula`, errors);
    checkFormulaForNullish(act?.roll?.formula, `${ap}.roll.formula`, errors);
    checkFormulaForScaleVar(act?.roll?.formula, `${ap}.roll.formula`, errors);
    checkFormulaForNullish(act?.damage?.base?.custom?.formula, `${ap}.damage.base.custom.formula`, errors);
    checkFormulaForScaleVar(act?.damage?.base?.custom?.formula, `${ap}.damage.base.custom.formula`, errors);
    const parts = Array.isArray(act?.damage?.parts) ? act.damage.parts : [];
    for (let p = 0; p < parts.length; p += 1) {
      const part = parts[p];
      if (typeof part === 'string') {
        checkFormulaForNullish(part, `${ap}.damage.parts[${p}]`, errors);
        checkFormulaForScaleVar(part, `${ap}.damage.parts[${p}]`, errors);
      } else if (Array.isArray(part)) {
        checkFormulaForNullish(part[0], `${ap}.damage.parts[${p}][0]`, errors);
        checkFormulaForScaleVar(part[0], `${ap}.damage.parts[${p}][0]`, errors);
      } else if (part && typeof part === 'object') {
        checkFormulaForNullish(part.custom?.formula, `${ap}.damage.parts[${p}].custom.formula`, errors);
        checkFormulaForScaleVar(part.custom?.formula, `${ap}.damage.parts[${p}].custom.formula`, errors);
      }
    }

    if (Array.isArray(act?.effects)) totalActEffects += act.effects.length;
  }

  // 检查 effects
  const effects = Array.isArray(doc?.effects) ? doc.effects : [];
  validateEffects(effects, basePath, errors, warnings, {
    isAura,
    activityEffectsCount: totalActEffects,
    refIndex,
    strictIcons,
  });

  // 4. advancement 检查（ItemGrant UUID）
  const advEntries = toArrayEntries(doc?.system?.advancement);
  const advIds = new Set();
  for (const [key, adv] of advEntries) {
    const vp = `${basePath}.system.advancement.${key}`;
    if (!adv || typeof adv !== 'object') continue;
    if (!isValidId16(adv._id)) {
      errors.push({ code: 'INVALID_ID', path: `${vp}._id`, message: `Advancement _id 必须是 16 位 [A-Za-z0-9]: ${adv._id}` });
    } else {
      if (advIds.has(adv._id)) {
        errors.push({ code: 'DUPLICATE_ID', path: `${vp}._id`, message: `Advancement _id 重复: ${adv._id}` });
      }
      advIds.add(adv._id);
      if (!Array.isArray(doc.system.advancement) && key !== adv._id) {
        errors.push({
          code: 'ADVANCEMENT_KEY_MISMATCH',
          path: vp,
          message: `Advancement 键名 "${key}" 与内部 _id "${adv._id}" 不一致`,
        });
      }
    }

    if (adv.type === 'ItemGrant' || adv.type === 'ItemChoice') {
      const list = Array.isArray(adv?.configuration?.items)
        ? adv.configuration.items
        : Array.isArray(adv?.configuration?.pool)
          ? adv.configuration.pool
          : [];
      for (let idx = 0; idx < list.length; idx += 1) {
        const entry = list[idx];
        const uuid = typeof entry === 'string' ? entry : String(entry?.uuid || '');
        if (!uuid) continue;
        // 世界内私设子职/职业允许直接引用同世界的 Item.<16位id>；打包为合集包时仍强制绝对 Compendium.world.* UUID
        if (!isWorldPack && WORLD_DOC_UUID_RE.test(uuid)) continue;
        const m = uuid.match(ABSOLUTE_UUID_RE);
        if (!m) {
          errors.push({
            code: 'INVALID_ITEM_GRANT_UUID',
            path: `${vp}.configuration.items[${idx}].uuid`,
            message: `ItemGrant UUID 必须是绝对格式 Compendium.<package>.<pack>.<DocType>.<16位id>: ${uuid}`,
          });
        } else if (isWorldPack && m[1] !== 'world') {
          errors.push({
            code: 'WORLD_PACK_UUID_PREFIX',
            path: `${vp}.configuration.items[${idx}].uuid`,
            message: `世界合集包自引用 UUID 必须以 Compendium.world. 开头（当前: ${uuid}）`,
          });
        }
      }
    }
  }

  // 9. midi-qol 宏安全检查
  const onUse = String(doc?.flags?.['midi-qol']?.onUseMacroName || '');
  if (onUse) {
    const directives = onUse.split(',').map((s) => s.trim()).filter(Boolean);
    for (const d of directives) {
      const m = d.match(/^\[([^\]]+)\]\s*(.+)$/);
      if (!m) continue;
      const pass = m[1].trim();
      const targetMacro = m[2].trim();
      if (targetMacro !== 'ActivityMacro' && targetMacro !== 'ItemMacro' && !targetMacro.startsWith('function.')) {
        warnings.push({
          code: 'MIDI_EXTERNAL_WORLD_MACRO',
          path: `${basePath}.flags.midi-qol.onUseMacroName`,
          message: `建议优先使用 ActivityMacro + macroData.command 内联源码，避免引用外部世界宏 "${targetMacro}" 弹窗报错`,
        });
      }
      if (pass === 'all') {
        const hasGuard = actEntries.some(([, act]) => {
          const cmd = String(act?.macroData?.command || '');
          return /if\s*\([^)]*(item|name|pass|macroPass)/i.test(cmd);
        });
        if (!hasGuard) {
          errors.push({
            code: 'MIDI_ALL_PASS_NO_GUARD',
            path: `${basePath}.flags.midi-qol.onUseMacroName`,
            message: 'onUseMacroName 挂在 [all] 时，macroData.command 必须包含条目名/pass 守卫逻辑，防止误触发其他条目',
          });
        }
      }
    }
  }
}

function validateActor(doc, basePath, errors, warnings, options) {
  const { refIndex, strictIcons } = options;

  if (doc?._id !== undefined && !isValidId16(doc._id)) {
    errors.push({ code: 'INVALID_ID', path: `${basePath}._id`, message: `Actor _id 必须是 16 位 [A-Za-z0-9]: ${doc._id}` });
  }
  if (doc?.img) checkIcon(doc.img, `${basePath}.img`, refIndex, strictIcons, errors, warnings);

  checkHtmlBalance(doc?.system?.details?.biography?.value, `${basePath}.system.details.biography.value`, errors);

  // 2. PC（character）禁止伪造派生值
  if (doc?.type === 'character') {
    const abilities = doc?.system?.abilities || {};
    for (const [ab, abObj] of Object.entries(abilities)) {
      if (!abObj || typeof abObj !== 'object') continue;
      for (const bad of PC_FORBIDDEN_DERIVED_KEYS) {
        if (abObj[bad] !== undefined) {
          errors.push({
            code: 'PC_DERIVED_VALUE_FORBIDDEN',
            path: `${basePath}.system.abilities.${ab}.${bad}`,
            message: `PC 禁止手写派生值 abilities.${ab}.${bad}（只允许写 value，由 dnd5e 系统自动派生）`,
          });
        }
      }
    }
    const skills = doc?.system?.skills || {};
    for (const [sk, skObj] of Object.entries(skills)) {
      if (skObj && typeof skObj === 'object' && skObj.total !== undefined) {
        errors.push({
          code: 'PC_DERIVED_VALUE_FORBIDDEN',
          path: `${basePath}.system.skills.${sk}.total`,
          message: `PC 禁止手写派生值 skills.${sk}.total`,
        });
      }
    }
    if (doc?.system?.attributes?.prof !== undefined) {
      errors.push({
        code: 'PC_DERIVED_VALUE_FORBIDDEN',
        path: `${basePath}.system.attributes.prof`,
        message: 'PC 禁止手写派生值 attributes.prof',
      });
    }
    if (doc?.system?.attributes?.spell?.dc !== undefined) {
      errors.push({
        code: 'PC_DERIVED_VALUE_FORBIDDEN',
        path: `${basePath}.system.attributes.spell.dc`,
        message: 'PC 禁止手写派生值 attributes.spell.dc',
      });
    }
  }

  // 检查嵌入 items 的 _id 唯一性与各自规则
  const items = Array.isArray(doc?.items) ? doc.items : [];
  const seenItemIds = new Set();
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    if (it?._id !== undefined) {
      if (seenItemIds.has(it._id)) {
        errors.push({ code: 'DUPLICATE_ID', path: `${basePath}.items[${i}]._id`, message: `嵌入 Item _id 重复: ${it._id}` });
      }
      seenItemIds.add(it._id);
    }
    validateItem(it, `${basePath}.items[${i}]`, errors, warnings, options);
  }

  // Actor 顶层 effects
  if (Array.isArray(doc?.effects)) {
    validateEffects(doc.effects, basePath, errors, warnings, {
      isAura: false,
      activityEffectsCount: 0,
      refIndex,
      strictIcons,
    });
  }
}

export function validateDocument(doc, options = {}) {
  const errors = [];
  const warnings = [];
  const strictIcons = Boolean(options.strictIcons);
  const refIndex = options.refIndex || null;

  if (!doc || typeof doc !== 'object') {
    return {
      valid: false,
      errors: [{ code: 'INVALID_DOCUMENT', path: '$', message: '文档必须是对象' }],
      warnings: [],
      checksRun: 1,
    };
  }

  // 识别是否为 Compendium 导出包 JSON
  if (doc.metadata && typeof doc.metadata === 'object' && (Array.isArray(doc.items) || Array.isArray(doc.actors))) {
    const pkgType = doc.metadata.packageType || (String(doc.metadata.packageName || '') === 'world' ? 'world' : '');
    const isWorldPack = pkgType === 'world' || String(doc.metadata.packageName || '') === 'world';
    const metaId = String(doc.metadata.id || '');
    if (isWorldPack && !metaId.startsWith('world.')) {
      errors.push({
        code: 'WORLD_PACK_METADATA_ID',
        path: 'metadata.id',
        message: `World Compendium 的 metadata.id 必须以 "world." 开头（当前: "${metaId}"）`,
      });
    }

    const opts = { refIndex, strictIcons, isWorldPack };
    if (Array.isArray(doc.items)) {
      const seen = new Set();
      doc.items.forEach((it, i) => {
        if (it?._id && seen.has(it._id)) {
          errors.push({ code: 'DUPLICATE_ID', path: `items[${i}]._id`, message: `合集包内 Item _id 重复: ${it._id}` });
        }
        if (it?._id) seen.add(it._id);
        validateItem(it, `items[${i}]`, errors, warnings, opts);
      });
    }
    if (Array.isArray(doc.actors)) {
      const seen = new Set();
      doc.actors.forEach((ac, i) => {
        if (ac?._id && seen.has(ac._id)) {
          errors.push({ code: 'DUPLICATE_ID', path: `actors[${i}]._id`, message: `合集包内 Actor _id 重复: ${ac._id}` });
        }
        if (ac?._id) seen.add(ac._id);
        validateActor(ac, `actors[${i}]`, errors, warnings, opts);
      });
    }
    return { valid: errors.length === 0, errors, warnings, checksRun: 9 };
  }

  const isWorldPack = Boolean(options.isWorldPack);
  const actorTypes = new Set(['character', 'npc', 'group', 'vehicle']);
  if (actorTypes.has(doc.type) || Array.isArray(doc.items)) {
    validateActor(doc, '$', errors, warnings, { refIndex, strictIcons, isWorldPack });
  } else {
    validateItem(doc, '$', errors, warnings, { refIndex, strictIcons, isWorldPack });
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    checksRun: 9,
  };
}
