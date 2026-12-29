/**
 * dnd5e 5.3.3 内容制造工厂统一入口。
 */
import { AUTOMATION_TEMPLATES } from './builders/automation-templates.mjs';
import { buildItem } from './builders/item.mjs';
import { buildMonster } from './builders/monster.mjs';
import { buildPcSkeleton } from './builders/pc-skeleton.mjs';
import { buildOriginOrClass } from './builders/subclass-race.mjs';
import { deterministicId16, isValidId16, randomId16 } from './id-util.mjs';
import { createRefIndex, DEFAULT_TOOLKIT_ROOT } from './ref-index.mjs';
import { formatActorSummaryMarkdown } from './sheet-formatter.mjs';
import { validateDocument } from './validator.mjs';

const ITEM_KINDS = new Set(['spell', 'weapon', 'equipment', 'consumable', 'feat', 'loot']);
const ORIGIN_CLASS_KINDS = new Set(['subclass', 'class', 'race', 'background']);

export function createContentFactory(options = {}) {
  const refIndex = createRefIndex({ toolkitRoot: options.toolkitRoot || DEFAULT_TOOLKIT_ROOT });

  function buildDocument({ kind, spec = {}, autoFixIcons = true, strictIcons = false } = {}) {
    const k = String(kind || spec.type || 'feat').toLowerCase();
    let doc;
    if (k === 'monster' || k === 'npc') {
      doc = buildMonster(spec, autoFixIcons ? refIndex : null);
    } else if (k === 'pc' || k === 'character') {
      doc = buildPcSkeleton(spec, autoFixIcons ? refIndex : null);
    } else if (ORIGIN_CLASS_KINDS.has(k)) {
      doc = buildOriginOrClass(k, spec, autoFixIcons ? refIndex : null);
    } else if (ITEM_KINDS.has(k)) {
      doc = buildItem(k, spec, autoFixIcons ? refIndex : null);
    } else {
      throw new Error(`不支持的构建类型 kind="${kind}"`);
    }

    const validation = validateDocument(doc, { refIndex, strictIcons });
    return {
      ok: validation.valid,
      kind: k,
      document: doc,
      validation,
    };
  }

  return {
    refIndex,
    lookupReference: (args) => refIndex.lookupReference(args),
    resolveIcon: (queryOrPath, fallbackCategory) => refIndex.resolveIcon(queryOrPath, fallbackCategory),
    validateDocument: (doc, opts = {}) => validateDocument(doc, { refIndex, ...opts }),
    buildDocument,
    formatActorSummaryMarkdown,
    randomId16,
    deterministicId16,
    isValidId16,
  };
}

// 便捷默认单例导出（契约兼容）
const defaultFactory = createContentFactory();
export const lookupReference = (args) => defaultFactory.lookupReference(args);
export const resolveIcon = (queryOrPath, fallbackCategory) => defaultFactory.resolveIcon(queryOrPath, fallbackCategory);
export const buildDocument = (args) => defaultFactory.buildDocument(args);
export {
  AUTOMATION_TEMPLATES,
  validateDocument,
  formatActorSummaryMarkdown,
  randomId16,
  deterministicId16,
  isValidId16,
  createRefIndex,
  DEFAULT_TOOLKIT_ROOT,
};
