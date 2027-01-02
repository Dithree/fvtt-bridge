import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildTtrpgResidentPrompt,
  compactRawDocumentResponse,
  createFvttEventDigest,
  createTtrpgSessionManager,
  deleteTacticalCard,
  formatSpeakerLabel,
  listTacticalCards,
  readTacticalCard,
  saveTacticalCard,
} from '../bot-sdk/index.mjs';
import { FVTT_PLAYER_TOOLS, callFvttPlayerTool } from '../mcp-server/player-tool-specs.mjs';
import { FVTT_BRIDGE_TOOLS, callFvttBridgeTool } from '../mcp-server/tool-specs.mjs';

test('doc-compact: strips noisy flags, indexes Actor items, filters itemFilter, and caps under maxChars', () => {
  const bigItems = Array.from({ length: 40 }, (_, i) => ({
    _id: `item${String(i).padStart(12, '0')}`,
    name: i === 5 ? '炽焰长剑' : `杂物物品_${i}`,
    type: 'weapon',
    _stats: { coreVersion: '13.351' },
    ownership: { default: 0 },
    flags: { 'tidy5e-sheet': { giant: 'x'.repeat(200) }, 'midi-qol': { onUseMacroName: '[pass]ActivityMacro' } },
    system: {
      identifier: i === 5 ? 'flame-blade' : `junk-${i}`,
      equipped: i === 5,
      description: { value: '<p>' + '说明文字'.repeat(180) + '</p>' },
      uses: { value: 2, max: 3 },
    },
  }));
  const res = {
    ok: true,
    result: {
      docType: 'Actor',
      raw: {
        _id: 'actor12345678901',
        name: '测试战士',
        prototypeToken: { name: '测试战士', actorLink: true, disposition: 1, texture: { src: 'icons/svg/mystery-man.svg' }, light: { dim: 0 } },
        items: bigItems,
        effects: [],
      },
    },
  };

  const full = compactRawDocumentResponse(res, { fullRaw: true });
  assert.equal(full, res, 'fullRaw=true 必须原样透传');

  const compacted = compactRawDocumentResponse(res, { itemFilter: 'flame-blade', maxChars: 7500 });
  assert.equal(compacted.ok, true);
  assert.equal(compacted.compacted, true);
  assert.equal(compacted.itemsCompacted, true);
  assert.equal(compacted.result.matchedItems.length, 1);
  assert.equal(compacted.result.matchedItems[0].name, '炽焰长剑');
  assert.equal(compacted.result.matchedItems[0].flags['tidy5e-sheet'], undefined, '非自动化 UI flags 应被剥离');
  assert.equal(compacted.result.matchedItems[0].flags['midi-qol'].onUseMacroName, '[pass]ActivityMacro');
  assert.ok(JSON.stringify(compacted).length <= 7600, `压缩结果不应严重超过 7500 字符，实际 ${JSON.stringify(compacted).length}`);
});

