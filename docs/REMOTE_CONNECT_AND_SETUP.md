# 远程连接与跨平台设置指南（方案 B：本机 SSH 回环隧道）

> 适用版本：`fvtt-bridge v1.7.3+`  
> 目标：在不改动云端 Foundry 容器、不干扰云端 QQ Bot（`fvtt-bridge-hub.service`）的前提下，让你的电脑浏览器、Antigravity 与 DeepSeek Harness（DSH）安全、稳定地连接到远程 FVTT 服务器。

---

## 1. 为什么需要方案 B？（Chrome 142+/159 本地网络拦截）

Chrome 142+（含 159）默认强制启用 **Local Network Access / Private Network Access（LNA/PNA）**：  
当你用浏览器直接打开公网地址 `http://<YOUR_FVTT_SERVER_IP>:30000` 时，页面内的 `fvtt-bridge` 模块尝试连向你电脑本机的 `ws://127.0.0.1:30990/ws`，会被浏览器直接拦截（甚至不会发出 TCP 包）。

**方案 B 的做法**：在本机启动一条轻量的 SSH 本地端口转发：

```text
你的本机浏览器 ── http://127.0.0.1:30000 ──(SSH 隧道)──> 云端 127.0.0.1:30000 (Foundry)
     │
     └─ ws://127.0.0.1:30990/ws ──> 本机 Bridge Hub ──> Antigravity / DSH
```

- 浏览器页面与本机 Hub 同属 `127.0.0.1` 回环地址，**100% 绕过 Chrome LNA/PNA 拦截**。
- **0 额外云端内存开销**，不需要开放任何公网新端口，也不用给 Foundry 配反向代理。
- **与云端 Bot 物理隔离**：云端独立运行的 `fvtt-bridge-hub.service` 与你的本机 Hub 互不干扰。

---

## 2. 常见问题：我已经登录了，它能同时再登录吗？

**同一账号不能“双开同时在线”，但完全不需要双开。**

- Foundry VTT 对**同一个账号**同一时刻只保留一个活跃会话；如果你用 `[gm]xxx` 同时在 `http://<YOUR_FVTT_SERVER_IP>:30000` 和 `http://127.0.0.1:30000` 登录，后登录的标签页会把前一个顶掉。
- **推荐做法（单标签无缝切换）**：直接把浏览器的书签换成 `http://127.0.0.1:30000`（关闭原公网 IP 标签页），继续用你自己的 GM 账号正常跑团与操作，AI 就直接复用你这一个页面——**0 额外账号、0 密码配置**。
- **如果你确实需要同时双开（或给 AI 独立身份）**：在 Foundry `User Management` 中单独建一个/启用一个专用账号（例如 `mcp-api`，设角色为 **Assistant GM `role=3`**），主浏览器继续用你的 GM 账号，另一个浏览器/无头窗口用 `mcp-api` 登录。

---

## 3. Foundry 用户账号配置速查

| 使用场景 | 推荐账号与角色 | 关键设置 |
| :--- | :--- | :--- |
| 日常 GM 备团 + Antigravity/DSH 协作 | 你自己的 GM 账号（`role=4`） | 浏览器改开 `http://127.0.0.1:30000`，在 Foundry「模组设置 → FVTT Bridge」勾选 `Auto Connect`（本机 `Auth Token` 留空） |
| 需要双开或独立 AI 操作员身份 | 专用账号如 `mcp-api`（Assistant GM `role=3`） | 不与人类 GM 顶号；如需无头连接，密码只写在本机 gitignored `.env` 的 `FVTT_PLAYER_PASSWORD` |
| AI 玩家（AI-PL）下场跑团 | 独立玩家账号（`role=1/2`） | **必须在 User Management 绑定 `game.user.character`**（否则不会触发 `combat.my_turn`）；查询侧传 `enforcePlayerView: true` 防剧透 |

---

## 4. 三端统一设置入口（同步配置本机 `.env`）

| 平台 | 打开方式 | 能做什么 |
| :--- | :--- | :--- |
| **Antigravity** | 侧边栏 `+` 菜单或左侧全局导航 → **`FVTT Bridge 设置`**（也可调用 `fvtt_settings_panel`） | 查看实时 Hub/会话/SSH 隧道/FVTT 状态、一键启停隧道、复制本机地址、编辑并保存 `.env` 白名单配置 |
| **DeepSeek Harness (DSH)** | 插件配置页 → **`@local/dsh-fvtt-bridge`** | 原生配置 `sshTarget`、`sshIdentityFile`、`sshPort`、`tunnelLocalPort`、`tunnelRemoteHost`、`tunnelRemotePort`、`autoStartTunnel`、`defaultFolder`、`uploadRelPrefix`、`preferredPacks`、`toolkitRoot` |
| **任意浏览器（兜底直开）** | 打开 **`http://127.0.0.1:30990/settings`**（或 `/`） | 与 Antigravity 面板同一套 UI，支持脱离编辑器独立查看状态与启停隧道 |

