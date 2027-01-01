/**
 * 本机 FVTT 参考资料索引（官方源包 YAML 5.3.3 / 官方图标池 TSV / 金标准样例 / 自动化成品）。
 * 采用惰性加载 + 仅在命中后按需读文件正文，避免启动期吞入 56MB 全量 YAML。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE_REF = dirname(fileURLToPath(import.meta.url));
export const BUNDLED_ICONS_TSV = join(HERE_REF, 'data', 'icons-pool.tsv');
export const DEFAULT_TOOLKIT_ROOT = '';

const BUILTIN_ICON_PREFIXES = [
  'icons/svg/',
  'systems/dnd5e/icons/svg/',
];

const FALLBACK_ICONS = {
  monster: 'icons/svg/mystery-man.svg',
  npc: 'icons/svg/mystery-man.svg',
  character: 'systems/dnd5e/icons/svg/actors/character.svg',
  pc: 'systems/dnd5e/icons/svg/actors/character.svg',
  spell: 'icons/magic/light/explosion-star-glow-blue-purple.webp',
  weapon: 'icons/skills/melee/hand-grip-sword-orange.webp',
  equipment: 'icons/equipment/chest/breastplate-layered-steel.webp',
  consumable: 'icons/consumables/potions/bottle-round-corked-green.webp',
  feat: 'icons/svg/upgrade.svg',
  loot: 'icons/containers/chest/chest-simple-box-gold-brown.webp',
  subclass: 'systems/dnd5e/icons/svg/items/subclass.svg',
  class: 'systems/dnd5e/icons/svg/items/class.svg',
  race: 'systems/dnd5e/icons/svg/items/race.svg',
  background: 'systems/dnd5e/icons/svg/items/background.svg',
  default: 'icons/svg/item-bag.svg',
};

function walkFiles(dir, exts, out = []) {
  if (!existsSync(dir)) return out;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (ent.isFile()) {
      const ext = extname(ent.name).toLowerCase();
      if (!exts || exts.has(ext)) out.push(full);
    }
  }
  return out;
}

function parseYamlHeader(text) {
  const nameMatch = text.match(/^name:\s*(.+)$/m);
  const typeMatch = text.match(/^type:\s*(.+)$/m);
  const idMatch = text.match(/^_id:\s*(.+)$/m);
  const imgMatch = text.match(/^img:\s*(.+)$/m);
  const clean = (s) => (s ? s.trim().replace(/^['"]|['"]$/g, '') : '');
  return {
    name: clean(nameMatch?.[1]),
    type: clean(typeMatch?.[1]),
    _id: clean(idMatch?.[1]),
    img: clean(imgMatch?.[1]),
  };
}

function scoreMatch(haystack, tokens, fullQuery) {
  const low = haystack.toLowerCase();
  if (!fullQuery) return 1;
  if (low === fullQuery) return 100;
  let score = 0;
  if (low.includes(fullQuery)) score += 40;
  for (const t of tokens) {
    if (low.includes(t)) score += 10;
  }
  return score;
}

const BUNDLED_MANUAL_DIR = join(HERE_REF, '..', 'host-plugins', 'shared', 'skills', 'fvtt-gm-forge', 'references');
const BUNDLED_MANUAL_FILES = [
  { file: 'dnd5e-533-schemas.md', category: 'official_yaml' },
  { file: 'automation-recipes.md', category: 'automation' },
  { file: 'book-and-compendium-pipeline.md', category: 'official_yaml' },
];

/** 索引仓库内置参考手册（按 ## 二级标题切片） */
function indexBundledManuals(docs) {
  for (const m of BUNDLED_MANUAL_FILES) {
    const full = join(BUNDLED_MANUAL_DIR, m.file);
    if (!existsSync(full)) continue;
    let raw = '';
    try { raw = readFileSync(full, 'utf8'); } catch { continue; }
    const startsWithH2 = /^## /m.test(raw) && raw.trimStart().startsWith('## ');
    const parts = raw.split(/^## /m).filter(Boolean);
    const chunks = parts.length > 1 ? parts : [raw];
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      const sectionText = ((parts.length > 1 && (i > 0 || startsWithH2)) ? '## ' : '') + String(chunk).trim();
      const firstLine = String(chunk.split(/\r?\n/)[0] || '').trim();
      docs.push({
        category: m.category,
        pack: 'dnd5e-manual',
        name: parts.length > 1 ? (firstLine.slice(0, 120) || m.file) : m.file,
        filePath: full,
        relPath: m.file + '#' + (i + 1),
        searchText: sectionText.toLowerCase(),
        sectionText,
      });
    }
  }
}

