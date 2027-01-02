# dnd5e 5.3.3 / Foundry v13.351 数据结构与构建速查

> 权威来源：`<FVTT_TOOLKIT_ROOT>/05_dnd5e官方源包YAML_5.3.3/`、`08_金标准样例\_键集速查.md` 及 `fvtt-bridge/content-factory/builders/*.mjs`。**严禁凭记忆猜字段，也不要为了查常规键名再去翻整个源码包。**

---

## 1. 通用硬规矩

- **ID 格式**：所有文档/内嵌条目/Activity/Advancement/ActiveEffect 的 `_id` 必须是 **16 位 `[A-Za-z0-9]`**。
- **不猜派生值**：PC 的 `mod` / `save` / `skills.*.total` / `attributes.hp.max`、怪物的技能加值与法术 DC 均由系统计算。
- **绝对 UUID**：
  - 官方包引用：`Compendium.dnd5e.spells24.Item.<16位id>`
  - 世界合集包自引用：`Compendium.world.<包名>.Item.<16位id>`（**绝不能写 `<模块名>.<包名>`**）
- **图标路径**：优先用 `fvtt_lookup_reference({ category: "icon", query: "..." })` 从 1702 条官方图标池取路径，避免空白图。
- **外链 WebP 指示物**：云端已部署 `ext-img-proxy`，`https://5e.tools/img/bestiary/tokens/...webp` 等外链直接填即可正常显示在地图画布上。

---

## 2. Actor（`npc` / `character`）

顶层共有字段：
```json
{
  "_id": "<16位>",
  "name": "名称",
  "type": "npc",
  "img": "icons/svg/mystery-man.svg",
  "system": {},
  "items": [],
  "effects": [],
  "folder": null,
  "sort": 0,
  "flags": {},
  "prototypeToken": { "name": "名称" },
  "ownership": { "default": 0 }
}
```

- **`npc`（怪物）关键 `system.*`**：
  - `abilities.{str,dex,con,int,wis,cha}.value`（只写源值）
  - `attributes.{ac,hp,init,movement,senses,spellcasting}`
  - `details.{type:{value,subtype},cr,xp,alignment,habitat,treasure,biography,legact,legres,lair}`
  - `traits.{size,dr,dv,di,ci}`（`dr/dv/di/ci` 的 `value` 为数组，如 `["fire"]`）
  - 怪物特技用 `items[]` 中的 `feat` + `cast` / `attack` / `save` 活动，法术类 DC 写 `calculation: "spellcasting"`。
- **`character`（PC）最小骨架原则**：
  - **绝对不要伪造派生值**（`validator` 会直接拦截 PC 伪造派生字段）。
  - 正确做法：建骨架（只填 `abilities.*.value`、基础 `details`、`ownership`）→ 把 `class` / `subclass` / `race` / `background` / `feat` / `spell` / `equipment` 全塞进 `items[]`（或直接调 `fvtt_assemble_pc`）让 dnd5e 自动算 HP/AC/法术位。

---

## 3. Item 各类型关键 `system.*`

共有顶层：`name, type, img, system, effects[], folder, sort, flags, ownership, _stats, _id`。

| `type` | 关键 `system.*` 字段 | 说明 |
| :--- | :--- | :--- |
| `feat` | `description.value`, `source`, `type.value`, `prerequisites.level`, `requirements`, `uses{max,spent,recovery[]}`, `activities{}`, `advancement{}`, `identifier` | 职业/子职特性、专长、怪物特技 |
| `subclass` | `description.value`, `identifier`, `classIdentifier`, `source`, `spellcasting{progression,ability,preparation{formula}}`, `advancement{}` | 特性授予靠 `ItemGrant`，等级数值靠 `ScaleValue` |
| `class` | `description`, `identifier`, `levels`, `hitDice`, `spellcasting{}`, `advancement{}` | 施法进度如 `full`/`half`/`third`/`pact` |
| `race` | `description.value`, `identifier`, `source`, `advancement{}`, `movement{}`, `senses{}`, `type{}` | 对齐官方 2024 种族结构 |
| `background` | `description.value`, `identifier`, `source`, `advancement{}` | 背景通常含属性加值/熟练/起源专长 `ItemGrant` |
| `spell` | `description`, `level`, `school`, `activation`, `duration`, `range`, `target`, `properties`, `materials`, `source`, `method`, `prepared`, `activities{}` | 光环法术必看 `automation-recipes.md` |
| `weapon` / `equipment` / `consumable` | `description`, `quantity`, `weight`, `price`, `rarity`, `properties`, `uses{max,spent,recovery[]}`, `activities{}` | 主动充能/施法写在 `activities` |
| `loot` | `description`, `quantity`, `weight`, `price`, `rarity`, `properties`, `type{value,subtype}` | 战利品/杂物 |

