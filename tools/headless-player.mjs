/**
 * 通用无头玩家客户端（纯 Node 24 原生 WebSocket + 本地 Chrome CDP，零外部依赖）。
 * 供任意外部 Bot 通过 CLI 或 Hub /player/launch 按需拉起独立玩家账号接入 FVTT。
 *
 * 参数（CLI 或环境变量）：
 *   --url <http://127.0.0.1:30000>   (FVTT_URL)
 *   --hub <ws://127.0.0.1:30990/ws>  (FVTT_BRIDGE_WS_URL)
 *   --token <token>                  (FVTT_BRIDGE_TOKEN)
 *   --user <用户名>                  (FVTT_PLAYER_USER)
 *   --user-id <用户ID>               (FVTT_PLAYER_USER_ID)
 *   --password <密码>                (FVTT_PLAYER_PASSWORD，绝不打印!)
 *   --role <auto|gm|player>          (FVTT_HEADLESS_ROLE，默认 player)
 *   --cdp-port <端口>                (FVTT_PLAYER_CDP_PORT，默认随机 9440-9499)
 *   --idle-sec <秒>                  (FVTT_PLAYER_IDLE_SEC，默认 0=常驻，>0 空闲自动退出)
 *   --canvas-fps <fps>               (FVTT_CANVAS_MAX_FPS，默认 0=暂停闲置渲染 ticker；>0 时设置 maxFPS)
 *   --window-size <WxH>              (默认 1280x720)
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/root/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
];

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

function log(msg) {
  console.log(`[headless-player ${new Date().toISOString()}] ${msg}`);
}

function findChrome(explicitPath = '') {
  const custom = String(explicitPath || process.env.FVTT_CHROME_PATH || '').trim();
  if (custom && existsSync(custom)) return custom;
  for (const p of CHROME_CANDIDATES) {
    if (existsSync(p)) return p;
  }
  throw new Error('找不到 Chrome/Chromium/Edge 可执行文件（可用 --chrome-path 或 FVTT_CHROME_PATH 指定）');
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForJson(url, maxWaitMs = 15000) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch { /* retry */ }
    await sleep(300);
  }
  throw new Error(`等待 CDP 接口就绪超时: ${url}`);
}

class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  async open() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || 'CDP error'));
        else p.resolve(msg.result);
      }
    });
  }

  send(method, params = {}, timeoutMs = 45000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`CDP ${method} 超时 (${timeoutMs}ms)`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, timeoutMs = 45000) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    }, timeoutMs);
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'JS eval exception');
    }
    return res?.result?.value;
  }

  close() {
    try { this.ws?.close(); } catch { /* ignore */ }
  }
}

