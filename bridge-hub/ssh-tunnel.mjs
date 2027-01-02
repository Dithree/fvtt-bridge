/**
 * 方案 B：本机 SSH 回环隧道（127.0.0.1:<localPort> -> 远端 127.0.0.1:<remotePort>）。
 * 绕过 Chrome 142+/159 对本地网络的访问拦截，同时保持 Foundry 侧仍为 localhost。
 */
import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SSH_TARGET_RE = /^[A-Za-z0-9._@:-]+$/;

export function validateSshTarget(target) {
  const s = String(target || '').trim();
  if (!s || s.startsWith('-') || !SSH_TARGET_RE.test(s)) {
    const err = new Error('SSH 目标非法：必须为 [user@]host 形式，不能为空、不能以 - 开头、不能包含空格或非法字符');
    err.code = 'INVALID_SSH_TARGET';
    throw err;
  }
  return s;
}

export function expandHomePath(p) {
  const s = String(p || '');
  if (s === '~') return homedir();
  if (s.startsWith('~/') || s.startsWith('~\\')) return join(homedir(), s.slice(2));
  return s;
}

export function probeLocalPort(port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const n = Number(port);
    if (!Number.isFinite(n) || n <= 0) return resolve(false);
    let done = false;
    const socket = connect({ host: '127.0.0.1', port: n });
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { socket.destroy(); } catch { /* ignore */ }
      resolve(ok);
    };
    socket.setTimeout(Math.max(50, Number(timeoutMs) || 1200));
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