---

## 4. `system.activities`（dnd5e 5.3.3 核心执行单元）

合法 `type`：`utility | attack | save | damage | heal | cast | check | enchant | summon | transform | forward`。

```jsonc
{
  "<16位activityId>": {
    "_id": "<同外层key，必须一致>",
    "type": "save",
    "sort": 0,
    "name": "豁免攻击",
    "img": "",
    "activation": { "type": "action", "value": null, "override": false, "condition": "" },
    "consumption": {
      "scaling": { "allowed": false },
      "spellSlot": false,
      "targets": [
        { "type": "itemUses", "value": "1", "target": "<角色身上条目的16位id，严禁写Compendium UUID>", "scaling": {} }
      ]
    },
    "description": { "chatFlavor": "" },
    "duration": { "units": "inst", "concentration": false, "override": false },
    "effects": [ { "_id": "<item.effects里的16位id>", "onSave": false, "level": {} } ],
    "range": { "override": false, "units": "ft", "value": "30", "special": "" },
    "target": { "template": {}, "affects": { "choice": false, "count": "", "type": "creature" }, "override": false, "prompt": false },
    "uses": { "spent": 0, "recovery": [], "max": "" }
  }
}
```
> **关键检查**：
> - 外层对象 key 必须等于 `activity._id`。
> - `consumption.targets[].target` 在纯 dnd5e 中只认 `actor.items.get(target)`（16 位 ID），写 Compendium UUID 会报 `MissingItem` 且被门禁拦截。

---

## 5. `system.advancement`（升级与特性授予）

- `ItemGrant`：`configuration.items: [{ uuid: "Compendium.world.<包>.Item.<16位id>", optional: false }]`
- `ScaleValue`：`configuration: { identifier: "foo", type: "number|dice|distance", distance: { units: "ft" }, scale: { "3": ..., "10": ... } }`。
  - **路径铁律（三段式）**：公式或 ActiveEffect 中必须写 `@scale.<classIdentifier>.<scaleIdentifier>`（**严禁**省略 `<scaleIdentifier>` 写成 `@scale.monk.die`，门禁会报 `INVALID_SCALE_VAR`）。
  - **骰子型前导 `1`**：dnd5e 5.3.3 的 `ScaleValueTypeDice` 在 `number` 为 `null` 时返回 `"d8"`（无前导 `1`），直接用于掷骰或 AE 加值需补前导 `1`，如 `1@scale.monk.martial-arts`（在 AE `ADD` 模式下写 `+1@scale.monk.martial-arts`）。
  - **常见 2024 职业 ScaleValue 速查**：
    - 武僧武艺骰：`1@scale.monk.martial-arts`；无甲移动：`@scale.monk.unarmored-movement`
    - 游荡者偷袭：`@scale.rogue.sneak-attack`
    - 吟游诗人激励骰：`1@scale.bard.bardic-inspiration`
    - 野蛮人狂暴伤害：`@scale.barbarian.rage-damage`
- `Trait`：赋予熟练/抗性/免疫/语言等。常见 `grants` 通配键：`languages:standard:*`、`languages:exotic:*`、`weapon:sim:*`、`weapon:mar:*`、`armor:lgt|med|hvy|shl`、`tool:art:*`、`saves:<ab>`、`skills:<sk>`、`dr:<type>`、`di:<type>`、`ci:<cond>`。
  ```jsonc
  {
    "_id": "<16位>",
    "type": "Trait",
    "level": 6,
    "title": "通晓语言",
    "configuration": { "mode": "default", "allowReplacements": false, "grants": ["languages:standard:*", "languages:exotic:*"], "choices": [] },
    "value": {}
  }
  ```
- `AbilityScoreImprovement`：专长或升级 ASI。
- `ItemChoice`：多选一特性/法术池，注意配置 `configuration.choices` 对应等级。

---

## 6. `effects[]`（ActiveEffect）

