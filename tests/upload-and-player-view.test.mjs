import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startHub } from '../bridge-hub/hub.mjs';
import { summarizeChatMessage } from '../module/scripts/handlers/player-actions.mjs';
import { computeTactics } from '../module/scripts/handlers/spatial.mjs';
import {
  buildActorSummaryObject,
  formatActorSummaryMarkdown,
  getSpellPrepInfo,
} from '../module/scripts/handlers/sheet-summary.mjs';

// 1x1 透明 PNG
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('POST /assets/upload and HTTP token auth', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'fvtt-upload-test-'));
  const hub = await startHub({
    port: 0,
    token: 'test-tok',
    allowLocalNoToken: false,
    uploadDir: tmpDir,
    uploadRelPrefix: 'fvtt-bridge-uploads',
  });
  try {
    const h = await fetch(`${hub.url}/health`);
    assert.equal(h.status, 200);

    const noTokRpc = await fetch(`${hub.url}/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'world.status' }),
    });
    assert.equal(noTokRpc.status, 401);

    const noTokUp = await fetch(`${hub.url}/assets/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'a.png', dataBase64: TINY_PNG_B64 }),
    });
    assert.equal(noTokUp.status, 401);

    const okUp = await fetch(`${hub.url}/assets/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bridge-Token': 'test-tok' },
      body: JSON.stringify({
        filename: 'hero-avatar.png',
        subdir: '头像',
        mimeType: 'image/png',
        dataBase64: `data:image/png;base64,${TINY_PNG_B64}`,
      }),
    });
    assert.equal(okUp.status, 200);
    const upJson = await okUp.json();
    assert.equal(upJson.ok, true);
    assert.equal(upJson.relPath, 'fvtt-bridge-uploads/头像/hero-avatar.png');
    const saved = join(tmpDir, '头像', 'hero-avatar.png');
    assert.equal(existsSync(saved), true);
    assert.equal(readFileSync(saved).length, Buffer.from(TINY_PNG_B64, 'base64').length);

    const badExt = await fetch(`${hub.url}/assets/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bridge-Token': 'test-tok' },
      body: JSON.stringify({ filename: 'evil.exe', dataBase64: TINY_PNG_B64 }),
    });
    assert.equal(badExt.status, 400);
    assert.equal((await badExt.json()).error.code, 'INVALID_FILE_TYPE');

    const badSub = await fetch(`${hub.url}/assets/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bridge-Token': 'test-tok' },
      body: JSON.stringify({ filename: 'ok.png', subdir: '../evil', dataBase64: TINY_PNG_B64 }),
    });
    assert.equal(badSub.status, 400);
    assert.equal((await badSub.json()).error.code, 'INVALID_SUBDIR');
  } finally {
    await hub.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('enforcePlayerView anti-spoiler filtering hides hidden tokens and whispers', () => {
  const tacPlayer = computeTactics({
    gridSize: 100,
    gridDistance: 5,
    walls: [],
    tokens: [
      { id: 't1', name: 'PC', x: 0, y: 0, hidden: false },
      { id: 't2', name: 'Ambush', x: 100, y: 0, hidden: true },
    ],
    viewerTokenId: 't1',
    isGM: false,
  });
  assert.equal(tacPlayer.targets.length, 0);

  const tacGm = computeTactics({
    gridSize: 100,
    gridDistance: 5,
    walls: [],
    tokens: [
      { id: 't1', name: 'PC', x: 0, y: 0, hidden: false },
      { id: 't2', name: 'Ambush', x: 100, y: 0, hidden: true },
    ],
    viewerTokenId: 't1',
    isGM: true,
  });
  assert.equal(tacGm.targets.length, 1);

  const secret = summarizeChatMessage(
    { id: 'm1', whisper: ['gm-id'], content: 'secret trap', speaker: { alias: 'GM' } },
    { viewerUserId: 'player-id', isGM: false },
  );
  assert.equal(secret, null);
  const visible = summarizeChatMessage(
    { id: 'm2', whisper: ['gm-id', 'player-id'], content: 'for you', speaker: { alias: 'GM' } },
    { viewerUserId: 'player-id', isGM: false },
  );
  assert.ok(visible);
});

test('getSpellPrepInfo and buildActorSummaryObject detect homebrew subclass and spell prep state', () => {
  assert.equal(getSpellPrepInfo({ type: 'spell', system: { level: 0 } }).prepared, true);
  assert.equal(getSpellPrepInfo({ type: 'spell', system: { level: 2, prepared: 0 } }).prepared, false);
  assert.equal(getSpellPrepInfo({ type: 'spell', system: { level: 2, prepared: 1 } }).prepared, true);
  assert.equal(getSpellPrepInfo({ type: 'spell', system: { level: 2, prepared: 2 } }).prepState, 'always');
  assert.equal(getSpellPrepInfo({ type: 'spell', system: { level: 2, method: 'innate', prepared: 0 } }).prepared, true);
  assert.equal(getSpellPrepInfo({ type: 'spell', system: { level: 2 } }, 'character').prepared, false);
  assert.equal(getSpellPrepInfo({ type: 'spell', system: { level: 2 } }, 'npc').prepared, true);
  assert.equal(getSpellPrepInfo({ type: 'spell', system: { level: 3, prepared: 0 } }, 'npc').prepared, true);

  const summary = buildActorSummaryObject({
    id: 'a1',
    name: 'TestHero',
    type: 'character',
    system: { details: { level: 3 }, attributes: { hp: { value: 27, max: 27 } } },
    items: [
      { id: 'c1', name: '吟游诗人', type: 'class', system: { identifier: 'bard', levels: 3 } },
      // 私设子职故意不填 classIdentifier，必须照样检出
      { id: 's1', name: '风流学院', type: 'subclass', system: { identifier: 'college-of-gallantry' } },
      { id: 'r1', name: '幻身灵', type: 'race' },
      { id: 'b1', name: '艺人', type: 'background' },
      { id: 'sp1', name: '定身类人', type: 'spell', system: { level: 2, prepared: 0 } },
      { id: 'sp2', name: '治愈真言', type: 'spell', system: { level: 1, prepared: 1 } },
    ],
  });
  assert.equal(summary.classes.length, 1);
  assert.equal(summary.classes[0].name, '吟游诗人');
  assert.equal(summary.subclasses.length, 1);
  assert.equal(summary.subclasses[0].name, '风流学院');
  assert.equal(summary.race, '幻身灵');
  assert.equal(summary.background, '艺人');
  assert.equal(summary.spells.find((x) => x.name === '定身类人').prepared, false);
  assert.equal(summary.spells.find((x) => x.name === '治愈真言').prepared, true);

  const md = formatActorSummaryMarkdown(summary);
  assert.match(md, /吟游诗人 3级（风流学院）/);
  assert.match(md, /幻身灵/);
});