export async function probeFoundryStatus(port, timeoutMs = 1500) {
  const n = Number(port);
  if (!Number.isFinite(n) || n <= 0) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(100, Number(timeoutMs) || 1500));
  try {
    const res = await fetch('http://127.0.0.1:' + n + '/api/status', { signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function pick(obj, names, fallback) {
  for (const name of names) {
    if (obj && obj[name] !== undefined && obj[name] !== null && obj[name] !== '') return obj[name];
  }
  return fallback;
}

function toPort(v, fallback) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
}

export function createSshTunnelManager({ getConfig } = {}) {
  let child = null;
  let lastError = null;
  let startedAt = null;
  let stderrBuf = '';

  function readBaseConfig() {
    let raw = {};
    try { raw = typeof getConfig === 'function' ? (getConfig() || {}) : {}; } catch { raw = {}; }
    if (raw && raw.values && typeof raw.values === 'object') raw = raw.values;
    return raw || {};
  }

  function buildConfig(overrides = {}) {
    const base = readBaseConfig();
    const merged = { ...base, ...(overrides || {}) };
    const sshTarget = String(pick(merged, ['sshTarget', 'FVTT_SSH_TARGET'], '')).trim();
    const sshIdentityFile = String(pick(merged, ['sshIdentityFile', 'FVTT_SSH_IDENTITY_FILE', 'identityFile'], '')).trim();
    const sshPort = toPort(pick(merged, ['sshPort', 'FVTT_SSH_PORT'], 22), 22);
    const localPort = toPort(pick(merged, ['localPort', 'FVTT_TUNNEL_LOCAL_PORT', 'tunnelLocalPort'], 30000), 30000);
    const remoteHost = String(pick(merged, ['remoteHost', 'FVTT_TUNNEL_REMOTE_HOST', 'tunnelRemoteHost'], '127.0.0.1')).trim() || '127.0.0.1';
    const remotePort = toPort(pick(merged, ['remotePort', 'FVTT_TUNNEL_REMOTE_PORT', 'tunnelRemotePort'], 30000), 30000);
    return { sshTarget, sshIdentityFile, sshPort, localPort, remoteHost, remotePort };
  }

  async function status() {
    const cfg = buildConfig({});
    const running = Boolean(child && child.exitCode === null && !child.killed);
    const reachable = await probeLocalPort(cfg.localPort, 500);
    const foundryStatus = reachable ? await probeFoundryStatus(cfg.localPort, 900) : null;
    return {
      running,
      managedPid: running ? child.pid : null,
      external: Boolean(reachable && !running),
      configured: Boolean(cfg.sshTarget),
      sshTarget: cfg.sshTarget,
      sshIdentityFile: cfg.sshIdentityFile,
      sshPort: cfg.sshPort,
      localPort: cfg.localPort,
      remoteHost: cfg.remoteHost,
      remotePort: cfg.remotePort,
      localUrl: 'http://127.0.0.1:' + cfg.localPort,
      reachable,
      foundryStatus,
      lastError: lastError || null,
      startedAt,
    };
  }

  async function start(overrideOpts = {}) {
    const cfg = buildConfig(overrideOpts || {});
    try {
      validateSshTarget(cfg.sshTarget);
    } catch (err) {
      lastError = err.message;
      return { ok: false, error: { code: err.code || 'INVALID_SSH_TARGET', message: err.message }, ...(await status()) };
    }
    const runningNow = Boolean(child && child.exitCode === null && !child.killed);
    if (runningNow && await probeLocalPort(cfg.localPort, 500)) {
      return { ok: true, alreadyRunning: true, ...(await status()) };
    }
    if (await probeLocalPort(cfg.localPort, 500)) {
      return { ok: true, external: true, ...(await status()) };
    }
    if (runningNow) {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      child = null;
    }
    const args = [
      '-N',
      '-L', '127.0.0.1:' + cfg.localPort + ':' + cfg.remoteHost + ':' + cfg.remotePort,
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'BatchMode=yes',
      '-o', 'ServerAliveInterval=30',
      '-o', 'ServerAliveCountMax=3',
      '-o', 'ConnectTimeout=10',
    ];
    if (cfg.sshPort && Number(cfg.sshPort) !== 22) args.push('-p', String(cfg.sshPort));
    if (cfg.sshIdentityFile) args.push('-i', expandHomePath(cfg.sshIdentityFile));
    args.push(cfg.sshTarget);
    stderrBuf = '';
    lastError = null;
    let proc;
    try {
      proc = spawn('ssh', args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    } catch (err) {
      lastError = err?.message || String(err);
      return { ok: false, error: { code: 'SSH_SPAWN_FAILED', message: lastError }, ...(await status()) };
    }
    child = proc;
    startedAt = Date.now();
    proc.stderr?.on('data', (chunk) => {
      stderrBuf = (stderrBuf + String(chunk)).slice(-4096);
    });
    proc.on('error', (err) => {
      lastError = err?.message || String(err);
      if (child === proc) child = null;
    });
    proc.on('exit', (code) => {
      if (child === proc) child = null;
      if (code && !lastError) lastError = 'ssh 已退出 (code=' + code + ')';
    });
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      if (await probeLocalPort(cfg.localPort, 250)) {
        return { ok: true, ...(await status()) };
      }
      if (proc.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    const message = lastError || stderrBuf.trim() || 'SSH 隧道启动超时（12s 内本地端口未就绪）';
    lastError = message;
    try { if (proc.exitCode === null) proc.kill('SIGTERM'); } catch { /* ignore */ }
    if (child === proc) child = null;
    return { ok: false, error: { code: 'SSH_TUNNEL_FAILED', message }, ...(await status()) };
  }

  async function stop() {
    const proc = child;
    if (!proc || proc.exitCode !== null) {
      child = null;
      return { ok: true, stopped: false, ...(await status()) };
    }
    try { proc.kill('SIGTERM'); } catch { /* ignore */ }
    const deadline = Date.now() + 1500;
    while (proc.exitCode === null && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 80));
    }
    if (proc.exitCode === null) {
      try { proc.kill('SIGKILL'); } catch { /* ignore */ }
    }
    if (child === proc) child = null;
    startedAt = null;
    return { ok: true, stopped: true, ...(await status()) };
  }

  function stopSync() {
    const proc = child;
    child = null;
    startedAt = null;
    if (!proc) return;
    try { if (proc.exitCode === null) proc.kill('SIGTERM'); } catch { /* ignore */ }
  }

  return { status, start, stop, stopSync };
}