```jsonc
{
  "_id": "<16位>",
  "name": "火焰抗性",
  "type": "base",
  "img": "icons/svg/shield.svg",
  "transfer": false,
  "disabled": false,
  "duration": { "startTime": null, "seconds": null, "rounds": null, "turns": null },
  "statuses": [],
  "changes": [
    { "key": "system.traits.dr.value", "mode": 2, "value": "fire", "priority": null }
  ],
  "flags": {
    "dae": { "specialDuration": ["turnEnd"] }
  }
}
```
- **`mode`**：`2`=ADD、`4`=Upgrade、`5`=Override、`0`=Custom（midi/DAE 专用）。
- **`transfer`**：
  - `true` = 持有/装备即自动常驻生效（被动专长、常驻抗性）。
  - `false` = 仅在施法/使用活动后施加（法术 Buff、豁免失败状态、光环效果）。
- **常用 AE 键**：
  - `system.bonuses.mwak.attack` / `system.bonuses.mwak.damage`（近战武器攻击命中/伤害加值，mode 2 ADD，值如 `+1d4`、`+1@scale.monk.martial-arts`）
  - `system.bonuses.rwak.attack` / `system.bonuses.rwak.damage`（远程武器攻击命中/伤害加值，mode 2 ADD）
  - `system.bonuses.msak.attack` / `system.bonuses.msak.damage`（近战法术攻击命中/伤害加值，mode 2 ADD）
  - `system.bonuses.rsak.attack` / `system.bonuses.rsak.damage`（远程法术攻击命中/伤害加值，mode 2 ADD）
  - `system.traits.dr.value`（伤害抗性，mode 2）
  - `system.traits.di.value`（伤害免疫，mode 2）
  - `system.abilities.con.proficient`（豁免熟练）
  - `system.attributes.movement.walk`（步速，mode 4/5）
  - `system.attributes.senses.ranges.darkvision`（黑暗视觉，mode 4）
  - `system.attributes.concentration.bonuses.save`（专注豁免加值）
  - `system.attributes.ac.bonus`（AC 加值，mode 2 ADD，如 `+2`）
  - `system.bonuses.spell.dc`（全局法术豁免 DC 加值，mode 2 ADD）
  - `system.traits.languages.value`（语言 key 数组追加，mode 2）/ `system.traits.languages.custom`（自定义语言说明）
  - `flags.midi-qol.advantage.attack.all` / `flags.midi-qol.disadvantage.ability.save.all` / `flags.midi-qol.grants.advantage.attack.all` / `flags.midi-qol.magicResistance.all`（mode 0/5，value `1`）

---

## 7. 合集包导出格式（Compendium JSON）

```jsonc
{
  "package": "<包名>",
  "metadata": {
    "id": "world.<包名>",
    "name": "<包名>",
    "label": "中文显示名",
    "type": "Item",
    "path": "packs/<包名>",
    "packageType": "world",
    "packageName": "world",
    "ownership": { "PLAYER": "OBSERVER", "ASSISTANT": "OWNER" }
  },
  "type": "Item",
  "items": [],
  "folders": [
    { "_id": "<16位>", "name": "文件夹", "type": "Item", "sort": 0, "color": null, "folder": null, "flags": {} }
  ],
  "folder": null,
  "source": {}
}
```
> **World 合集包铁律**：`metadata.id` 必须是 `world.<包名>`；写错会导致所有 `ItemGrant` 找不到特性（只授予法术不授予特性的经典故障）。

---

## 8. `fvtt_build_document` 支持的 `kind` 简表

调用示例：`fvtt_build_document({ kind, spec, autoFixIcons: true, strictIcons: false })`

| `kind` | 对应文档 | 常见 `spec` 关键字段 |
| :--- | :--- | :--- |
| `monster` / `npc` | NPC 怪物 | `name`, `cr`, `type`, `size`, `ac`, `hp`, `abilities`, `movement`, `senses`, `actions[]`（简写武器攻击/豁免/施法）, `traits[]` |
| `pc` / `character` | PC 最小骨架 | `name`, `abilities`, `biography`, `img`（**不填派生值**） |
| `spell` | 法术 | `name`, `level`, `school`, `activation`, `duration`, `range`, `target`, `description`, `aura?`, `automationTemplate?` |
| `weapon` / `equipment` / `consumable` / `loot` | 物品 | `name`, `rarity`, `weight`, `price`, `properties`, `uses`, `activities`, `effects`, `automationTemplate?` |
| `feat` | 专长/特性 | `name`, `featType`, `requirements`, `uses`, `activities`, `effects`, `advancement`, `automationTemplate?` |
| `subclass` / `class` / `race` / `background` | 职业/起源 | `name`, `identifier`, `classIdentifier?`, `spellcasting?`, `advancement`, `description` |

不确定某具体字段时，先调 `fvtt_lookup_reference({ category: "official_yaml" | "golden", query: "..." })` 对照官方样例再构建。
