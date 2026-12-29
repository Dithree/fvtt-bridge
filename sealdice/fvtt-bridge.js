// ==UserScript==
// @name         fvtt-bridge · Foundry VTT AI-PL 桥接扩展
// @author       fvtt-bridge
// @version      1.4.0
// @description  连接 Foundry VTT（支持无 Midi-QOL 自动降级、多生物批量战斗、战场截图与静默守卫省钱）。配合 sealdice/bridge/server.mjs 使用；装有 aiplugin4 时自动注册 20 个 fvtt_bot_* 工具共用网关密钥，也内置独立 .aipl 对话入口。
// @timestamp    1766990000
// @license      MIT
// @sealVersion  1.4.1
// ==/UserScript==

(function () {
  if (seal.ext.find('fvtt-bridge')) return;

  var ext = seal.ext.new('fvtt-bridge', 'fvtt-bridge', '1.4.0');
  var DEFAULT_BRIDGE = 'http://127.0.0.1:8788';

  if (seal.ext.registerStringConfig) {
    seal.ext.registerStringConfig(ext, 'bridgeUrl', DEFAULT_BRIDGE, 'fvtt-bridge 海豹桥地址（默认 http://127.0.0.1:8788）');
  }

  function baseUrl() {
    var raw = DEFAULT_BRIDGE;
    try {
      if (seal.ext.getStringConfig) {
        var v = seal.ext.getStringConfig(ext, 'bridgeUrl');
        if (v) raw = String(v);
      }
    } catch (e) { /* ignore */ }
    return String(raw).replace(/\/+$/, '');
  }

  function errMsg(err) {
    if (!err) return '未知错误';
    if (err.message) return String(err.message);
    return String(err);
  }

  function fetchJson(path, method, bodyObj) {
    var opts = { method: method || 'GET', headers: {} };
    if (bodyObj !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(bodyObj);
    }
    return fetch(baseUrl() + path, opts).then(function (resp) {
      return resp.text().then(function (text) {
        var parsed = null;
        try { parsed = JSON.parse(text); } catch (e) { parsed = { ok: resp.ok, raw: text }; }
        if (!resp.ok) {
          var e = new Error((parsed && parsed.error) || text || ('HTTP ' + resp.status));
          e.httpStatus = resp.status;
          throw e;
        }
        return parsed;
      });
    });
  }

  var aiState = {
    detected: false,
    registered: 0,
    total: 0,
    lastError: '',
    trying: false,
  };

  function registerWithAiPlugin4() {
    var ai = globalThis.aiplugin4;
    if (!ai || typeof ai.registerTool !== 'function') {
      aiState.detected = false;
      return Promise.resolve(false);
    }
    aiState.detected = true;
    if (aiState.registered > 0 || aiState.trying) return Promise.resolve(true);
    aiState.trying = true;

    return fetchJson('/tools', 'GET').then(function (data) {
      var list = (data && data.tools) || [];
      aiState.total = list.length;
      var okCount = 0;
      for (var i = 0; i < list.length; i++) {
        (function (tool) {
          try {
            ai.registerTool({
              type: 'function',
              function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.inputSchema || { type: 'object', properties: {} },
              },
              solve: function (ctx, msg, aiCtx, args) {
                return fetchJson('/call', 'POST', { name: tool.name, arguments: args || {} })
                  .then(function (res) { return JSON.stringify(res); })
                  .catch(function (err) { return JSON.stringify({ ok: false, error: errMsg(err) }); });
              },
            });
            okCount += 1;
          } catch (e) {
            aiState.lastError = errMsg(e);
          }
        })(list[i]);
      }
      aiState.registered = okCount;
      if (typeof ai.registerPrompt === 'function') {
        try {
          ai.registerPrompt('ext:fvtt-bridge:guide',
            '你已接入 Foundry VTT（fvtt-bridge）。规则问题先查经验笔记库，没有结论再查全书原文；跑团战斗时先用 fvtt_bot_get_context 查看角色卡与战场，再用 fvtt_bot_use_action / fvtt_bot_move_token / fvtt_bot_roll 执行真实结算；同时操控多只怪物时优先调用 fvtt_bot_batch_act（可配合 fvtt_bot_plan_horde 与 mobRule 集群规则）；玩家想看地图时可用 fvtt_bot_screenshot 截战场快照。所有骰果以工具返回为准，再写自然 RP。');
        } catch (e) { /* ignore */ }
      }
      aiState.trying = false;
      return true;
    }).catch(function (err) {
      aiState.lastError = errMsg(err);
      aiState.trying = false;
      return false;
    });
  }

  try { registerWithAiPlugin4(); } catch (e) { /* ignore */ }

  var HELP_TEXT = [
    '🎲 fvtt-bridge · Foundry VTT AI-PL 扩展',
    '  .fvtt状态              查看桥、开关（含静默守卫/截图）与 aiplugin4 接入状态',
    '  .fvtt截图 [全图]       截取当前战场快照并直接发图到群聊（默认围绕战斗角色裁剪）',
    '  .fvttai [重试]         查看或重新注册 20 个 fvtt_bot_* 工具到 aiplugin4',
    '  .aipl <消息>           使用独立 AI-PL 入口对话（3 层人设 + 脑口分离 + 工具调用）',
    '  .aipl 重置             清空当前群/全局 AI-PL 记忆',
    '  .aipl 战术 <内容>      为当前作用域添加怪物/角色战术卡',
    '  .fvtt帮助              查看本帮助',
  ].join('\n');

  function makeCmd(name, handler) {
    var cmd = seal.ext.newCmdItemInfo();
    cmd.name = name;
    cmd.help = HELP_TEXT;
    cmd.solve = handler;
    ext.cmdMap[name] = cmd;
  }

  makeCmd('fvtt帮助', function (ctx, msg) {
    seal.replyToSender(ctx, msg, HELP_TEXT);
    return seal.ext.newCmdExecuteResult(true);
  });

  makeCmd('fvtt状态', function (ctx, msg) {
    registerWithAiPlugin4();
    fetchJson('/health', 'GET').then(function (h) {
      var sw = h.switches || {};
      var aiLine = aiState.detected
        ? ('已检测到 aiplugin4：已注册 ' + aiState.registered + '/' + (aiState.total || h.toolsCount) + ' 个 fvtt_bot_* 工具')
        : '未检测到 aiplugin4（可使用独立 .aipl 入口，或安装 aiplugin4 共用网关密钥）';
      var lines = [
        '✅ fvtt-bridge 海豹桥 v' + (h.version || '1.4.0'),
        '• 桥地址：' + baseUrl(),
        '• 工具数：' + (h.toolsCount || 0) + '（含批处理 / 战术子代理 / 战场截图 / 无 Midi 自动降级）',
        '• 开关：人设=' + (sw.personaEnabled ? '开' : '关')
          + ' | 脑口分离=' + (sw.brainMouthSplitEnabled ? '开' : '关')
          + ' | 静默守卫=' + (sw.silentGateEnabled ? '开' : '关')
          + ' | 战场截图=' + (sw.screenshotEnabled ? '开' : '关')
          + ' | 多群隔离=' + (sw.multiGroupIsolationEnabled ? '开' : '关')
          + ' | 集群规则=' + (sw.mobRule ? '开' : '关'),
        '• 发图格式：' + (h.sealdiceImageFormat || 'cq_url'),
        '• 独立 AI-PL 网关：' + (h.llmConfigured ? ('已配置 (' + (h.llmModel || 'default') + ')') : '未配置（可在 .env 中填写 LLM_API_BASE / LLM_API_KEY）'),
        '• ' + aiLine,
      ];
      seal.replyToSender(ctx, msg, lines.join('\n'));
    }).catch(function (err) {
      seal.replyToSender(ctx, msg, '❌ 连不上 fvtt-bridge 海豹桥：' + errMsg(err) + '\n请确认已启动：node sealdice/bridge/server.mjs（默认 ' + DEFAULT_BRIDGE + '）');
    });
    return seal.ext.newCmdExecuteResult(true);
  });

  makeCmd('fvtt截图', function (ctx, msg, cmdArgs) {
    var arg1 = String(cmdArgs.getArgN(1) || '').trim();
    var mode = (arg1 === '全图' || arg1 === 'full') ? 'full' : 'combat';
    fetchJson('/screenshot', 'POST', { mode: mode }).then(function (r) {
      if (!r.ok || !r.cqCode) {
        seal.replyToSender(ctx, msg, '❌ 战场截图失败：' + (r.error || '未返回图像'));
        return;
      }
      var caption = '🗺️ 战场快照（' + (r.mode || mode)
        + (r.width && r.height ? (' · ' + r.width + 'x' + r.height) : '') + '）\n' + r.cqCode;
      seal.replyToSender(ctx, msg, caption);
    }).catch(function (err) {
      seal.replyToSender(ctx, msg, '❌ 战场截图失败：' + errMsg(err));
    });
    return seal.ext.newCmdExecuteResult(true);
  });

  makeCmd('fvttai', function (ctx, msg, cmdArgs) {
    var sub = cmdArgs.getArgN(1);
    if (sub === '重试') {
      aiState.registered = 0;
      aiState.lastError = '';
    }
    registerWithAiPlugin4().then(function () {
      var text = aiState.detected
        ? ('aiplugin4 已接入：' + aiState.registered + '/' + aiState.total + ' 个 fvtt_bot_* 工具' + (aiState.lastError ? ('（最近错误：' + aiState.lastError + '）') : ''))
        : '未检测到 aiplugin4 插件；如需共用网关密钥请先安装 aiplugin4，或直接用 .aipl 独立入口。';
      seal.replyToSender(ctx, msg, text);
    });
    return seal.ext.newCmdExecuteResult(true);
  });

  makeCmd('aipl', function (ctx, msg, cmdArgs) {
    var raw = String(cmdArgs.cleanArgs || '').trim();
    if (!raw) {
      seal.replyToSender(ctx, msg, '用法：.aipl <对话内容> | .aipl 重置 | .aipl 战术 <战术卡内容>');
      return seal.ext.newCmdExecuteResult(true);
    }
    var groupId = ctx.isPrivate ? '' : String(ctx.group && ctx.group.groupId || '');
    var userId = String(ctx.player && ctx.player.userId || '');
    var senderName = String(ctx.player && ctx.player.name || '');

    if (raw === '重置') {
      fetchJson('/aipl/reset', 'POST', { groupId: groupId, userId: userId }).then(function (r) {
        seal.replyToSender(ctx, msg, '🧹 已清空 AI-PL 记忆（作用域：' + (r.clearedScope || 'global') + '）。');
      }).catch(function (err) {
        seal.replyToSender(ctx, msg, '❌ 重置失败：' + errMsg(err));
      });
      return seal.ext.newCmdExecuteResult(true);
    }

    if (raw.indexOf('战术') === 0) {
      var card = raw.slice(2).trim();
      fetchJson('/aipl/tactics', 'POST', { groupId: groupId, userId: userId, card: card }).then(function (r) {
        var count = (r.tacticsCards || []).length;
        seal.replyToSender(ctx, msg, card
          ? ('📋 已记录战术卡（作用域 ' + r.scopeKey + '，共 ' + count + ' 条）。')
          : ('📋 当前战术卡（' + count + ' 条）：\n' + ((r.tacticsCards || []).join('\n') || '（空）')));
      }).catch(function (err) {
        seal.replyToSender(ctx, msg, '❌ 战术卡操作失败：' + errMsg(err));
      });
      return seal.ext.newCmdExecuteResult(true);
    }

    fetchJson('/aipl/chat', 'POST', {
      message: raw,
      groupId: groupId,
      userId: userId,
      senderName: senderName,
    }).then(function (r) {
      if (r.silenced) return;
      seal.replyToSender(ctx, msg, r.mouth || '（无回复）');
    }).catch(function (err) {
      seal.replyToSender(ctx, msg, '❌ AI-PL 响应失败：' + errMsg(err));
    });
    return seal.ext.newCmdExecuteResult(true);
  });

  seal.ext.register(ext);
})();
