/**
 * 战术空间纯几何计算模块（scene.tactics）。
 * 严禁在模块顶层访问 window/game/canvas/document，确保 Node 离线单测可直接导入。
 */

function cross(ax, ay, bx, by) {
  return ax * by - ay * bx;
}

function orientation(ax, ay, bx, by, cx, cy) {
  const v = cross(bx - ax, by - ay, cx - ax, cy - ay);
  if (Math.abs(v) < 1e-9) return 0;
  return v > 0 ? 1 : -1;
}

function onSegment(ax, ay, bx, by, px, py) {
  return (
    px >= Math.min(ax, bx) - 1e-9 &&
    px <= Math.max(ax, bx) + 1e-9 &&
    py >= Math.min(ay, by) - 1e-9 &&
    py <= Math.max(ay, by) + 1e-9
  );
}

/** 判定两条闭线段 AB 与 CD 是否严格或边界相交 */
export function segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const o1 = orientation(ax, ay, bx, by, cx, cy);
  const o2 = orientation(ax, ay, bx, by, dx, dy);
  const o3 = orientation(cx, cy, dx, dy, ax, ay);
  const o4 = orientation(cx, cy, dx, dy, bx, by);

  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(ax, ay, bx, by, cx, cy)) return true;
  if (o2 === 0 && onSegment(ax, ay, bx, by, dx, dy)) return true;
  if (o3 === 0 && onSegment(cx, cy, dx, dy, ax, ay)) return true;
  if (o4 === 0 && onSegment(cx, cy, dx, dy, bx, by)) return true;
  return false;
}

/** 判断墙体是否对给定检查类型（sight 或 move）及起点位置产生阻挡 */
export function wallBlocksRay(wall, x1, y1, x2, y2, mode = 'sight') {
  if (!wall || !Array.isArray(wall.c) || wall.c.length < 4) return false;
  // 门已开启（door > 0 且 ds === 1）不挡视线也不挡移动
  if (Number(wall.door) > 0 && Number(wall.ds) === 1) return false;

  const restriction = mode === 'move' ? Number(wall.move ?? 20) : Number(wall.sight ?? 20);
  if (restriction === 0) return false;

  const [wx1, wy1, wx2, wy2] = wall.c;
  if (!segmentsIntersect(x1, y1, x2, y2, wx1, wy1, wx2, wy2)) return false;

  // 单向墙方向判定：dir=1（LEFT）仅从左侧来挡，dir=2（RIGHT）仅从右侧来挡
  const dir = Number(wall.dir || 0);
  if (dir === 1 || dir === 2) {
    const side = cross(wx2 - wx1, wy2 - wy1, x1 - wx1, y1 - wy1);
    // 在屏幕坐标系（Y 向下）下，叉积 > 0 在右，叉积 < 0 在左
    if (dir === 1 && side >= 0) return false;
    if (dir === 2 && side <= 0) return false;
  }

  return true;
}

/** 判定两点之间视线是否被墙体阻挡 */
export function isLineOfSightBlocked(x1, y1, x2, y2, walls = [], mode = 'sight') {
  for (const w of walls) {
    if (wallBlocksRay(w, x1, y1, x2, y2, mode)) {
      return true;
    }
  }
  return false;
}

/** 计算两个 Token 中心之间的水平距离与含高度差的三维距离（单位：尺） */
export function computeDistanceFt(a, b, gridSize = 100, gridDistance = 5) {
  const scale = gridDistance / (gridSize || 100);
  const dxFt = (a.cx - b.cx) * scale;
  const dyFt = (a.cy - b.cy) * scale;
  const horizFt = Math.hypot(dxFt, dyFt);
  const dzFt = Math.abs(Number(a.elevation || 0) - Number(b.elevation || 0));
  const totalFt = Math.hypot(horizFt, dzFt);
  return {
    horizontalFt: Math.round(horizFt * 10) / 10,
    elevationDiffFt: Math.round(dzFt * 10) / 10,
    distanceFt: Math.round(totalFt * 10) / 10,
  };
}

