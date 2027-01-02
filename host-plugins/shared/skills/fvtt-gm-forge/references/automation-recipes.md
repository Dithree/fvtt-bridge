# 新特性与自动化编写配方库（dnd5e 5.3.3 + Midi-QOL 13.0.61 + DAE 13.0.27）

> 本手册固化自本机 `09_自动化成品` 与 `fvtt-bridge` 实测经验。**能用声明式模板解决的绝不手写宏；需要宏时一律优先内联 `ActivityMacro`。**

---

## 1. `fvtt_build_document` 内置 4 个自动化模板（首选）

在 `spec.automationTemplate` 传入对象即可自动生成合规 `effects` + 内联 `ActivityMacro`：

### 1.1 `overtime` — 回合初/末持续伤害与重复豁免
```json
{
  "type": "overtime",
  "name": "剧毒灼烧",
  "turn": "start",
  "damageRoll": "2d6",
  "damageType": "poison",
  "saveAbility": "con",
  "saveDC": "@attributes.spell.dc",
  "saveRemove": true,
  "rounds": 10
}
```
生成 `flags.midi-qol.OverTime`（`mode: 5` Override，非 `transfer` 效果）。

### 1.2 `aura_scaling_macro` — 光环升环动态半径修正
```json
{
  "type": "aura_scaling_macro",
  "effectName": "冻寒之雾",
  "baseRadiusFt": 20,
  "stepFt": 10,
  "baseSpellLevel": 3
}
```
生成 `[postActiveEffects]ActivityMacro`：在施法瞬间读取实际环阶并写死 `flags.auraeffects.distanceFormula`，**彻底避开光环效果中 `@item.*` 解析为 `0` 的坑**。

### 1.3 `damage_reduction_hook` — 幂等源码匹配减伤/分摊钩子
```json
{
  "type": "damage_reduction_hook",
  "itemName": "守护之链",
  "damageType": "cold",
  "reduceFormula": "2d8",
  "pass": "midi-qol.preDamageApplication"
}
```
生成按**函数源码**去重的 `Hooks.on` + 直接改写 `workflow.damageList`（`damageDetail[].value` / `totalDamage` / `appliedDamage`），支持热重载不堆积重复钩子。

### 1.4 `condition_on_fail` — 豁免失败附加非 `transfer` 状态
```json
{
  "type": "condition_on_fail",
  "name": "倒地",
  "statuses": ["prone"],
  "rounds": 1,
  "specialDuration": ["turnEnd"]
}
```

### 1.5 `attack_bonus_buff` — 攻击命中/伤害加值 Buff（支持 `@scale` 成长骰）
```json
{
  "type": "attack_bonus_buff",
  "name": "精准蓄力",
  "attackTypes": ["rwak"],
  "attackBonus": "1@scale.monk.martial-arts",
  "damageBonus": "1@scale.monk.martial-arts",
  "rounds": 1,
  "specialDuration": ["1Attack", "turnEnd"]
}
```
自动生成 `transfer: false`、`flags.dae.selfTarget: true` 的 `ActiveEffect`，并按 `attackTypes`（支持 `mwak`/`rwak`/`msak`/`rsak` 或简写 `weapon`/`spell`/`all`）写入 `system.bonuses.<type>.{attack,damage}`（`mode: 2` ADD，自动补 `+` 前缀）。若用于常驻被动加值可设 `"transfer": true`。

> **成长骰写法红线**：`ScaleValueTypeDice` 返回 `"d8"`（不含前导 `1`），且路径必须为三段式 `@scale.<classIdentifier>.<scaleIdentifier>`。武僧武艺骰写 `1@scale.monk.martial-arts`，严禁写成 `@scale.monk.die`（门禁会报 `INVALID_SCALE_VAR`）。

---

## 2. 光环法术 4+1 致命铁律（错一条就不工作）

