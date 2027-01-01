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
