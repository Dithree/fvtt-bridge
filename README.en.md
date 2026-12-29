# fvtt-bridge

**[English](README.en.md) | [中文](README.md)**

> **Universal Foundry VTT v13 Bridge & AI-PL Automation Suite** — Connect any MCP client or LLM agent (Claude Desktop, Cursor, DeepSeek Harness, Antigravity, or custom bots) to Foundry VTT as a **GM prep factory** or an **AI-PL (AI Player)** that moves tokens, attacks, casts spells, rolls checks, captures tactical screenshots, and roleplays naturally.

## Key Features

- **Works Without Midi-QOL (`vanilla-resolver`)**: Uses Midi-QOL when installed; in vanilla `dnd5e` worlds, automatically falls back to real Foundry dice rolls with deterministic hit, crit, and damage calculation (applies HP directly as GM, or posts a chat prompt card for the GM as a player—never escalating privileges).
- **Horde & Multi-Creature Combat Trio**:
  - `fvtt_bot_batch_act`: Batch multiple tokens' moves, attacks, spells, and turn-ending in one RPC round-trip.
  - `mobRule`: Optional DMG Mob Attacks table resolution for large groups of homogeneous minions.
  - `fvtt_bot_plan_horde`: Lightweight tactical subagent using a cheap model for mixed enemy groups (with offline heuristic fallback).
- **Smart Tactical Screenshots**: `fvtt_bot_screenshot` auto-crops around active combatants (`combat` mode) so huge battlemaps never blow up memory.
- **Persona & Cost-Saving Runtime (Unified `.env`)**: Portable 3-layer persona template (default ON), Brain-Mouth Split hiding `<thought>` (default ON), Silent Gate with zero-cost keyword fast-pass & message coalescing (default ON), and optional Multi-Group Isolation (default OFF).
- **Multi-Host Support**: Foundry VTT v13 module + local Hub + physically isolated GM & Player MCP servers (20 safe player tools) + optional SealDice (`aiplugin4`) Chinese chat-bot adapter.

## Quick Start

Requires **Node.js >= 20** (zero third-party npm runtime dependencies).

```bash
cp .env.example .env
# Edit .env (bilingual EN/ZH comments included) for FVTT_BRIDGE_TOKEN and LLM_* settings.
```

| Variable | Default | Description |
|---|---|---|
| `PERSONA_ENABLED` | `true` | Portable 3-layer persona template |
| `BRAIN_MOUTH_SPLIT_ENABLED` | `true` | Hides `<thought>`, outputs clean RP/speech |
| `SILENT_GATE_ENABLED` | `true` | Cost-saving Silent Gate (customizable model & prompt) |
| `FVTT_SCREENSHOT_ENABLED` | `true` | Tactical battlefield screenshot capture |
| `MULTI_GROUP_ISOLATION_ENABLED` | `false` | Per-group context & tactical state isolation |
| `FVTT_VANILLA_FALLBACK` | `true` | Native Foundry fallback when Midi-QOL is absent |
| `FVTT_MOB_RULE` | `false` | DMG Mob Attacks batch resolution |
| `FVTT_TACTICAL_SUBAGENT` | `true` | Lightweight tactical subagent for horde planning |

1. Copy `module/` into Foundry VTT's `Data/modules/fvtt-bridge/` and enable it in your world.
2. Start the Hub: `npm run hub`
3. Connect your host:
   - **Player-Isolated MCP (AI-PL)**: `npm run mcp:player` (20 safe player tools)
   - **GM Automation MCP**: `npm run mcp`
   - **Optional SealDice Adapter**: `npm run sealdice:bridge` (see [`sealdice/README.md`](sealdice/README.md))

## Self-Test

```bash
npm test
```

## Acknowledgements

- **[Foundry VTT](https://foundryvtt.com/), [dnd5e](https://github.com/foundryvtt/dnd5e), and [Midi-QOL](https://gitlab.com/tposney/midi-qol)**: Virtual tabletop engine and D&D 5e automation ecosystem.
- **[MaiBot](https://github.com/MaiM-with-u/MaiBot)**: Inspiration for the 3-layer persona template, brain-mouth split, and natural chat expression.
- **[SealDice](https://github.com/sealdice/sealdice-core) and [aiplugin4](https://github.com/baiyu-yu/plug-in)**: Optional Chinese TRPG dice-bot runtime and `registerTool` specification.
- **AI Assistants**: The architecture, implementation, and documentation of this project were developed with assistance from AI coding assistants including Gemini and DeepSeek.

## License

[MIT](LICENSE)