/** 基于规则网格的轻量 A* 绕墙寻路（限制最大探索节点数防卡死） */
export function findGridPathAStar(start, goal, walls = [], {
  gridSize = 100,
  gridDistance = 5,
  maxNodes = 2500,
} = {}) {
  const toCell = (x, y) => [Math.floor(x / gridSize), Math.floor(y / gridSize)];
  const toCenter = (cx, cy) => [cx * gridSize + gridSize / 2, cy * gridSize + gridSize / 2];
  const key = (cx, cy) => `${cx},${cy}`;

  const [sx, sy] = toCell(start.cx, start.cy);
  const [gx, gy] = toCell(goal.cx, goal.cy);
  if (sx === gx && sy === gy) {
    return { reachable: true, steps: 0, distanceFt: 0, path: [[sx, sy]] };
  }

  const startKey = key(sx, sy);
  const goalKey = key(gx, gy);
  const open = [{ cx: sx, cy: sy, k: startKey, g: 0, f: Math.hypot(gx - sx, gy - sy) }];
  const gScore = new Map([[startKey, 0]]);
  const cameFrom = new Map();
  const closed = new Set();

  const dirs = [
    [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
    [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414],
  ];

  let explored = 0;
  while (open.length > 0 && explored < maxNodes) {
    explored += 1;
    // 取 f 最小节点
    let bestIdx = 0;
    for (let i = 1; i < open.length; i += 1) {
      if (open[i].f < open[bestIdx].f) bestIdx = i;
    }
    const cur = open.splice(bestIdx, 1)[0];
    if (cur.k === goalKey) {
      const cells = [];
      let ck = goalKey;
      while (ck) {
        const [px, py] = ck.split(',').map(Number);
        cells.push([px, py]);
        ck = cameFrom.get(ck);
      }
      cells.reverse();
      return {
        reachable: true,
        explored,
        steps: cells.length - 1,
        distanceFt: Math.round(cur.g * gridDistance * 10) / 10,
        path: cells,
      };
    }
    closed.add(cur.k);

    const [ax, ay] = toCenter(cur.cx, cur.cy);
    for (const [dx, dy, cost] of dirs) {
      const nx = cur.cx + dx;
      const ny = cur.cy + dy;
      const nk = key(nx, ny);
      if (closed.has(nk)) continue;

      const [bx, by] = toCenter(nx, ny);
      if (isLineOfSightBlocked(ax, ay, bx, by, walls, 'move')) continue;

      const tentativeG = cur.g + cost;
      const prevG = gScore.get(nk);
      if (prevG === undefined || tentativeG < prevG) {
        cameFrom.set(nk, cur.k);
        gScore.set(nk, tentativeG);
        open.push({ cx: nx, cy: ny, k: nk, g: tentativeG, f: tentativeG + Math.hypot(gx - nx, gy - ny) });
      }
    }
  }

  return { reachable: false, explored, steps: 0, distanceFt: null, path: [] };
}

/** 计算观测者相对于目标列表的战术态势（距离、高度差、视线遮挡、可选寻路） */
export function computeTactics({
  gridSize = 100,
  gridDistance = 5,
  walls = [],
  tokens = [],
  viewerTokenId = null,
  targetTokenIds = null,
  includePaths = true,
  maxRangeFt = 300,
  isGM = true,
} = {}) {
  const norm = tokens.map((t) => {
    const wPx = (Number(t.width || 1)) * gridSize;
    const hPx = (Number(t.height || 1)) * gridSize;
    return {
      id: t.id,
      name: t.name || '',
      actorId: t.actorId || null,
      disposition: t.disposition ?? 0,
      elevation: Number(t.elevation || 0),
      hidden: Boolean(t.hidden),
      x: Number(t.x || 0),
      y: Number(t.y || 0),
      cx: Number(t.x || 0) + wPx / 2,
      cy: Number(t.y || 0) + hPx / 2,
    };
  });

  const viewer = viewerTokenId ? norm.find((t) => t.id === viewerTokenId) : norm[0];
  if (!viewer) {
    return { viewer: null, targets: [], wallCount: walls.length };
  }

  const filterSet = Array.isArray(targetTokenIds) && targetTokenIds.length > 0
    ? new Set(targetTokenIds)
    : null;

  const targets = [];
  for (const tgt of norm) {
    if (tgt.id === viewer.id) continue;
    // 非 GM 玩家严格过滤隐藏 Token，天然防剧透
    if (!isGM && tgt.hidden) continue;
    if (filterSet && !filterSet.has(tgt.id)) continue;

    const dist = computeDistanceFt(viewer, tgt, gridSize, gridDistance);
    if (dist.distanceFt > maxRangeFt && !filterSet) continue;

    const sightBlocked = isLineOfSightBlocked(viewer.cx, viewer.cy, tgt.cx, tgt.cy, walls, 'sight');
    const moveBlocked = isLineOfSightBlocked(viewer.cx, viewer.cy, tgt.cx, tgt.cy, walls, 'move');
    const row = {
      tokenId: tgt.id,
      name: tgt.name,
      actorId: tgt.actorId,
      disposition: tgt.disposition,
      hidden: tgt.hidden,
      ...dist,
      sightBlocked,
      moveBlockedDirect: moveBlocked,
    };
    if (includePaths) {
      row.path = findGridPathAStar(viewer, tgt, walls, { gridSize, gridDistance });
    }
    targets.push(row);
  }

  targets.sort((a, b) => a.distanceFt - b.distanceFt);
  return {
    gridSize,
    gridDistance,
    wallCount: walls.length,
    viewer: {
      tokenId: viewer.id,
      name: viewer.name,
      actorId: viewer.actorId,
      elevation: viewer.elevation,
      cx: viewer.cx,
      cy: viewer.cy,
    },
    targets,
  };
}

/** RPC 入口：scene.tactics（无画布亦可纯数据层运行） */
export async function handleSceneTactics(params = {}) {
  const scene = (params.sceneId ? game.scenes.get(params.sceneId) : null)
    || game.scenes?.active
    || globalThis.canvas?.scene;
  if (!scene) {
    const err = new Error('当前无活跃场景');
    err.code = 'NO_SCENE';
    throw err;
  }

  const gridSize = Number(scene.grid?.size || 100);
  const gridDistance = Number(scene.grid?.distance || 5);
  const walls = Array.from(scene.walls?.values?.() ?? []).map((w) => ({
    c: Array.from(w.c || []),
    sight: w.sight ?? 20,
    move: w.move ?? 20,
    door: w.door ?? 0,
    ds: w.ds ?? 0,
    dir: w.dir ?? 0,
  }));
  const tokens = Array.from(scene.tokens?.values?.() ?? []).map((t) => ({
    id: t.id,
    name: t.name,
    actorId: t.actorId || t.actor?.id || null,
    disposition: t.disposition ?? 0,
    elevation: t.elevation ?? 0,
    hidden: Boolean(t.hidden),
    x: t.x ?? 0,
    y: t.y ?? 0,
    width: t.width ?? 1,
    height: t.height ?? 1,
  }));

  return {
    sceneId: scene.id,
    sceneName: scene.name,
    sceneImage: scene.background?.src || null,
    dimensions: {
      width: Number(scene.width || 0),
      height: Number(scene.height || 0),
    },
    ...computeTactics({
      gridSize,
      gridDistance,
      walls,
      tokens,
      viewerTokenId: params.viewerTokenId || null,
      targetTokenIds: params.targetTokenIds || null,
      includePaths: params.includePaths !== false,
      maxRangeFt: Number(params.maxRangeFt || 300),
      isGM: params.enforcePlayerView ? false : Boolean(game.user?.isGM),
    }),
  };
}