test('event-digest: filters self echo/hp_update/sentinel -100, keeps first spell card, triggers LA window', () => {
  const immediates = [];
  const digests = [];
  let nowTs = 1000;
  let la = { actorName: '红龙', remaining: 3, max: 3 };
  const digest = createFvttEventDigest({
    onImmediate: (ev) => immediates.push(ev),
    onDigest: (d) => digests.push(d),
    selfUserNames: ['BotUser'],
    debounceMs: 0,
    getLegendaryState: () => ({ ...la }),
    resetLegendaryActions: () => { la.remaining = la.max; },
    now: () => nowTs,
  });

  // 1. 说话人标签：选中怪物发言标成「怪物（真实账号）」
  assert.equal(
    formatSpeakerLabel({ speaker: { alias: '地精斥候' }, authorName: 'GM_Alice' }),
    '地精斥候（GM_Alice）',
  );

  // 2. HP 更新重复卡直接丢弃
  assert.equal(
    digest.handleEvent('chat.message', { id: 'hp1', authorName: 'GM', isSystemCard: true, isHpUpdateCard: true, content: 'HP 更新 - 10' }).action,
    'dropped_hp_update',
  );

  // 3. 首张敌方法术卡走 digest 保反应窗口，短时重复子射线卡进被动缓冲
  assert.equal(
    digest.handleEvent('chat.message', { id: 'sp1', authorName: 'Mage', speaker: { alias: '邪术师' }, isSystemCard: true, cardType: 'spell', cardTitle: '魔能爆', content: '魔能爆 1环' }).action,
    'digest',
  );
  assert.equal(
    digest.handleEvent('chat.message', { id: 'sp2', authorName: 'Mage', speaker: { alias: '邪术师' }, isSystemCard: true, cardType: 'spell', cardTitle: '魔能爆', content: '魔能爆 1环' }).action,
    'passive',
  );

  // 4. 自回声过滤
  digest.recordSelfAction({ actorId: 'botA', tokenId: 'tokA' });
  assert.equal(
    digest.handleEvent('midi.roll_complete', { actorId: 'botA', tokenId: 'tokA', itemName: '斩击', damageTotal: 12 }).action,
    'ignored_self_echo',
  );

  // 5. 他方纯豁免法术过滤 -100 哨兵与 hasSave=false 误报
  digest.handleEvent('midi.roll_complete', { actorId: 'enemy1', actorName: '巫妖', itemName: '火球术', attackTotal: -100, hasSave: false, failedSaveCount: 2, damageTotal: 28 });
  const fireLine = digests[digests.length - 1].text;
  assert.ok(!fireLine.includes('-100'), '不得出现 -100 哨兵值');
  assert.ok(!fireLine.includes('豁免失败'), 'hasSave=false 不得误报豁免失败');

  // 6. 他方回合刚结束触发传奇动作窗口必醒；自己 end_turn 后切回玩家回合进被动缓冲
  digest.handleEvent('combat.turn_change', {
    round: 2,
    previousName: '战士',
    previousIsMine: false,
    name: '法师',
    activeActorType: 'character',
    tokens: [{ name: '战士', gx: 3, gy: 4 }, { name: '红龙', gx: 6, gy: 7 }],
  });
  assert.ok(immediates.some((e) => e.event === 'legendary.window' && e.text.includes('3/3')));
  assert.ok(digests[digests.length - 1].text.includes('战士(3,4)'));

  digest.recordSelfEndTurn();
  nowTs += 1000;
  la = { actorName: '红龙', remaining: 0, max: 3 };
  assert.equal(
    digest.handleEvent('combat.turn_change', { round: 2, previousName: '红龙', previousIsMine: true, name: '游侠', activeActorType: 'character' }).action,
    'passive',
  );

  // 7. 轮到自己回合自动重置传奇动作点数
  digest.handleEvent('combat.my_turn', { round: 3, actorName: '红龙' });
  assert.equal(la.remaining, 3);
  assert.ok(immediates.some((e) => e.event === 'combat.my_turn' && e.text.includes('3/3')));

  digest.destroy();
});