| # | 配置项 | 必须值 | 写错后果 |
| :---: | :--- | :--- | :--- |
| 1 | `system.target.template.type` | `"emanationNoTemplate"` | 用 `"circle"` 会生成静止圆圈，不跟随施法者 |
| 2 | `activity.effects` | 非空数组 `[{ _id, level: {} }]` | 空数组 → 效果永远不会施加 |
| 3 | `effect.transfer` | `false` | 设成 `true` → 不施法、光持有就常驻生效 |
| 4 | `flags.dae.selfTarget` | `true` | 缺失 → 光环宿主效果不会挂到施法者自己身上 |
| +1 | 转移光环公式 | **禁止 `@item.*`** | 转移后 `@item.*` 解析为 `0`；请用 `aura_scaling_macro` 写死数值 |

> `fvtt_validate_document` / `fvtt_build_document` 会自动强校验这 4+1 条。

---

## 3. 内联 `ActivityMacro` 标准写法（零世界宏依赖、零弹窗）

| `flags["midi-qol"].onUseMacroName` | 需要世界宏？ | 找不到宏时 |
| :--- | :---: | :--- |
| `[pass]世界宏名` | 是 | **弹窗报错** |
| `[pass]ItemMacro` | 否 | 静默 |
| **`[pass]ActivityMacro`（推荐）** | **否** | **静默，且随物品跨世界迁移** |

```jsonc
{
  "flags": {
    "midi-qol": {
      "onUseMacroName": "[postActiveEffects]ActivityMacro"
    }
  },
  "system": {
    "activities": {
      "<16位activityId>": {
        "_id": "<16位activityId>",
        "macroData": {
          "name": "升环半径修正",
          "command": "// 在这里写纯 JS，直接读 workflow / actor / token / args"
        }
      }
    }
  }
}
```
若宏挂在 `[all]`，**首行必须写 pass 与条目标签守卫**，否则所有阶段和其他条目都会触发：
```js
if (!/目标条目关键字/.test(workflow?.item?.name || "")) return;
if (args?.[0]?.macroPass !== "postActiveEffects") return;
```

---

## 4. 幂等热重载 `Hooks.on` 模板

`Hooks.off` 按引用匹配，宏每次执行函数引用都不同。需要注册常驻钩子时，**必须按函数源码字符串去重**：
```js
const HOOK_NAME = "midi-qol.preDamageApplication";
const handler = async (workflow) => { /* ... */ };
const SELF_SRC = String(handler);
for (const entry of [...(Hooks.events[HOOK_NAME] || [])]) {
  const fn = entry?.fn ?? entry;
  if (typeof fn === "function" && String(fn) === SELF_SRC) {
    Hooks.off(HOOK_NAME, fn);
  }
}
Hooks.on(HOOK_NAME, handler);
```

---

## 5. Midi-QOL / DAE 高频关键点

- **常见 `macroPass`**：`preItemRoll`、`postAttackRoll`、`postSave`、`preDamageApplication`（减伤/免疫**最晚在这里**改 `workflow.damageList`）、`postDamageApplication`、`postActiveEffects`、`all`。
- **Token 转换助手**：调用 `MidiQOL.applyTokenDamage` 时必须传 placeable `Token` 而非 `TokenDocument`，否则抛 `reading 'uuid'`：
  ```js
  const toPlaceable = (t) => (t?.document ? t : t?.object ?? t);
  ```
- **DAE `flags.dae.specialDuration` 常用值**：`turnStart`、`turnEnd`、`turnStartSource`、`turnEndSource`、`1Attack`、`1Action`、`1Spell`、`isHit`、`isDamaged`、`isAttacked`、`shortRest`、`longRest`、`zeroHP`。
- **主动效果 `duration`**：物品自带效果若想持续到手动解除/专注结束，`activity.duration.units` 应写 `"perm"` 并将 `duration.seconds` 设为 `null`（写 `"inst"` 会显示「0 秒」）。

---

## 6. 十大红队高频坑（交付前必核）

