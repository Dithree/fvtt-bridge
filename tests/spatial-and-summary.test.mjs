import assert from 'node:assert/strict';
import test from 'node:test';
import { buildActorSummaryObject, formatActorSummaryMarkdown } from '../module/scripts/handlers/sheet-summary.mjs';
import {
  computeDistanceFt,
  computeTactics,
  findGridPathAStar,
  isLineOfSightBlocked,
  segmentsIntersect,
} from '../module/scripts/handlers/spatial.mjs';

test('spatial: segmentsIntersect & walls (normal / open door / closed door / one-way)', () => {
  assert.equal(segmentsIntersect(0, 50, 200, 50, 100, 0, 100, 100), true);
  assert.equal(segmentsIntersect(0, 50, 80, 50, 100, 0, 100, 100), false);

  const normalWall = { c: [100, 0, 100, 200], sight: 20, move: 20, door: 0, ds: 0, dir: 0 };
  const openDoor = { c: [100, 0, 100, 200], sight: 20, move: 20, door: 1, ds: 1, dir: 0 };
  const closedDoor = { c: [100, 0, 100, 200], sight: 20, move: 20, door: 1, ds: 0, dir: 0 };
  // 垂直向下线段 (100,0)->(100,200)：向量 (0,200)。屏幕坐标系 Y 向下时：
  // x=150 位于向量左侧 (cross=-10000 < 0)；x=50 位于向量右侧 (cross=+10000 > 0)
  const oneWayLeft = { c: [100, 0, 100, 200], sight: 20, move: 20, door: 0, ds: 0, dir: 1 };

  assert.equal(isLineOfSightBlocked(50, 50, 150, 50, [normalWall], 'sight'), true);
  assert.equal(isLineOfSightBlocked(50, 50, 150, 50, [openDoor], 'sight'), false);
  assert.equal(isLineOfSightBlocked(50, 50, 150, 50, [closedDoor], 'sight'), true);
  assert.equal(isLineOfSightBlocked(150, 50, 50, 50, [oneWayLeft], 'sight'), true);
  assert.equal(isLineOfSightBlocked(50, 50, 150, 50, [oneWayLeft], 'sight'), false);
});

test('spatial: elevation distance and A* path around wall', () => {
  const dist = computeDistanceFt(
    { cx: 50, cy: 50, elevation: 0 },
    { cx: 350, cy: 50, elevation: 20 },
    100,
    5
  );
  assert.equal(dist.horizontalFt, 15);
  assert.equal(dist.elevationDiffFt, 20);
  assert.equal(dist.distanceFt, 25);

  // 垂直墙挡住 (0,1) 与 (2,1)，必须从 y=0 或 y=2 绕行
  const wall = { c: [150, 100, 150, 200], sight: 20, move: 20, door: 0, ds: 0, dir: 0 };
  const path = findGridPathAStar({ cx: 50, cy: 150 }, { cx: 250, cy: 150 }, [wall], { gridSize: 100, gridDistance: 5 });
  assert.equal(path.reachable, true);
  assert.ok(path.distanceFt > 10, `应绕墙行走（实际 ${path.distanceFt} ft）`);

  const tactics = computeTactics({
    gridSize: 100,
    gridDistance: 5,
    walls: [wall],
    tokens: [
      { id: 't1', name: 'PC', x: 0, y: 100, width: 1, height: 1, elevation: 0, disposition: 1 },
      { id: 't2', name: '哥布林', x: 200, y: 100, width: 1, height: 1, elevation: 0, disposition: -1 },
    ],
    viewerTokenId: 't1',
  });
  assert.equal(tactics.targets.length, 1);
  assert.equal(tactics.targets[0].sightBlocked, true);
  assert.equal(tactics.targets[0].path.reachable, true);
});

test('sheet-summary: dnd5e 5.3.3 save object & three-tier fallback (never null->0)', () => {
  const actor = {
    id: 'AbCdEf1234567890',
    name: 'TestHero',
    type: 'character',
    system: {
      details: { level: 5 },
      attributes: {
        prof: 3,
        ac: { value: 12 },
        hp: { value: 29, max: 38, temp: 0 },
        movement: { walk: 30, units: 'ft' },
      },
      abilities: {
        str: { value: 8, mod: -1, save: { value: -1 } },
        dex: { value: 14, mod: 2, save: null, proficient: 0 }, // 回退到 mod=+2
        con: { value: 14, mod: 2, save: { value: null }, proficient: 1 }, // 回退到 mod+prof=+5
        int: { value: 10, mod: 0, save: { value: 0 } },
        wis: { value: 17, mod: 3, save: { value: 6 } },
        cha: { value: 12, mod: 1, save: null, proficient: 0 },
      },
      spells: { spell1: { value: 4, max: 4 }, spell2: { value: 2, max: 3 } },
    },
    items: [
      { id: '1', name: '圣火术', type: 'spell', system: { level: 0 } },
      { id: '2', name: '硬头锤', type: 'weapon', system: {} },
    ],
    effects: [{ id: 'e1', name: '祝福术', disabled: false }],
  };

  const sum = buildActorSummaryObject(actor);
  assert.equal(sum.abilities.str.save, -1);
  assert.equal(sum.abilities.dex.save, 2);
  assert.equal(sum.abilities.con.save, 5);
  assert.equal(sum.abilities.wis.save, 6);
  assert.equal(sum.ac, 12);

  const md = formatActorSummaryMarkdown(sum);
  assert.ok(md.includes('TestHero'));
  assert.ok(md.includes('29/38'));
  assert.ok(md.includes('圣火术'));
  assert.ok(md.includes('祝福术'));
  assert.ok(!md.includes('?'));
});
