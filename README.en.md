# fvtt-bridge

**[English](README.en.md) | [中文](README.md)**

> **Universal Foundry VTT v13 Bridge & Combat Automation Suite** — Connect any MCP client or LLM agent (Claude Desktop, Cursor, DeepSeek Harness, Antigravity, or custom bots) to Foundry VTT as a **GM prep factory** or an **AI-PL (AI Player)** that moves tokens, attacks, casts spells, rolls checks, and captures tactical battlefield screenshots.

> Looking for a group-chat persona runtime (3-layer persona, brain-mouth split, customizable Silent Gate, multi-group isolation) + D&D 2024 Chinese rulebook lookup? See the companion repo **[Dithree/dnd-workbench](https://github.com/Dithree/dnd-workbench)**.

## Key Features

- **Works Without Midi-QOL (`vanilla-resolver`)**: Uses Midi-QOL when installed; in vanilla `dnd5e` worlds, automatically falls back to real Foundry dice rolls with deterministic hit, crit, and damage calculation (applies HP directly as GM, or posts a chat prompt card for the GM as a player—never escalating privileges).
- **Horde & Multi-Creature Combat Trio**:
  - `fvtt_bot_batch_act`: Batch multiple tokens' moves, attacks, spells, and turn-ending in one RPC round-trip.
  - `mobRule`: Optional DMG Mob Attacks table resolution for large groups of homogeneous minions.
  - `fvtt_bot_plan_horde`: Lightweight tactical subagent using a cheap model for mixed enemy groups (with offline heuristic fallback).
- **Smart Tactical Screenshots**: `fvtt_bot_screenshot` auto-crops around active combatants (`combat` mode) so huge battlemaps never blow up memory.
- **Multi-Host Architecture**: Foundry VTT v13 module + local Hub + physically isolated GM & Player MCP servers (20 safe player tools) + optional SealDice (`aiplugin4`) tool/screenshot adapter.

## Quick Start

Requires **Node.js >= 20** (zero third-party npm runtime dependencies).

```bash
cp .env.example .env
# Edit .env (bilingual EN/ZH comments included) for FVTT_BRIDGE_TOKEN and combat/screenshot flags.
```

| Variable | Default | Description |
|---|---|---|
| `FVTT_VANILLA_FALLBACK` | `true` | Native Foundry fallback when Midi-QOL is absent |
| `FVTT_SCREENSHOT_ENABLED` | `true` | Tactical battlefield screenshot capture (`combat` / `full`) |
| `FVTT_TACTICAL_SUBAGENT` | `true` | Lightweight tactical subagent for horde planning |
| `FVTT_MOB_RULE` | `false` | DMG Mob Attacks batch resolution |

1. Copy `module/` into Foundry VTT's `Data/modules/fvtt-bridge/` and enable it in your world.
2. Start the Hub: `npm run hub`
3. Connect your host:
   - **Player-Isolated MCP (AI-PL)**: `npm run mcp:player` (20 safe player tools)
   - **GM Automation MCP**: `npm run mcp`
   - **Optional SealDice Tool/Screenshot Bridge**: `npm run sealdice:bridge` (default `127.0.0.1:8788`)

## Deployment Modes

- **Mode A (Recommended · Split-Host / Client-Side)**: Install **only the frontend `module/`** on your cloud Foundry VTT server (zero Chromium, zero extra RAM, no port-forwarding/tunnel needed). Run `npm run hub` on your own PC (Windows / macOS / Linux) or bot host with `FVTT_URL=https://your-remote-fvtt` and leave `FVTT_UPLOAD_DIR` empty. The headless player reuses your local Chrome/Edge, connects back to `ws://127.0.0.1:30990/ws`, and image/avatar uploads automatically go through Foundry's native `FilePicker.upload` via the `file.upload` RPC.
- **Mode B (Optional · Same-Host / All-in-One Cloud)**: If you do not keep a local PC online and your cloud FVTT host has >= 4 GB RAM, run `fvtt-bridge-hub` alongside Foundry and set `FVTT_UPLOAD_DIR` (`FVTT_UPLOAD_MODE=auto` writes directly to disk).
- **Local SSH Loopback Tunnel & Unified Settings UI (v1.7.2)**: Manage SSH loopback forwarding (`127.0.0.1:30000 -> remote Foundry`) from the Antigravity `FVTT Bridge Settings` panel, DSH plugin config page, or `http://127.0.0.1:30990/settings` to bypass Chrome 142+/159 LNA/PNA blocks. See [docs/REMOTE_CONNECT_AND_SETUP.md](docs/REMOTE_CONNECT_AND_SETUP.md).
- **Headless Auto-Login (v1.7.3)**: Configure a dedicated Assistant GM account (`FVTT_HEADLESS_USER`, `FVTT_HEADLESS_ROLE=auto`) and write-only password (stored strictly in local gitignored `.env`) with `FVTT_AUTO_HEADLESS_LOGIN=true` so the local Hub automatically brings up the tunnel and signs in via headless Chrome/Edge without manual `/join` clicks.
- **Full TTRPG Bot Runtime Middleware (v1.8.0)**: `bot-sdk/` ships zero-dependency `event-digest` (SSE slimming, reaction-safe two-tier delivery, anti-echo), `ttrpg-session` (`IDLE/LOOKUP/TTRPG_ACTIVE` orchestration + legendary action tracker), `tactics-store` (per-monster tactical cards & resident prompt builder), and `doc-compact` (7500-char raw Actor compaction). See [docs/EXTERNAL_BOT_API.md](docs/EXTERNAL_BOT_API.md).

## Self-Test

```bash
npm test
```

## Acknowledgements

- **[Foundry VTT](https://foundryvtt.com/), [dnd5e](https://github.com/foundryvtt/dnd5e), and [Midi-QOL](https://gitlab.com/tposney/midi-qol)**: Virtual tabletop engine and D&D 5e automation ecosystem.
- **[SealDice](https://github.com/sealdice/sealdice-core) and [aiplugin4](https://github.com/baiyu-yu/plug-in)**: Optional Chinese TRPG dice-bot runtime and `registerTool` specification.
- **AI Assistants**: The architecture, implementation, and documentation of this project were developed with assistance from AI coding assistants including Gemini and DeepSeek.

## License

[MIT](LICENSE)