1. **运行时效果读 `token.actor`，不是 `game.actors`**：`canvas.tokens.placeables.find(t => t.actor?.id === id)?.actor`（调 `fvtt_get_document` 时传 `tokenId`）。
2. **`activities` 是嵌入集合**：读取时用 `item.toObject().system.activities` 或 `.get(id)`，别当普通对象直接遍历属性。
3. **Foundry Roll 公式禁用 `??`**：改用 `max(0, ...)` 或三元表达式，否则校验拦截/掷骰报错。
4. **消耗目标禁止写 Compendium UUID**：`consumption.targets[].target` 只认角色身上条目 16 位 `_id`。
5. **World 合集包 UUID 前缀必须是 `Compendium.world.<包名>.Item.<id>`**：错写成模块名会导致 `ItemGrant` 失效。
6. **活动减伤/免疫别在 `preDamageApplication` 挂 AE**：来不及生效，直接改 `workflow.damageList`。
7. **`[all]` 宏缺守卫**：会污染其他武器/法术结算，必须校验 `itemName` 与 `macroPass`。
8. **HTML 标签必须配平**：`description.value` 出现未闭合 `<div>`/`<p>`/`<b>` 会破坏角色卡排版（门禁会拦截）。
9. **图标路径必须来自官方池或真实存在文件**：否则角色卡/地图显示空白图（门禁 `strictIcons: true` 可强检）。
10. **ScaleValue 必须三段式且骰子型补前导 `1`**：禁止写成 `@scale.monk.die`（缺少 `<scaleIdentifier>` 会解析为 `0` 或触发 Midi-QOL Roll 报错），应写 `1@scale.monk.martial-arts`、`@scale.rogue.sneak-attack`、`1@scale.bard.bardic-inspiration` 等（门禁 `INVALID_SCALE_VAR` 会自动拦截）。

---

## 7. 高阶模式：动态克隆改造法术（DialogV2 / 改伤害类型 / 改豁免属性 / 局部 DC+1 / 重命名 / 长休清理）

遇到「准备法术时修改一道法术的伤害类型、豁免属性、法术豁免 DC+1、自定义改名、可多份并存、长休失效」（如司书「编写法术」、抄写师换伤等）时，**不要找不存在的逐法术静态字段**——最原生、100% 走 dnd5e/Midi-QOL 全自动结算的做法是：用 `foundry.applications.api.DialogV2.wait` + `spell.toObject()` 克隆改写 `system.activities`，写回角色卡并打上 `flags` 标签便于长休一键清理。

```js
// [postActiveEffects]ActivityMacro（v13 DialogV2 通用法术改造骨架）
const a = actor ?? workflow?.actor;
if (!a) return ui.notifications?.warn("未找到施法角色。");
const spells = a.items.filter((i) => i.type === "spell" && (i.system?.level ?? 0) >= 1 && !i.flags?.customSpell?.edited);
if (!spells.length) return ui.notifications?.warn("角色卡上没有可改造的 1 环及以上法术。");
const dmgOpts = ["acid","bludgeoning","cold","fire","force","lightning","necrotic","piercing","poison","psychic","radiant","slashing","thunder"]
  .map((t) => `<option value="${t}">${t}</option>`).join("");
const abOpts = ["str","dex","con","int","wis","cha"].map((k) => `<option value="${k}">${k.toUpperCase()}</option>`).join("");
const spellOpts = spells.map((s) => `<option value="${s.id}">${s.name}（${s.system.level}环）</option>`).join("");
const content = `<form style="display:grid;gap:6px">
  <label>源法术：<select name="spellId">${spellOpts}</select></label>
  <label>自定义新名字（留空自动加后缀）：<input name="newName" type="text" placeholder="如：封冻心神"/></label>
  <label><input name="dcPlus" type="checkbox"/> 该法术豁免 DC +1</label>
  <label>改伤害类型：<select name="dmgType"><option value="">保持不变</option>${dmgOpts}</select></label>
  <label>改豁免属性：<select name="saveAb"><option value="">保持不变</option>${abOpts}</select></label>
