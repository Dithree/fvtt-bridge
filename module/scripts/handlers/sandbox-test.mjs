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

async function resolveDocByUuid(uuid) {
  const fn = globalThis.fromUuid;
  if (typeof fn !== 'function') {
    throw new Error('当前环境不支持 fromUuid，无法解析测试目标 UUID');
  }
  const doc = await fn(uuid);
  if (!doc) {
    throw new Error(`找不到测试目标 UUID: ${uuid}`);
  }
  return doc;
}

export async function handleSandboxTest(params = {}) {
  requireGm();
  const stamp = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const timeoutMs = Math.max(2000, Math.min(20000, Number(params.timeoutMs) || 10000));
  const scene = game.scenes?.active || globalThis.canvas?.scene || null;

  let resolvedItemData = params.itemData ? structuredClone(params.itemData) : null;
  let resolvedActorData = params.actorData ? structuredClone(params.actorData) : null;
  let testedItemUuid = null;
  let testedActorUuid = null;

  try {
    if (params.itemUuid && !resolvedItemData) {
      const doc = await resolveDocByUuid(params.itemUuid);
      if (doc.documentName && doc.documentName !== 'Item') {
        throw new Error(`itemUuid 必须指向 Item，实际为 ${doc.documentName}`);
      }
      resolvedItemData = typeof doc.toObject === 'function' ? doc.toObject() : structuredClone(doc);
      testedItemUuid = String(params.itemUuid);
    }
    if (params.actorUuid && !resolvedActorData) {
      const doc = await resolveDocByUuid(params.actorUuid);
      if (doc.documentName && doc.documentName !== 'Actor') {
        throw new Error(`actorUuid 必须指向 Actor，实际为 ${doc.documentName}`);
      }
      resolvedActorData = typeof doc.toObject === 'function' ? doc.toObject() : structuredClone(doc);
      testedActorUuid = String(params.actorUuid);
    }
    if (params.uuid && (!resolvedItemData || !resolvedActorData)) {
      const doc = await resolveDocByUuid(params.uuid);
      if (doc.documentName === 'Item' && !resolvedItemData) {
        resolvedItemData = typeof doc.toObject === 'function' ? doc.toObject() : structuredClone(doc);
        testedItemUuid = String(params.uuid);
      } else if (doc.documentName === 'Actor' && !resolvedActorData) {
        resolvedActorData = typeof doc.toObject === 'function' ? doc.toObject() : structuredClone(doc);
        testedActorUuid = String(params.uuid);
      } else if (doc.documentName !== 'Item' && doc.documentName !== 'Actor') {
        throw new Error(`sandbox.test 仅支持测试 Item 或 Actor，实际为 ${doc.documentName || '未知'}`);
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: err?.message || String(err),
      derived: null,
      effects: [],
      activityResult: null,
      leftover: 0,
      leftoverDetail: { actors: 0, tokens: 0 },
    };
  }

  if (!resolvedItemData && !resolvedActorData) {
    return {
      ok: false,
      error: 'sandbox.test 需要提供 itemData、actorData、uuid、itemUuid 或 actorUuid 之一',
      derived: null,
      effects: [],
      activityResult: null,
      leftover: 0,
      leftoverDetail: { actors: 0, tokens: 0 },
    };
  }

  const createdActors = [];
  const createdTokens = [];

  let derived = null;
  let effects = [];
  let activityResult = null;
  let testError = null;
  let embeddedItem = null;

  try {
    const actorType = ['feat', 'equipment', 'weapon', 'spell', 'consumable'].includes(resolvedItemData?.type)
      ? 'character'
      : 'npc';
    const actorPayload = resolvedActorData
      ? { ...structuredClone(resolvedActorData), name: `${PREFIX}${resolvedActorData.name || stamp}` }
      : {
          name: `${PREFIX}${stamp}`,
          type: actorType,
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

    if (resolvedItemData) {
      const itCopy = structuredClone(resolvedItemData);
      delete itCopy._id;
      if (params.equipItem !== false && (itCopy.type === 'equipment' || itCopy.type === 'weapon')) {
        itCopy.system = { ...(itCopy.system || {}), equipped: true };
        if (itCopy.system.attunement === 'required' || itCopy.system.attunement === 1) {
          itCopy.system.attuned = true;
        }
      }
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

    if (params.runActivity) {
      let targetItem = embeddedItem;
      let activity = null;
      const readActivities = (it) => {
        const actCol = it?.system?.activities;
        return actCol?.values ? Array.from(actCol.values()) : Object.values(actCol || {});
      };
      if (targetItem) {
        const actList = readActivities(targetItem);
        activity = params.activityId
          ? actList.find((a) => (a._id || a.id) === params.activityId)
          : actList[0];
      } else if (params.activityId && runtimeActor.items) {
        const items = runtimeActor.items.values ? Array.from(runtimeActor.items.values()) : Object.values(runtimeActor.items || {});
        for (const it of items) {
          const found = readActivities(it).find((a) => (a._id || a.id) === params.activityId);
          if (found) {
            targetItem = it;
            activity = found;
            break;
          }
        }
      }

      if (!targetItem) {
        activityResult = { ok: false, reason: 'no-item-to-run' };
      } else if (!activity) {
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
    testedTarget: {
      itemName: embeddedItem?.name || resolvedItemData?.name || null,
      itemUuid: testedItemUuid,
      actorName: resolvedActorData?.name || null,
      actorUuid: testedActorUuid,
    },
    derived,
    effects,
    activityResult,
    leftover: leftoverActors + leftoverTokens,
    leftoverDetail: { actors: leftoverActors, tokens: leftoverTokens },
  };
}