> **安全边界**：设置页和 `fvtt_bridge_settings` 工具**绝不回传、绝不覆写** `FVTT_BRIDGE_TOKEN` 或 `FVTT_PLAYER_PASSWORD`，仅显示「已配置（脱敏隐藏）/ 未设置」，并原位保留 `.env` 中原有注释与密钥。

---

## 5. 本机 `.env` 关键参数模板

```dotenv
# 方案 B：SSH 本地回环隧道
FVTT_SSH_TARGET=root@<YOUR_FVTT_SERVER_IP>
FVTT_SSH_IDENTITY_FILE=~/.ssh/fvtt_key
FVTT_SSH_PORT=22
FVTT_TUNNEL_LOCAL_PORT=30000
FVTT_TUNNEL_REMOTE_HOST=127.0.0.1
FVTT_TUNNEL_REMOTE_PORT=30000
FVTT_AUTO_START_TUNNEL=true

# 免手动 /join 无头自动登录（推荐专用 Assistant GM，避免与主浏览器顶号）
FVTT_HEADLESS_USER=mcp-api
FVTT_HEADLESS_ROLE=auto
FVTT_AUTO_HEADLESS_LOGIN=true
FVTT_HEADLESS_CANVAS=false
FVTT_HEADLESS_IDLE_SEC=0
FVTT_PLAYER_PASSWORD=

# 常用默认落点（可选）
FVTT_DEFAULT_FOLDER=
FVTT_UPLOAD_REL_PREFIX=fvtt-bridge-uploads
FVTT_PREFERRED_PACKS=dnd5e_collection_2024,dnd-forge-artificer,dnd-heroes-faerun
```

### 5.1 免手动 `/join` 无头自动登录说明（v1.7.3）

- **触发时机**：开启 `FVTT_AUTO_HEADLESS_LOGIN=true` 并配置 `FVTT_HEADLESS_USER` 后，本机 Hub 启动时（以及首次 `POST /rpc` 遇到 `NO_SESSION` 时）会先确保 SSH 隧道连通，再用本机 Chrome/Edge 无头登录该专用账号，免去每次重载手动点 `/join`。
- **防顶号与防错登**：如果显式指定的账号在 `/join` 下拉框不存在，无头客户端会直接报错退出，**绝不会**回退误登其他用户。
- **密码安全边界**：`FVTT_PLAYER_PASSWORD` 仅保存在本机 gitignored `.env`，设置页仅支持只写保存或清空，任何 HTTP/MCP 响应与 `mcp_config.json` / `.local-paths.json` 均不会回传或写入明文密码。
- **HTTP 控制端点**：`GET /headless/status`、`POST /headless/start`、`POST /headless/stop`（非回环模式同样受 Token 鉴权保护）。

---

## 6. 同步到 Antigravity 与 DSH 的命令

改完 `fvtt-bridge/` 仓库内插件或技能后运行：

```powershell
npm run sync:plugins        # 同步 AGY 插件、DSH 插件与 DSH 全局技能
npm run sync:plugins:check  # SHA256 漂移校验（退出码 0 表示完全一致）
```

---

## 7. 常见排错

| 现象 | 原因 | 解决 |
| :--- | :--- | :--- |
| 点击「启动 SSH 隧道」提示认证失败 / 超时 | 本机未配置免密 SSH 私钥，或 `FVTT_SSH_IDENTITY_FILE` 路径不对 | 先在终端确认 `ssh -i ~/.ssh/fvtt_key -o BatchMode=yes root@<YOUR_FVTT_SERVER_IP> echo ok` 通畅 |
| 隧道已通但 `30000` 端口冲突 | 本机已运行了本地 Foundry 或其他程序占用了 `30000` | 将 `FVTT_TUNNEL_LOCAL_PORT` 改为 `30001` 并改开 `http://127.0.0.1:30001` |
| 打开 `http://127.0.0.1:30000` 后 Hub 仍显示 0 会话 | Foundry 浏览器内 `Auto Connect` 未勾，或 `Auth Token` 残留非空旧值 | 打开 Foundry「模组设置 → FVTT Bridge」，设 `Hub URL = ws://127.0.0.1:30990/ws`、`Auth Token` 留空、勾选 `Auto Connect` 并刷新 |
| 改完 `.env` 但 Antigravity 侧栏看不到「FVTT Bridge 设置」 | MCP 进程仍在旧版本内存里 | 重载 Antigravity / DSH MCP 服务，或先用浏览器打开 `http://127.0.0.1:30990/settings` |