</form>`;
const choice = await foundry.applications.api.DialogV2.wait({
  window: { title: "编写/改造法术" },
  content,
  buttons: [
    { action: "create", label: "生成改造法术", default: true, callback: (_e, _b, d) => Object.fromEntries(new FormData(d.element.querySelector("form"))) },
    { action: "cleanup", label: "长休清理旧编写法术", callback: () => ({ cleanup: true }) },
    { action: "cancel", label: "取消", callback: () => null },
  ],
});
if (!choice) return;
if (choice.cleanup) {
  const rm = a.items.filter((i) => i.flags?.customSpell?.edited).map((i) => i.id);
  if (rm.length) await a.deleteEmbeddedDocuments("Item", rm);
  return ui.notifications?.info(`已清理 ${rm.length} 道改造法术。`);
}
const src = a.items.get(choice.spellId);
if (!src) return;
const clone = src.toObject();
delete clone._id;
clone.name = (choice.newName || "").trim() || `${src.name}（编写）`;
clone.system.prepared = 1;
clone.flags = foundry.utils.mergeObject(clone.flags ?? {}, { customSpell: { edited: true, sourceId: src.id } });
for (const act of Object.values(clone.system?.activities ?? {})) {
  if (choice.dcPlus && act.save) {
    act.save.dc = { ...(act.save.dc ?? {}), calculation: "", formula: "@attributes.spell.dc + 1" };
  }
  if (choice.saveAb && act.save) act.save.ability = [choice.saveAb];
  if (choice.dmgType) {
    for (const part of act.damage?.parts ?? []) part.types = [choice.dmgType];
    if (act.attack?.damage?.parts) for (const p of act.attack.damage.parts) p.types = [choice.dmgType];
  }
}
await a.createEmbeddedDocuments("Item", [clone]);
ui.notifications?.info(`已生成改造法术「${clone.name}」。`);
```

> **注意**：`save.dc.calculation` 必须置空 `""`，否则 dnd5e 会忽略 `formula` 继续用默认法术 DC；遍历 `clone.system.activities` 必须基于 `toObject()` 返回的普通对象。

---

## 8. 高阶模式：条件免专注 / 改写施法属性克隆法术（定制法术 / concentration / 施法时间）

遇到「为指定唯一目标施法免专注」「改写某道法术施法时间/语言成分」等特性时，直接克隆嵌入式法术并剥离 `concentration` 属性，再挂一条轻量 `[preItemRoll]ActivityMacro` 提醒或校验唯一目标：

```js
// [postActiveEffects]ActivityMacro（条件免专注克隆法术模板）
const a = actor ?? workflow?.actor;
if (!a) return;
const eligible = a.items.filter((i) => {
  const props = Array.from(i.system?.properties ?? []);
  return i.type === "spell" && (i.system?.level ?? 0) >= 1
    && props.includes("vocal") && props.includes("concentration")
    && !i.flags?.customSpell?.customized;
});
if (!eligible.length) return ui.notifications?.warn("无符合条件（≥1环 + 语言成分 + 需专注）的法术。");
const opts = eligible.map((s) => `<option value="${s.id}">${s.name}（${s.system.level}环）</option>`).join("");
const res = await foundry.applications.api.DialogV2.wait({
  window: { title: "定制法术（指定目标免专注）" },
  content: `<form style="display:grid;gap:6px">
    <label>选择法术：<select name="spellId">${opts}</select></label>
    <label>绑定自愿生物名：<input name="targetName" type="text" placeholder="填入生物名"/></label>
  </form>`,
  buttons: [
    { action: "ok", label: "生成定制法术", default: true, callback: (_e, _b, d) => Object.fromEntries(new FormData(d.element.querySelector("form"))) },
    { action: "cleanup", label: "清理旧定制法术", callback: () => ({ cleanup: true }) },
    { action: "cancel", label: "取消", callback: () => null },
  ],
});
if (!res) return;
if (res.cleanup) {
  const rm = a.items.filter((i) => i.flags?.customSpell?.customized).map((i) => i.id);
  if (rm.length) await a.deleteEmbeddedDocuments("Item", rm);
  return ui.notifications?.info(`已清理 ${rm.length} 道定制法术。`);
}
const src = a.items.get(res.spellId);
if (!src) return;
const boundName = (res.targetName || "指定自愿生物").trim();
const clone = src.toObject();
delete clone._id;
clone.name = `${src.name}（定制：${boundName}）`;
clone.system.prepared = 1;
clone.system.properties = (Array.isArray(clone.system.properties) ? clone.system.properties : Array.from(clone.system.properties ?? []))
  .filter((p) => p !== "concentration");
for (const act of Object.values(clone.system?.activities ?? {})) {
  if (act.duration) act.duration.concentration = false;
  if (act.description) act.description.chatFlavor = `仅当「${boundName}」为唯一目标时免除专注。`;
}
clone.flags = foundry.utils.mergeObject(clone.flags ?? {}, { customSpell: { customized: true, boundName, sourceId: src.id } });
await a.createEmbeddedDocuments("Item", [clone]);
ui.notifications?.info(`已生成免专注定制法术「${clone.name}」。`);
```