export function createRefIndex({ toolkitRoot = process.env.FVTT_TOOLKIT_ROOT || DEFAULT_TOOLKIT_ROOT } = {}) {
  const requestedExternalRoot = String(toolkitRoot || '').trim();
  function existingExternalRoot() {
    return requestedExternalRoot && existsSync(requestedExternalRoot) ? requestedExternalRoot : '';
  }
  function resolvedToolkitRoot() {
    const ext = existingExternalRoot();
    return ext || 'bundled';
  }
  let initialized = false;
  let available = false;
  /** @type {Set<string>} */
  const iconSet = new Set();
  /** @type {Array<{ path: string, label: string, labelLower: string }>} */
  const iconList = [];
  /** @type {Array<{ category: string, pack: string, name: string, filePath: string, relPath: string, searchText: string }>} */
  const docs = [];

  function loadIconsTsv(tsvPath) {
    if (!tsvPath || !existsSync(tsvPath)) return;
    const lines = readFileSync(tsvPath, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      if (!raw) continue;
      const tab = raw.indexOf('\t');
      const p = (tab >= 0 ? raw.slice(0, tab) : raw).trim();
      const label = (tab >= 0 ? raw.slice(tab + 1) : basename(p)).trim();
      if (!p || iconSet.has(p)) continue;
      iconSet.add(p);
      iconList.push({ path: p, label, labelLower: `${label} ${p}`.toLowerCase() });
    }
  }

  function ensureLoaded() {
    if (initialized) return;
    initialized = true;
    // 1. 优先加载仓库内置官方图标池（云端或无工具包环境也能离线查图标）
    loadIconsTsv(BUNDLED_ICONS_TSV);
    indexBundledManuals(docs);
    available = existingExternalRoot() !== '' || iconList.length > 0 || docs.length > 0;
    const extRoot = existingExternalRoot();
    if (!extRoot) {
      return;
    }

    // 2. 叠加外部工具包图标池 TSV（若存在）
    loadIconsTsv(join(extRoot, '07_参考清单', '图标池-dnd5e官方在用路径.tsv'));

    // 2. 索引 05_dnd5e官方源包YAML_5.3.3/packs/_source/**（仅路径，按需读正文）
    const yamlRoot = join(extRoot, '05_dnd5e官方源包YAML_5.3.3', 'packs', '_source');
    if (existsSync(yamlRoot)) {
      for (const full of walkFiles(yamlRoot, new Set(['.yml', '.yaml']))) {
        const rel = relative(yamlRoot, full).replace(/\\/g, '/');
        const pack = rel.split('/')[0] || '';
        const stem = basename(full, extname(full));
        docs.push({
          category: 'official_yaml',
          pack,
          name: stem,
          filePath: full,
          relPath: rel,
          searchText: `${pack} ${rel}`.toLowerCase(),
        });
      }
    }

    // 3. 索引 08_金标准样例
    const goldenRoot = join(extRoot, '08_金标准样例');
    if (existsSync(goldenRoot)) {
      for (const full of walkFiles(goldenRoot, new Set(['.json', '.md']))) {
        const rel = relative(goldenRoot, full).replace(/\\/g, '/');
        docs.push({
          category: 'golden',
          pack: 'golden',
          name: basename(full),
          filePath: full,
          relPath: rel,
          searchText: rel.toLowerCase(),
        });
      }
    }

    // 4. 索引 09_自动化成品
    const autoRoot = join(extRoot, '09_自动化成品');
    if (existsSync(autoRoot)) {
      for (const full of walkFiles(autoRoot, new Set(['.json', '.js', '.mjs', '.md']))) {
        const rel = relative(autoRoot, full).replace(/\\/g, '/');
        docs.push({
          category: 'automation',
          pack: rel.split('/')[0] || 'automation',
          name: basename(full),
          filePath: full,
          relPath: rel,
          searchText: rel.toLowerCase(),
        });
      }
    }
  }

  function isIconValid(iconPath) {
    ensureLoaded();
    if (!iconPath || typeof iconPath !== 'string') return false;
    if (BUILTIN_ICON_PREFIXES.some((p) => iconPath.startsWith(p))) return true;
    if (iconSet.size === 0) {
      // 无图标池时只做格式检查（降级不报错）
      return /\.(webp|png|jpg|jpeg|svg|gif)$/i.test(iconPath);
    }
    return iconSet.has(iconPath);
  }

  function resolveIcon(queryOrPath, fallbackCategory = 'default') {
    ensureLoaded();
    if (typeof queryOrPath === 'string' && isIconValid(queryOrPath)) {
      return queryOrPath;
    }
    const q = String(queryOrPath || '').trim().toLowerCase();
    if (q && iconList.length > 0) {
      const tokens = q.split(/[\s,/_-]+/).filter(Boolean);
      let best = null;
      let bestScore = 0;
      for (const item of iconList) {
        const s = scoreMatch(item.labelLower, tokens, q);
        if (s > bestScore) {
          bestScore = s;
          best = item;
        }
      }
      if (best && bestScore >= 10) return best.path;
    }
    return FALLBACK_ICONS[fallbackCategory] || FALLBACK_ICONS.default;
  }

  function sliceAroundMatch(text, maxChars, tokens = []) {
    if (!text || text.length <= maxChars) return text || '';
    const low = text.toLowerCase();
    let hitIdx = -1;
    for (const t of tokens) {
      if (!t) continue;
      const idx = low.indexOf(t);
      if (idx >= 0 && (hitIdx === -1 || idx < hitIdx)) hitIdx = idx;
    }
    if (hitIdx < 0 || hitIdx < maxChars - 100) {
      return `${text.slice(0, maxChars - 1)}…`;
    }
    const nl = text.indexOf('\n');
    const heading = nl > 0 && nl < 160 ? `${text.slice(0, nl)}\n` : '';
    const bodyBudget = Math.max(200, maxChars - heading.length - 2);
    const start = Math.max(heading.length, hitIdx - Math.floor(bodyBudget / 3));
    const end = Math.min(text.length, start + bodyBudget);
    const prefix = start > heading.length ? '…' : '';
    const suffix = end < text.length ? '…' : '';
    return `${heading}${prefix}${text.slice(start, end)}${suffix}`;
  }

  function readSnippet(entry, maxChars = 1600, tokens = []) {
    if (entry.sectionText) {
      return {
        snippet: sliceAroundMatch(entry.sectionText, maxChars, tokens),
        meta: null,
      };
    }
    try {
      const st = statSync(entry.filePath);
      if (st.size > 512 * 1024) {
        return { snippet: `(文件较大: ${Math.round(st.size / 1024)} KB，请直接读取路径)`, meta: null };
      }
      const raw = readFileSync(entry.filePath, 'utf8');
      let meta = null;
      if (entry.category === 'official_yaml' && /\.ya?ml$/i.test(entry.filePath)) {
        meta = parseYamlHeader(raw.slice(0, 1000));
      } else if (entry.filePath.endsWith('.json')) {
        try {
          const obj = JSON.parse(raw);
          meta = { name: obj.name, type: obj.type, _id: obj._id, img: obj.img };
        } catch {
          meta = null;
        }
      }
      const snippet = /\.(md|js|mjs)$/i.test(entry.filePath)
        ? sliceAroundMatch(raw, maxChars, tokens)
        : raw.slice(0, maxChars);
      return {
        snippet,
        meta,
      };
    } catch {
      return { snippet: '', meta: null };
    }
  }

  function lookupReference({ query = '', category = 'all', limit = 15, includeSnippet = true, maxSnippetChars = 1600 } = {}) {
    ensureLoaded();
    if (!available) {
      return {
        ok: true,
        available: false,
        toolkitRoot: resolvedToolkitRoot(),
        results: [],
        note: `未找到参考资料目录: ${resolvedToolkitRoot()}，已降级为空结果`,
      };
    }

    const q = String(query || '').trim().toLowerCase();
    const tokens = q.split(/[\s,/_-]+/).filter(Boolean);
    const max = Math.max(1, Math.min(50, Number(limit) || 15));
    const snippetLimit = Math.max(400, Math.min(4000, Number(maxSnippetChars) || 1600));
    const scored = [];

    if (category === 'all' || category === 'icon') {
      const seen = new Set();
      for (const item of iconList) {
        if (seen.has(item.path)) continue;
        const s = scoreMatch(item.labelLower, tokens, q);
        if (s > 0 || !q) {
          seen.add(item.path);
          scored.push({
            score: s + (category === 'icon' ? 5 : 0),
            category: 'icon',
            pack: 'icon-pool',
            name: item.label,
            path: item.path,
            relPath: item.path,
          });
        }
      }
    }

    if (category !== 'icon') {
      for (const d of docs) {
        if (category !== 'all' && d.category !== category) continue;
        const s = scoreMatch(d.searchText, tokens, q);
        if (s > 0 || !q) {
          // 金标准与 2024 官方包略微加权
          let boost = 0;
          if (d.category === 'golden') boost = 12;
          else if (d.category === 'automation') boost = 8;
          else if (d.pack.endsWith('24')) boost = 6;
          scored.push({
            score: s + boost,
            category: d.category,
            pack: d.pack,
            name: d.name,
            filePath: d.filePath,
            relPath: d.relPath,
            sectionText: d.sectionText,
          });
        }
      }
    }

    scored.sort((a, b) => b.score - a.score || a.relPath.localeCompare(b.relPath));
    const top = scored.slice(0, max).map((hit) => {
      if (hit.category === 'icon') {
        return {
          category: 'icon',
          name: hit.name,
          path: hit.path,
          score: hit.score,
        };
      }
      const extra = includeSnippet ? readSnippet(hit, snippetLimit, tokens) : { snippet: '', meta: null };
      return {
        category: hit.category,
        pack: hit.pack,
        name: extra.meta?.name || hit.name,
        type: extra.meta?.type || null,
        img: extra.meta?.img || null,
        relPath: hit.relPath,
        filePath: hit.filePath,
        score: hit.score,
        ...(includeSnippet ? { snippet: extra.snippet } : {}),
      };
    });

    return {
      ok: true,
      available: true,
      toolkitRoot: resolvedToolkitRoot(),
      stats: {
        icons: iconSet.size,
        docs: docs.length,
        matched: scored.length,
      },
      results: top,
    };
  }

  return {
    get toolkitRoot() { return resolvedToolkitRoot(); },
    get available() {
      ensureLoaded();
      return available;
    },
    get iconCount() {
      ensureLoaded();
      return iconSet.size;
    },
    isIconValid,
    resolveIcon,
    lookupReference,
    stats() {
      ensureLoaded();
      return {
        available,
        toolkitRoot: resolvedToolkitRoot(),
        icons: iconSet.size,
        docs: docs.length,
      };
    },
  };
}