test('tactics-store & ttrpg-session: CRUD cards, resident prompt, IDLE->LOOKUP->TTRPG_ACTIVE upgrade, LA tracker', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fvtt-tactics-test-'));
  try {
    const saved = saveTacticalCard(dir, '沼泽黑龙', '- 开场吐息，之后升空游走。');
    assert.equal(saved.name, '沼泽黑龙');
    assert.equal(listTacticalCards(dir).length, 1);
    assert.ok(readTacticalCard(dir, '黑龙').content.includes('吐息'));

    const prompt = buildTtrpgResidentPrompt({
      tacticsDir: dir,
      activeActorNames: ['沼泽黑龙'],
      legendaryState: { actorName: '沼泽黑龙', remaining: 2, max: 3 },
    });
    assert.ok(prompt.includes('沼泽黑龙'));
    assert.ok(prompt.includes('2/3'));
    assert.ok(prompt.includes('开场吐息'));
    assert.equal(deleteTacticalCard(dir, '沼泽黑龙'), true);

    const launches = [];
    const stops = [];
    const fakeBot = {
      launchPlayer: async (opts) => {
        launches.push(opts);
        return { ok: true, launchId: `l-${launches.length}`, session: { sessionId: `s-${launches.length}`, userName: 'AI-PL', worldId: 'w1' } };
      },
      stopPlayer: async (opts) => { stops.push(opts); return { ok: true }; },
      rawRpc: async (action, params, opts) => ({ ok: true, result: { action, params, sessionId: opts.target.sessionId } }),
      on: () => () => {},
      subscribeEvents: () => {},
    };
    const mgr = createTtrpgSessionManager({ bot: fakeBot, user: 'AI-PL', tacticsDir: dir, idleSec: 0, ttrpgIdleSec: 0, debounceMs: 0 });
    assert.equal(mgr.status().mode, 'IDLE');
    await mgr.ensureConnected('lookup');
    assert.equal(mgr.status().mode, 'LOOKUP');
    assert.equal(launches[0].canvas, false);

    // 升级到 TTRPG_ACTIVE 会先下线旧无画布会话再开 canvas: true
    await mgr.ensureConnected('ttrpg');
    assert.equal(mgr.status().mode, 'TTRPG_ACTIVE');
    assert.equal(stops.length, 1);
    assert.equal(launches[1].canvas, true);

    mgr.setLegendary('沼泽黑龙', 3);
    assert.equal(mgr.consumeLegendary(1).remaining, 2);
    assert.equal(mgr.resetLegendary().remaining, 3);

    const rpcRes = await mgr.rpc('player.use_action', { actorId: 'a1', tokenId: 't1' });
    assert.equal(rpcRes.ok, true);
    assert.equal(mgr.eventDigest.handleEvent('midi.roll_complete', { actorId: 'a1', tokenId: 't1', itemName: '爪击' }).action, 'ignored_self_echo');

    await mgr.leave('done');
    assert.equal(mgr.status().mode, 'IDLE');
    mgr.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP schemas expose v1.7.0–v1.8.0 combat, compact, and tactics card options', async () => {
  const moveProps = FVTT_PLAYER_TOOLS.find((t) => t.name === 'fvtt_bot_move_token').inputSchema.properties;
  assert.ok(moveProps.towardTokenId && moveProps.stopDistanceFt && moveProps.maxMoveFt && moveProps.snapToGrid);

  const actProps = FVTT_PLAYER_TOOLS.find((t) => t.name === 'fvtt_bot_use_action').inputSchema.properties;
  assert.ok(actProps.strictPrepared && actProps.allowUnprepared && actProps.attackMode && actProps.scaling && actProps.templateUuid && actProps.keepTemplate);

  const ctxProps = FVTT_PLAYER_TOOLS.find((t) => t.name === 'fvtt_bot_get_context').inputSchema.properties;
  const chatProps = FVTT_PLAYER_TOOLS.find((t) => t.name === 'fvtt_bot_chat_log').inputSchema.properties;
  assert.ok(ctxProps.enforcePlayerView && chatProps.enforcePlayerView);

  const gmPrepProps = FVTT_BRIDGE_TOOLS.find((t) => t.name === 'fvtt_gm_prep').inputSchema.properties;
  assert.ok(gmPrepProps.combatOp.enum.includes('start_all') && gmPrepProps.combatOp.enum.includes('set_defeated'));
  assert.ok(gmPrepProps.tokenId && gmPrepProps.defeated);

  const docProps = FVTT_BRIDGE_TOOLS.find((t) => t.name === 'fvtt_get_document').inputSchema.properties;
  assert.ok(docProps.parentActorId && docProps.parentActorName && docProps.itemFilter && docProps.compact && docProps.fullRaw);

  // 端到端测 fvtt_get_document(compact=true) 与 fvtt_bot_tactics 战术卡 CRUD
  const compactRes = await callFvttBridgeTool('fvtt_get_document', { mode: 'raw', compact: true, docType: 'Actor', id: 'a1' }, {
    hub: {
      rpc: async () => ({
        ok: true,
        result: { docType: 'Actor', raw: { _id: 'a1', name: 'Test', items: [{ _id: 'i1', name: 'Sword', type: 'weapon', system: { equipped: true } }] } },
      }),
    },
  });
  assert.equal(compactRes.itemsCompacted, true);

  const dir = mkdtempSync(join(tmpdir(), 'fvtt-mcp-tactics-'));
  try {
    const saved = await callFvttPlayerTool('fvtt_bot_tactics', { op: 'save_card', tacticsDir: dir, monsterName: '灰烬领主', content: '优先点杀后排' });
    assert.equal(saved.ok, true);
    const listed = await callFvttPlayerTool('fvtt_bot_tactics', { op: 'list_cards', tacticsDir: dir });
    assert.equal(listed.cards.length, 1);
    const rp = await callFvttPlayerTool('fvtt_bot_tactics', { op: 'resident_prompt', tacticsDir: dir, activeActorNames: ['灰烬领主'] });
    assert.ok(rp.prompt.includes('优先点杀后排'));
    const del = await callFvttPlayerTool('fvtt_bot_tactics', { op: 'delete_card', tacticsDir: dir, monsterName: '灰烬领主' });
    assert.equal(del.deleted, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
