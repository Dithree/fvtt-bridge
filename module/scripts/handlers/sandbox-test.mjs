/**
 * ZZZ_ 隔离沙箱测试处理器：sandbox.test。
 * 铁律：绝不触碰真实角色！所有临时 Actor 以 ZZZ_BridgeTest_ 开头，
 * 无论成功/异常/超时，必须在 finally 内彻底清理并汇报 leftover 计数（正常应为 0）。
 */
const PREFIX = 'ZZZ_BridgeTest_';

function requireGm() {
  if (!game.user?.isGM) {
    const err = new Error('sandbox.test 需要 GM 权限');
    err.code = 'FORBIDDEN_ROLE';
    throw err;
  }
}

export async function handleSandboxTest(params = {}) {
  requireGm();
  const stamp = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const timeoutMs = Math.max(2000, Math.min(20000, Number(params.timeoutMs) || 10000));
  const scene = game.scenes?.active || globalThis.canvas?.scene || null;

  const createdActors = [];
  const createdTokens = [];

  let derived = null;
  let effects = [];
  let activityResult = null;
  let testError = null;

  try {
    const actorPayload = params.actorData
      ? { ...structuredClone(params.actorData), name: `${PREFIX}${params.actorData.name || stamp}` }
      : {
          name: `${PREFIX}${stamp}`,
          type: params.itemData?.type === 'feat' ? 'character' : 'npc',
          system: {
            abilities: {
              str: { value: 14 },
              dex: { value: 14 },
              con: { value: 14 },
              int: { value: 12 },
              wis: { value: 12 },
              cha: { value: 10 },
            },
            attributes: { hp: { value: 30, max: 30, temp: 0 } },
          },
        };
    delete actorPayload._id;

    const actor = await Actor.create(actorPayload);
    createdActors.push(actor);

    let embeddedItem = null;
    if (params.itemData) {
      const itCopy = structuredClone(params.itemData);
      delete itCopy._id;
      const [createdIt] = await actor.createEmbeddedDocuments('Item', [itCopy]);
      embeddedItem = createdIt;
    }

    // 放置临时 Token 以验证运行时 token.actor.effects
    let runtimeActor = actor;
    let casterToken = null;
    if (scene && typeof scene.createEmbeddedDocuments === 'function') {
      const tokData = await actor.getTokenDocument({ x: 0, y: 0, hidden: true });
      const [createdTok] = await scene.createEmbeddedDocuments('Token', [tokData.toObject()]);
      createdTokens.push(createdTok);
      casterToken = createdTok;
      runtimeActor = globalThis.canvas?.tokens?.get?.(createdTok.id)?.actor || createdTok.actor || actor;
    }

    derived = {
      name: runtimeActor.name,
      type: runtimeActor.type,
      ac: runtimeActor.system?.attributes?.ac?.value ?? null,
      hp: runtimeActor.system?.attributes?.hp ?? null,
      saves: Object.fromEntries(
        ['str', 'dex', 'con', 'int', 'wis', 'cha'].map((k) => {
          const ab = runtimeActor.system?.abilities?.[k];
          const sv = ab?.save;
          return [k, typeof sv === 'object' && sv !== null ? sv.value : (sv ?? ab?.mod ?? null)];
        })
      ),
    };

    effects = Array.from(runtimeActor.effects?.values?.() ?? []).map((e) => ({
      id: e.id,
      name: e.name,
      disabled: Boolean(e.disabled),
    }));

    if (params.runActivity && embeddedItem) {
      const actCol = embeddedItem.system?.activities;
      const actList = actCol?.values ? Array.from(actCol.values()) : Object.values(actCol || {});
      const activity = params.activityId
        ? actList.find((a) => (a._id || a.id) === params.activityId)
        : actList[0];

      if (!activity) {
        activityResult = { ok: false, reason: 'activity-not-found' };
      } else {
        const beforeChat = game.messages?.size ?? 0;
        const usage = { create: { measuredTemplate: false } };
        let timer;
        try {
          const runPromise = Promise.resolve(
            activity.use(usage, { configure: false }, { create: true })
          );
          // 防止超时后 unhandledRejection
          runPromise.catch(() => {});
          const outcome = await Promise.race([
            runPromise,
            new Promise((_, reject) => {
              timer = setTimeout(() => {
                const e = new Error(`activity.use 超时（${timeoutMs}ms）`);
                e.code = 'ACTIVITY_TIMEOUT';
                reject(e);
              }, timeoutMs);
            }),
          ]);
          activityResult = {
            ok: true,
            activityId: activity._id || activity.id,
            chatDelta: (game.messages?.size ?? beforeChat) - beforeChat,
            hasOutcome: Boolean(outcome),
          };
        } catch (err) {
          activityResult = {
            ok: false,
            code: err?.code || 'ACTIVITY_ERROR',
            message: err?.message || String(err),
          };
        } finally {
          clearTimeout(timer);
        }

        // 重新采集活动后 token.actor 上的实时效果
        effects = Array.from(runtimeActor.effects?.values?.() ?? []).map((e) => ({
          id: e.id,
          name: e.name,
          disabled: Boolean(e.disabled),
        }));
      }
    }

    // 保留 casterToken 引用避免 lint 警告
    if (casterToken) {
      derived.placedToken = true;
    }
  } catch (err) {
    testError = err?.message || String(err);
  } finally {
    // 严格清理：先删 Token，再删 Actor
    if (scene && createdTokens.length > 0) {
      try {
        await scene.deleteEmbeddedDocuments('Token', createdTokens.map((t) => t.id));
      } catch {
        // 忽略个别删除失败，在下方扫描 leftover 如实报告
      }
    }
    for (const actor of createdActors) {
      try {
        await actor.delete();
      } catch {
        // 忽略
      }
    }
  }

  const leftoverActors = Array.from(game.actors?.values?.() ?? []).filter((a) => String(a.name || '').startsWith(PREFIX)).length;
  const leftoverTokens = scene
    ? Array.from(scene.tokens?.values?.() ?? []).filter((t) => String(t.name || '').startsWith(PREFIX)).length
    : 0;

  return {
    ok: !testError && leftoverActors === 0 && leftoverTokens === 0,
    error: testError,
    derived,
    effects,
    activityResult,
    leftover: leftoverActors + leftoverTokens,
    leftoverDetail: { actors: leftoverActors, tokens: leftoverTokens },
  };
}