---

## 9. 高阶模式：双法术交联 / 壳法术串联施法（咒言主宰 / 合并法术位 / 一动双施）

遇到「准备期合并两道法术，施放时消耗 1 个合并环阶法术位并在同一动作内先后结算两道法术」时，使用**壳法术 + 内联串联宏**（`consume: { spellSlot: false, resources: false }` 防止子法术重复扣位）：

```js
// 生成壳法术时的核心字段（示例：环阶之和 <= 6）
const totalLevel = Math.min(6, (spellA.system?.level ?? 1) + (spellB.system?.level ?? 1));
const actId = foundry.utils.randomID(16);
const runnerCommand = `
const a = actor ?? workflow?.actor;
if (!a) return;
for (const sid of ${JSON.stringify([spellA.id, spellB.id])}) {
  const sp = a.items.get(sid);
  if (!sp) { ui.notifications?.warn("缺少子法术 ID: " + sid); continue; }
  const firstAct = sp.system?.activities?.contents?.[0] ?? Object.values(sp.system?.activities ?? {})[0];
  if (firstAct && typeof firstAct.use === "function") {
    await firstAct.use({ consume: { spellSlot: false, resources: false } }, { configure: false }, { create: true });
  }
}
`.trim();
const shellSpell = {
  name: `交联：${spellA.name}＋${spellB.name}`,
  type: "spell",
  img: spellA.img,
  system: {
    level: totalLevel,
    school: spellA.system?.school ?? "evc",
    prepared: 1,
    properties: ["vocal"],
    activation: { type: "action", value: 1 },
    activities: {
      [actId]: {
        _id: actId,
        type: "utility",
        name: "施展交联法术",
        activation: { type: "action", value: 1, override: false },
        consumption: { spellSlot: true, scaling: { allowed: false }, targets: [] },
        duration: { units: "inst", concentration: false, override: false },
        range: { units: "self", override: false },
        target: { affects: { type: "", count: "" }, template: {}, override: false, prompt: false },
        macroData: { name: "串联施法", command: runnerCommand },
      },
    },
  },
  flags: {
    "midi-qol": { onUseMacroName: "[postActiveEffects]ActivityMacro" },
    customSpell: { woven: true, sources: [spellA.id, spellB.id] },
  },
};
await a.createEmbeddedDocuments("Item", [shellSpell]);
```

> **规则边界提示**：若子法术各自需不同目标或模板，Foundry 会依次弹出选目标/放模板提示；若世界未开 Midi-QOL，可回退 `sp.use({ consumeSpellSlot: false })`。

---

## 10. 高阶模式：全语言 / 全熟练 / 抗性与武器附魔 Enchantment（Trait 推进项 + 宏兜底）

### 10.1 dnd5e 5.3.3 原生 `Trait` 推进项通配键（首选，零宏）
| 授予目标 | `configuration.grants` 写法 |
| :--- | :--- |
| 全部标准语言 | `["languages:standard:*"]` |
| 全部珍稀/异域语言 | `["languages:exotic:*"]` |
| 全部简易 / 军用武器 | `["weapon:sim:*"]` / `["weapon:mar:*"]` |
| 护甲 / 盾牌熟练 | `["armor:lgt", "armor:med", "armor:hvy", "armor:shl"]` |
| 工匠工具 / 单工具 | `["tool:art:*"]` / `["tool:calligrapher"]` |
| 豁免 / 技能熟练 | `["saves:con"]` / `["skills:arc"]` |
| 伤害抗性 / 免疫 / 状态免疫 | `["dr:fire"]` / `["di:poison"]` / `["ci:charmed"]` |