async function waitForGameReady(cdp, maxWaitMs = 90000) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      const st = await cdp.evaluate(`({
        ready: Boolean(window.game?.ready),
        world: window.game?.world?.id || null,
        user: window.game?.user?.name || null,
        isGM: Boolean(window.game?.user?.isGM)
      })`, 10000);
      if (st?.ready) return st;
    } catch { /* navigating */ }
    await sleep(1000);
  }
  throw new Error('等待 game.ready 超时');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const fvttUrl = String(args.url || process.env.FVTT_URL || 'http://127.0.0.1:30000').replace(/\/+$/, '');
  const hubWsUrl = String(args.hub || process.env.FVTT_BRIDGE_WS_URL || 'ws://127.0.0.1:30990/ws');
  const hubToken = String(args.token || process.env.FVTT_BRIDGE_TOKEN || '');
  const targetUser = String(args.user || process.env.FVTT_PLAYER_USER || '').trim();
  const targetUserId = String(args['user-id'] || process.env.FVTT_PLAYER_USER_ID || '').trim();
  const password = String(args.password ?? process.env.FVTT_PLAYER_PASSWORD ?? '');
  const rawRole = String(args.role || process.env.FVTT_HEADLESS_ROLE || 'player').trim().toLowerCase();
  const targetRole = (rawRole === 'auto' || rawRole === 'gm' || rawRole === 'player') ? rawRole : 'player';
  const cdpPort = Number(args['cdp-port'] || process.env.FVTT_PLAYER_CDP_PORT || (9440 + Math.floor(Math.random() * 55)));
  const idleSec = Math.max(0, Number(args['idle-sec'] || process.env.FVTT_PLAYER_IDLE_SEC || 0));
  const keepCanvas = Boolean(args.canvas || process.env.FVTT_PLAYER_CANVAS === '1' || process.env.FVTT_PLAYER_CANVAS === 'true');
  const rawCanvasFps = args['canvas-fps'] !== undefined ? args['canvas-fps'] : process.env.FVTT_CANVAS_MAX_FPS;
  const parsedCanvasFps = rawCanvasFps !== undefined && String(rawCanvasFps).trim() !== '' ? Number(rawCanvasFps) : NaN;
  const canvasMaxFps = Number.isFinite(parsedCanvasFps) && parsedCanvasFps >= 0 ? parsedCanvasFps : 0;
  const rawWinSize = String(args['window-size'] || '1280x720').trim();
  const winMatch = rawWinSize.match(/^(\d{3,5})\s*[xX,]\s*(\d{3,5})$/);
  const winWidth = winMatch ? Math.max(640, Math.min(3840, Number(winMatch[1]))) : 1280;
  const winHeight = winMatch ? Math.max(480, Math.min(2160, Number(winMatch[2]))) : 720;
  const chromeExe = findChrome(args['chrome-path']);
  const profileDir = join(tmpdir(), `fvtt-bridge-player-${Date.now()}-${Math.floor(Math.random() * 1000)}`);
  mkdirSync(profileDir, { recursive: true });

  log(`启动无头玩家 Chrome (CDP ${cdpPort}, target=${targetUser || targetUserId || 'auto-player'}, canvas=${keepCanvas}, canvasFps=${canvasMaxFps}, size=${winWidth}x${winHeight})`);
  const chromeArgs = [
    '--headless=new',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--enable-unsafe-swiftshader',
    '--mute-audio',
    '--disable-dev-shm-usage',
    `--window-size=${winWidth},${winHeight}`,
    '--lang=zh-CN',
    ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-setuid-sandbox'] : []),
    'about:blank',
  ];
  const chrome = spawn(chromeExe, chromeArgs, { stdio: 'ignore', windowsHide: true });

  let cdpRef = null;
  let cleaningUp = false;
  const rmProfile = () => {
    try { rmSync(profileDir, { recursive: true, force: true }); } catch { /* ignore */ }
  };
  const cleanupSync = () => {
    try { chrome.kill(); } catch { /* ignore */ }
    rmProfile();
  };
  const gracefulExit = async (reason = 'signal') => {
    if (cleaningUp) return;
    cleaningUp = true;
    log(`开始优雅退出 (${reason})...`);
    if (cdpRef) {
      try {
        await cdpRef.evaluate(`(async () => {
          try { window.game?.fvttBridge?.disconnect?.(); } catch {}
          if (typeof window.game?.logOut === 'function') {
            window.game.logOut();
            return 'logOut';
          }
          await fetch('/join', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'action=logout',
          });
          return 'fetch-logout';
        })()`, 4000);
        await sleep(1000);
      } catch { /* ignore */ }
      try { cdpRef.close(); } catch { /* ignore */ }
    }
    cleanupSync();
    process.exit(0);
  };
  process.on('SIGINT', () => { void gracefulExit('SIGINT'); });
  process.on('SIGTERM', () => { void gracefulExit('SIGTERM'); });
  process.on('exit', cleanupSync);

  const targets = await waitForJson(`http://127.0.0.1:${cdpPort}/json/list`, 15000);
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  const cdp = new CdpSession(pageTarget.webSocketDebuggerUrl);
  cdpRef = cdp;
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  await cdp.send('Page.navigate', { url: `${fvttUrl}/join` });
  const joinDeadline = Date.now() + 30000;
  while (Date.now() < joinDeadline) {
    try {
      const ok = await cdp.evaluate(`Boolean(document.querySelector('select[name="userid"]') || window.game?.ready)`, 5000);
      if (ok) break;
    } catch { /* ignore */ }
    await sleep(500);
  }

  const info = await cdp.evaluate(`(() => {
    if (window.game?.ready) return { alreadyReady: true };
    const sel = document.querySelector('select[name="userid"]');
    if (!sel) return { hasSelect: false };
    return {
      hasSelect: true,
      opts: Array.from(sel.options).map(o => ({ value: o.value, text: o.text.trim() })).filter(o => o.value),
    };
  })()`, 15000);

  if (!info.alreadyReady) {
    if (!info.hasSelect || !info.opts.length) {
      throw new Error('未在 /join 页面找到可选用户');
    }
    let chosen = null;
    if (targetUserId) chosen = info.opts.find((o) => o.value === targetUserId);
    if (!chosen && targetUser) chosen = info.opts.find((o) => o.text.toLowerCase() === targetUser.toLowerCase());
    if (!chosen && targetUser) chosen = info.opts.find((o) => o.text.toLowerCase().includes(targetUser.toLowerCase()));
    if (!chosen && (targetUserId || targetUser)) {
      throw new Error(`在 /join 页面找不到指定账号: ${targetUser || targetUserId}`);
    }
    if (!chosen) chosen = info.opts.find((o) => !/\[gm\]|gamemaster/i.test(o.text)) || info.opts[0];

    log(`尝试登录玩家账号: ${chosen.text} (id=${chosen.value}, hasPassword=${Boolean(password)})`);
    const submitLogin = async (pwd) => {
      await cdp.evaluate(`((uid, pwdVal) => {
        const sel = document.querySelector('select[name="userid"]');
        const pwdInput = document.querySelector('input[name="password"]');
        const form = sel?.closest('form') || document.querySelector('form#join-game-form, form');
        if (sel) {
          sel.value = uid;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        if (pwdInput) {
          pwdInput.value = pwdVal || '';
          pwdInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        const btn = form?.querySelector('button[name="join"], button[type="submit"]');
        if (btn) btn.click();
        else if (form) form.submit();
      })(${JSON.stringify(chosen.value)}, ${JSON.stringify(pwd)})`, 15000);
    };

    await submitLogin(password);
    await sleep(3500);
    let check = await cdp.evaluate(`({
      href: location.href,
      ready: Boolean(window.game?.ready),
      errorText: Array.from(document.querySelectorAll('.notification.error, .notifications .error')).map((el) => (el.textContent || '').trim()).filter(Boolean).join(' | '),
    })`, 10000);
    if (!check.ready && check.href.includes('/join') && password) {
      log('携带密码仍在 /join，尝试空密码回退...');
      await submitLogin('');
      await sleep(2500);
      check = await cdp.evaluate(`({
        href: location.href,
        ready: Boolean(window.game?.ready),
        errorText: Array.from(document.querySelectorAll('.notification.error, .notifications .error')).map((el) => (el.textContent || '').trim()).filter(Boolean).join(' | '),
      })`, 10000);
    }
    if (!check.ready && check.href.includes('/join')) {
      const detail = check.errorText ? `: ${check.errorText}` : '（账号可能需要密码或密码错误，请在设置页填写后重试）';
      throw new Error(`Foundry 登录失败${detail}`);
    }
  }

  const st = await waitForGameReady(cdp, 90000);
  log(`已进入世界: world=${st.world} user=${st.user} isGM=${st.isGM}`);

  // --canvas 时保留真实画布（支持 Midi-QOL 模板/测距/屏幕锁定准星光标）并限帧降低软渲染 CPU；默认关闭以节省内存
  if (keepCanvas) {
    try {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: winWidth, height: winHeight, deviceScaleFactor: 1, mobile: false });
    } catch { /* ignore */ }
    const cv = await cdp.evaluate(`(async (fpsCap) => {
      try {
        if (window.game?.settings?.settings?.has?.('core.performanceMode')) {
          await window.game.settings.set('core', 'performanceMode', 0);
        }
      } catch {}
      if (window.canvas && !window.canvas.ready && window.game?.scenes?.active) {
        await window.game.scenes.active.view();
      }
      const applyFpsCap = () => {
        const ticker = window.canvas?.app?.ticker;
        if (!ticker) return;
        if (fpsCap === 0) {
          try { ticker.autoStart = false; } catch {}
          try { ticker.stop(); } catch {}
        } else {
          ticker.maxFPS = fpsCap;
        }
      };
      applyFpsCap();
      if (fpsCap === 0) {
        setTimeout(applyFpsCap, 1500);
      }
      if (!window.__fvttBridgeFpsHooked && typeof window.Hooks?.on === 'function') {
        window.__fvttBridgeFpsHooked = true;
        window.Hooks.on('canvasReady', () => {
          applyFpsCap();
          if (fpsCap === 0) setTimeout(applyFpsCap, 1500);
        });
      }
      // 等待画布与场景真正就绪（最多 5s），确保后续首次 hello 上报 canvasActive=true
      const waitDeadline = Date.now() + 5000;
      while (!(window.canvas?.ready && window.canvas?.scene) && Date.now() < waitDeadline) {
        await new Promise((r) => setTimeout(r, 200));
      }
      applyFpsCap();
      return {
        canvasReady: Boolean(window.canvas?.ready),
        scene: window.canvas?.scene?.name || null,
        perfMode: window.game?.settings?.get?.('core', 'performanceMode') ?? null,
        appTickerMaxFPS: window.canvas?.app?.ticker?.maxFPS ?? null,
        appTickerStarted: Boolean(window.canvas?.app?.ticker?.started),
      };
    })(${JSON.stringify(canvasMaxFps)})`, 45000);
    log(`画布保持开启 (canvasFps=${canvasMaxFps}): ${JSON.stringify(cv)}`);
  } else {
    await cdp.evaluate(`(async () => {
      if (window.canvas && typeof window.canvas.tearDown === 'function' && (window.canvas.ready || window.canvas.app?.ticker?.started || window.canvas.ticker?.started)) {
        await window.canvas.tearDown();
      }
      try { window.canvas?.app?.ticker?.stop?.(); } catch {}
      return true;
    })()`, 30000);
  }

  // 配置客户端以指定角色（默认 player，可选 auto / gm）连接指定 Hub
  const connectInfo = await cdp.evaluate(`(async (wsUrl, tok, roleVal) => {
    if (!window.game?.fvttBridge) return { hasApi: false };
    try {
      await game.settings.set('fvtt-bridge', 'hubUrl', wsUrl);
      await game.settings.set('fvtt-bridge', 'authToken', tok || '');
      await game.settings.set('fvtt-bridge', 'roleOverride', roleVal);
    } catch {}
    window.game.fvttBridge.disconnect();
    window.game.fvttBridge.connect();
    return { hasApi: true };
  })(${JSON.stringify(hubWsUrl)}, ${JSON.stringify(hubToken)}, ${JSON.stringify(targetRole)})`, 15000);

  if (!connectInfo?.hasApi) {
    throw new Error('目标世界未启用 fvtt-bridge 模块');
  }

  let sessionId = null;
  const connDeadline = Date.now() + 20000;
  while (Date.now() < connDeadline) {
    const s = await cdp.evaluate(`window.game?.fvttBridge?.getStatus?.() || null`, 5000);
    if (s?.state === 'connected') {
      sessionId = s.sessionId;
      log(`✅ 无头玩家已连接 Hub: sessionId=${sessionId} role=${s.session?.role} user=${s.session?.userName}`);
      break;
    }
    await sleep(800);
  }

  const startAt = Date.now();
  let lastActivityAt = Date.now();
  const httpHub = hubWsUrl.replace(/^ws:/, 'http:').replace(/^wss:/, 'https:').replace(/\/ws(\?.*)?$/, '');

  setInterval(async () => {
    try {
      const s = await cdp.evaluate(`window.game?.fvttBridge?.getStatus?.()?.state || 'unknown'`, 5000);
      if (s === 'disconnected' || s === 'error') {
        await cdp.evaluate(`window.game?.fvttBridge?.connect?.()`, 5000);
      }
      if (idleSec > 0) {
        try {
          const headers = hubToken ? { 'X-Bridge-Token': hubToken } : {};
          const sessResp = await (await fetch(`${httpHub}/sessions`, { headers })).json();
          const mine = (sessResp.sessions || []).find((x) => x.sessionId === sessionId);
          const bizAt = mine?.lastBusinessAt ?? mine?.lastSeenAt;
          if (bizAt && bizAt > lastActivityAt) {
            lastActivityAt = bizAt;
          }
        } catch { /* ignore */ }
        if (Date.now() - Math.max(startAt, lastActivityAt) > idleSec * 1000) {
          await gracefulExit(`idle>${idleSec}s`);
        }
      }
    } catch { /* ignore */ }
  }, 15000);
}

main().catch((err) => {
  console.error(`[headless-player] ERROR: ${err?.message || err}`);
  process.exit(1);
});
