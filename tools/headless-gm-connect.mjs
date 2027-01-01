/**
 * 无头 GM 接入脚本（纯 Node 24 原生 WebSocket + 本地 Chrome CDP，零外部依赖）。
 * 1. 打开 http://127.0.0.1:30000/join 登录 GM（优先环境变量，其次读取 FVTT_ENV_FILE 或仓库 .env，否则尝试页面首个 GM 空密码）
 * 2. 等待 game.ready 后立即 canvas.tearDown() 保持 ~60fps
 * 3. 若 fvtt-bridge 未启用则自动启用并 reload
 * 4. 确认 game.fvttBridge.getStatus().state === 'connected' 并常驻维持连接
 *
 * 注意：绝不打印任何密码或敏感凭据！
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FVTT_URL = process.env.FVTT_LOCAL_URL || 'http://127.0.0.1:30000';
const CDP_PORT = Number(process.env.FVTT_CDP_PORT || 9433);
const KEEP_CANVAS = process.argv.includes('--canvas') || process.env.FVTT_GM_CANVAS === '1';
const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];

function log(msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

function loadEnvCreds() {
  let userId = process.env.FOUNDRY_GM_USER_ID || '';
  let password = process.env.FOUNDRY_GM_PASSWORD || '';
  let userName = process.env.FOUNDRY_GM_USERNAME || '';

  const hereDir = dirname(fileURLToPath(import.meta.url));
  const envFiles = [
    process.env.FVTT_ENV_FILE || '',
    join(hereDir, '..', '.env'),
  ].filter(Boolean);
  for (const fp of envFiles) {
    if ((userId || userName) && password) break;
    if (!existsSync(fp)) continue;
    const lines = readFileSync(fp, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
      if (k === 'FOUNDRY_GM_USER_ID' && !userId) userId = v;
      if (k === 'FOUNDRY_GM_USERNAME' && !userName) userName = v;
      if (k === 'FOUNDRY_GM_PASSWORD' && !password) password = v;
    }
  }
  return { userId, userName, password };
}

function findChrome() {
  for (const p of CHROME_CANDIDATES) {
    if (existsSync(p)) return p;
  }
  throw new Error('找不到 Chrome/Edge 可执行文件');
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
    } catch {
      // 重试
    }
    await sleep(300);
  }
  throw new Error(`等待接口就绪超时: ${url}`);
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
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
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
        href: location.href,
        ready: Boolean(window.game?.ready),
        world: window.game?.world?.id || null,
        user: window.game?.user?.name || null,
        isGM: Boolean(window.game?.user?.isGM)
      })`, 10000);
      if (st?.ready) return st;
    } catch {
      // 页面跳转中，继续等待
    }
    await sleep(1000);
  }
  throw new Error('等待 game.ready 超时');
}

async function tearDownCanvas(cdp) {
  const res = await cdp.evaluate(`(async () => {
    if (window.canvas && typeof window.canvas.tearDown === 'function' && window.canvas.ticker?.started) {
      await window.canvas.tearDown();
    }
    return { canvasActive: Boolean(window.canvas?.ticker?.started) };
  })()`, 30000);
  log(`画布已关闭: canvasActive=${res?.canvasActive}`);
}

async function tryLogin(cdp, creds) {
  const info = await cdp.evaluate(`(() => {
    if (window.game?.ready) return { alreadyReady: true };
    const sel = document.querySelector('select[name="userid"]');
    if (!sel) return { hasSelect: false, href: location.href, title: document.title };
    const opts = Array.from(sel.options).map(o => ({ value: o.value, text: o.text.trim() })).filter(o => o.value);
    return { hasSelect: true, opts };
  })()`, 15000);

  if (info?.alreadyReady) {
    log('页面已在世界内');
    return;
  }
  if (!info?.hasSelect) {
    throw new Error(`未在 /join 找到用户选择框: ${JSON.stringify(info)}`);
  }

  log(`发现 ${info.opts.length} 个用户选项: ${info.opts.map(o => o.text).join(', ')}`);

  // 选择目标 GM 用户
  const candidates = [];
  if (creds.userId) {
    const m = info.opts.find(o => o.value === creds.userId);
    if (m) candidates.push(m);
  }
  if (creds.userName) {
    const m = info.opts.find(o => o.text.toLowerCase() === creds.userName.toLowerCase());
    if (m && !candidates.includes(m)) candidates.push(m);
  }
  for (const o of info.opts) {
    if (/gm|gamemaster|主持人/i.test(o.text) && !candidates.includes(o)) {
      candidates.push(o);
    }
  }
  if (candidates.length === 0 && info.opts.length > 0) {
    candidates.push(info.opts[0]);
  }

  const chosen = candidates[0];
  log(`尝试登录用户: ${chosen.text} (id=${chosen.value}, hasPassword=${Boolean(creds.password)})`);

  // 第一次带凭据尝试；若无密码则空密码尝试
  await cdp.evaluate(`((uid, pwd) => {
    const sel = document.querySelector('select[name="userid"]');
    const pwdInput = document.querySelector('input[name="password"]');
    const form = sel?.closest('form') || document.querySelector('form#join-game-form, form');
    if (sel) {
      sel.value = uid;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (pwdInput) {
      pwdInput.value = pwd || '';
      pwdInput.dispatchEvent(new Event('input', { bubbles: true }));
      pwdInput.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const btn = form?.querySelector('button[name="join"], button[type="submit"]');
    if (btn) btn.click();
    else if (form) form.submit();
    return true;
  })(${JSON.stringify(chosen.value)}, ${JSON.stringify(creds.password || '')})`, 15000);

  // 如果 5 秒后仍在 /join，尝试空密码回退
  await sleep(4000);
  const after = await cdp.evaluate(`({ href: location.href, ready: Boolean(window.game?.ready) })`, 10000);
  if (!after.ready && after.href.includes('/join') && creds.password) {
    log('带环境变量密码仍在 /join，尝试空密码回退...');
    await cdp.evaluate(`((uid) => {
      const sel = document.querySelector('select[name="userid"]');
      const pwdInput = document.querySelector('input[name="password"]');
      const form = sel?.closest('form') || document.querySelector('form#join-game-form, form');
      if (sel) sel.value = uid;
      if (pwdInput) pwdInput.value = '';
      const btn = form?.querySelector('button[name="join"], button[type="submit"]');
      if (btn) btn.click();
      else if (form) form.submit();
      return true;
    })(${JSON.stringify(chosen.value)})`, 15000);
  }
}

async function main() {
  const creds = loadEnvCreds();
  const chromeExe = findChrome();
  const profileDir = join(tmpdir(), `fvtt-bridge-gm-chrome-${Date.now()}`);
  mkdirSync(profileDir, { recursive: true });

  log(`启动无头 Chrome: ${chromeExe} (CDP port ${CDP_PORT})`);
  const chrome = spawn(chromeExe, [
    '--headless=new',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--enable-unsafe-swiftshader',
    '--mute-audio',
    '--disable-dev-shm-usage',
    '--window-size=1280,800',
    '--lang=zh-CN',
    'about:blank',
  ], { stdio: 'ignore', windowsHide: true });

  const cleanup = () => {
    try { chrome.kill(); } catch { /* ignore */ }
  };
  process.on('SIGINT', () => { cleanup(); process.exit(0); });
  process.on('SIGTERM', () => { cleanup(); process.exit(0); });
  process.on('exit', cleanup);

  const targets = await waitForJson(`http://127.0.0.1:${CDP_PORT}/json/list`, 15000);
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  if (!pageTarget?.webSocketDebuggerUrl) {
    throw new Error('找不到 CDP 页面 target');
  }

  const cdp = new CdpSession(pageTarget.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  log(`导航到 ${FVTT_URL}/join`);
  await cdp.send('Page.navigate', { url: `${FVTT_URL}/join` });

  // 等待 /join 选择框或直接进入世界
  const joinDeadline = Date.now() + 30000;
  while (Date.now() < joinDeadline) {
    try {
      const ok = await cdp.evaluate(`Boolean(document.querySelector('select[name="userid"]') || window.game?.ready)`, 5000);
      if (ok) break;
    } catch { /* ignore */ }
    await sleep(500);
  }

  await tryLogin(cdp, creds);
  let state = await waitForGameReady(cdp, 90000);
  log(`已进入世界: world=${state.world} user=${state.user} isGM=${state.isGM}`);
  if (!KEEP_CANVAS) await tearDownCanvas(cdp);
  else {
    try {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    } catch { /* ignore */ }
    log('画布保持开启 (--canvas, 1440x900)');
  }

  // 检查 fvtt-bridge 是否已启用
  const modState = await cdp.evaluate(`({
    exists: Boolean(game.modules?.get('fvtt-bridge')),
    active: Boolean(game.modules?.get('fvtt-bridge')?.active),
    api: Boolean(game.fvttBridge)
  })`, 15000);
  log(`模块状态: ${JSON.stringify(modState)}`);

  if (!modState.exists) {
    throw new Error('Foundry 未识别 fvtt-bridge 模块，请确认 D:\\fvttdata\\Data\\modules\\fvtt-bridge\\module.json');
  }

  if (!modState.active) {
    log('fvtt-bridge 尚未启用，正在写入 moduleConfiguration 并重载页面...');
    await cdp.evaluate(`(async () => {
      const cfg = foundry.utils.deepClone(game.settings.get('core', 'moduleConfiguration'));
      cfg['fvtt-bridge'] = true;
      await game.settings.set('core', 'moduleConfiguration', cfg);
      return true;
    })()`, 30000);
    await cdp.send('Page.reload', { ignoreCache: false });
    await sleep(2000);
    state = await waitForGameReady(cdp, 90000);
    log(`重载后已回到世界: world=${state.world} user=${state.user} isGM=${state.isGM}`);
    await tearDownCanvas(cdp);
  }

  // 确保连接 Bridge Hub
  const connectDeadline = Date.now() + 25000;
  let connected = false;
  while (Date.now() < connectDeadline) {
    const st = await cdp.evaluate(`(() => {
      if (!window.game?.fvttBridge) return { hasApi: false };
      const s = window.game.fvttBridge.getStatus();
      if (s.state !== 'connected' && s.state !== 'connecting') {
        window.game.fvttBridge.connect();
      }
      return { hasApi: true, state: s.state, sessionId: s.sessionId };
    })()`, 10000);
    if (st?.state === 'connected') {
      log(`✅ FVTT Bridge 已连接 Hub: sessionId=${st.sessionId}`);
      connected = true;
      break;
    }
    await sleep(1000);
  }
  if (!connected) {
    log('⚠️ 暂未连接到 Hub，保持重连与进程常驻...');
  }

  // 保持常驻维持 Foundry GM <-> Hub WebSocket 会话
  setInterval(async () => {
    try {
      const s = await cdp.evaluate(`window.game?.fvttBridge?.getStatus?.()?.state || 'unknown'`, 5000);
      if (s === 'disconnected' || s === 'error') {
        await cdp.evaluate(`window.game?.fvttBridge?.connect?.()`, 5000);
      }
    } catch {
      // 忽略瞬时抖动
    }
  }, 15000);
}

main().catch((err) => {
  console.error(`[headless-gm-connect] ERROR: ${err?.message || err}`);
  process.exit(1);
});