### 10.2 扫描 `CONFIG.DND5E.languages` 兜底（含战役私设语言）
```js
// [postActiveEffects]ActivityMacro：递归收集全部语言 key（含私设）写入角色卡
const a = actor ?? workflow?.actor;
if (!a) return;
const keys = [];
const walk = (node) => {
  if (!node || typeof node !== "object") return;
  for (const [k, v] of Object.entries(node)) {
    if (v && typeof v === "object" && v.children) walk(v.children);
    else keys.push(k);
  }
};
walk(CONFIG.DND5E?.languages);
const existing = Array.from(a.system?.traits?.languages?.value ?? []);
const merged = [...new Set([...existing, ...keys])];
await a.update({ "system.traits.languages.value": merged });
ui.notifications?.info(`已为 ${a.name} 授予 ${merged.length} 种语言（含私设）。`);
```

### 10.3 原生 `enchant` 活动（临时武器/防具附魔）
dnd5e 5.3.3 支持 `type: "enchant"` 活动直接给目标武器/护甲挂上附魔 `ActiveEffect`（如命中/伤害 `+1`、改魔法属性、添加词条），配合 `effects[].type = "enchantment"` 即可免手写宏实现「强化武器 / 魔咒武器 / 剑刃附魔」。

---

## 11. 高阶模式：高频实战特性配方（反应加 AC / 命中追伤 / 临时生命 / Midi Flags / 休息钩子）

- **反应加 AC / 招架**：`activation.type: "reaction"` + `ActiveEffect`（`transfer: false`, `flags.dae.selfTarget: true`, `changes: [{ key: "system.attributes.ac.bonus", mode: 2, value: "+2" }]`, `flags.dae.specialDuration: ["1Reaction", "turnStart"]`）。
- **命中后消耗资源追伤**：挂 `flags.midi-qol.optional.<key>`（`damage.all`, `label`, `count`）弹可选提示，或在 `preDamageApplication` 内联宏里修改 `workflow.damageList`。
- **临时生命（取高不叠加）**：原生 `heal` 活动设 `healing.types: ["temphp"]`，Midi-QOL/dnd5e 自动按 `Math.max(当前临时, 新值)` 结算。
- **常用 `flags.midi-qol.*` 速查**：
  - `flags.midi-qol.advantage.attack.all` / `advantage.attack.mwak` / `advantage.attack.rwak`（`mode: 0/5`, `value: 1`）
  - `flags.midi-qol.disadvantage.attack.all` / `disadvantage.ability.save.all`
  - `flags.midi-qol.grants.advantage.attack.all`（让敌人打你带优势）
  - `flags.midi-qol.magicResistance.all`（魔法抗性，豁免优势）
  - `flags.midi-qol.OverTime`（回合初/末持续伤害与重复豁免）
- **休息自动清理钩子**：需在长休/短休自动触发时，用第 4 节幂等模板挂 `Hooks.on("dnd5e.restCompleted", (actor, result) => { if (result?.longRest) ... })`，同时务必在弹窗内保留「手动一键清理」按钮作为双保险。

---

## 12. 自动化边界决策原则（防误判“做不了”）

编写任何新特性/子职前，**按以下 5 级阶梯逐层评估，严禁只看静态表单没有某个字段就直接宣称“做不了”**：
1. **原生 `Advancement`**：特性发放（`ItemGrant`）、成长骰（`ScaleValue`）、熟练/语言/抗性/免疫（`Trait` 通配键）。
2. **原生 `ActiveEffect`**：数值加值、抗性、AC、DC、移动速度、优劣势 `flags.midi-qol.*`、`OverTime`。
3. **原生 `Activity`**：`attack` / `save` / `damage` / `heal`（含 `temphp`）/ `enchant`（临时附魔）/ `cast`（调用已有法术）。
4. **内联 `ActivityMacro` + `DialogV2`**：动态克隆改写法术（改伤害/豁免/局部 DC+1/免专注）、壳法术串联双施法、遍历 `CONFIG.DND5E.*` 全量授予、减伤钩子与资源联动。
5. **纯信息 / 纯 DM 叙事类**：只有完全不涉及数值、状态、法术或熟练变动的纯叙事/审问/鉴文类特性，才只挂 `utility` 聊天提醒卡。
