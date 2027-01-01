/**
 * 服务端只读 FVTT 聊天唤醒监听器（零浏览器、零锁、零第三方依赖）。
 * 通过只读增量解析 Foundry VTT 活跃世界 data/messages/*.log（LevelDB WAL），
 * 在没有任何浏览器会话连接 Hub 的待机（IDLE）状态下，也能即时捕捉聊天框里的 @ 唤醒词
 * 并向 SSE 广播 `chat.wake` 事件，唤醒外部 Bot 启动无头玩家会话上线。
 */
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync, watch } from 'node:fs';
import { join } from 'node:path';
import { isSystemChatCard, matchWakeKeyword, parseWakeKeywords } from '../module/scripts/player-hooks.mjs';

const BLOCK_SIZE = 32768;
const HEADER_SIZE = 7;

function readVarint(buf, offset) {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length && shift <= 35) {
    const b = buf[pos++];
    result += (b & 0x7f) * (2 ** shift);
    if ((b & 0x80) === 0) return { value: result, next: pos };
    shift += 7;
  }
  return null;
}

/**
 * 解析 LevelDB WAL（*.log）增量字节流为完整的 WriteBatch 列表。
 * 若末尾存在未写完的残缺记录，nextOffset 会停在最后一条完整记录末尾以便下次继续读取。
 */
export function parseLevelDbWalRecords(buf, startFileOffset = 0) {
  const batches = [];
  let rel = 0;
  let filePos = startFileOffset;
  let pendingChunks = [];
  let lastSafeFilePos = startFileOffset;

  while (rel < buf.length) {
    const inBlock = filePos % BLOCK_SIZE;
    const remInBlock = BLOCK_SIZE - inBlock;

    if (remInBlock < HEADER_SIZE) {
      if (buf.length - rel < remInBlock) break;
      rel += remInBlock;
      filePos += remInBlock;
      if (pendingChunks.length === 0) lastSafeFilePos = filePos;
      continue;
    }

    if (buf.length - rel < HEADER_SIZE) break;

    const len = buf.readUInt16LE(rel + 4);
    const recType = buf[rel + 6];

    if (recType === 0) {
      if (buf.length - rel < remInBlock) break;
      rel += remInBlock;
      filePos += remInBlock;
      if (pendingChunks.length === 0) lastSafeFilePos = filePos;
      continue;
    }

    if (recType < 1 || recType > 4 || len > remInBlock - HEADER_SIZE) {
      // 首次挂载时若恰好位于异常边界，跳过本段避免卡死
      lastSafeFilePos = startFileOffset + buf.length;
      break;
    }

    if (buf.length - rel < HEADER_SIZE + len) break;

    const chunk = buf.subarray(rel + HEADER_SIZE, rel + HEADER_SIZE + len);
    rel += HEADER_SIZE + len;
    filePos += HEADER_SIZE + len;

    if (recType === 1) {
      pendingChunks = [];
      batches.push(chunk);
      lastSafeFilePos = filePos;
    } else if (recType === 2) {
      pendingChunks = [chunk];
    } else if (recType === 3) {
      if (pendingChunks.length > 0) pendingChunks.push(chunk);
    } else if (recType === 4) {
      if (pendingChunks.length > 0) {
        pendingChunks.push(chunk);
        batches.push(Buffer.concat(pendingChunks));
        pendingChunks = [];
        lastSafeFilePos = filePos;
      }
    }
  }

  return { batches, nextOffset: lastSafeFilePos };
}

/**
 * 解析单条 LevelDB WriteBatch 中的 Put/Delete 操作。
 */
export function parseWriteBatch(batchBuf) {
  if (!batchBuf || batchBuf.length < 12) return [];
  const count = batchBuf.readUInt32LE(8);
  const ops = [];
  let pos = 12;

  for (let i = 0; i < count && pos < batchBuf.length; i += 1) {
    const tag = batchBuf[pos++];
    const keyLen = readVarint(batchBuf, pos);
    if (!keyLen || keyLen.next + keyLen.value > batchBuf.length) break;
    const key = batchBuf.subarray(keyLen.next, keyLen.next + keyLen.value).toString('utf8');
    pos = keyLen.next + keyLen.value;

    if (tag === 1) {
      const valLen = readVarint(batchBuf, pos);
      if (!valLen || valLen.next + valLen.value > batchBuf.length) break;
      const value = batchBuf.subarray(valLen.next, valLen.next + valLen.value).toString('utf8');
      pos = valLen.next + valLen.value;
      ops.push({ type: 'put', key, value });
    } else if (tag === 0) {
      ops.push({ type: 'del', key });
    } else {
      break;
    }
  }

  return ops;
}

function stripHtmlText(html) {
  return String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function findLatestWalFile(messagesDir) {
  if (!existsSync(messagesDir)) return null;
  let entries;
  try {
    entries = readdirSync(messagesDir);
  } catch {
    return null;
  }
  const logs = [];
  for (const name of entries) {
    if (!name.endsWith('.log')) continue;
    const full = join(messagesDir, name);
    try {
      const st = statSync(full);
      if (st.isFile()) {
        const num = Number.parseInt(name.replace(/\.log$/i, ''), 10);
        logs.push({ name, full, size: st.size, mtimeMs: st.mtimeMs, num: Number.isFinite(num) ? num : -1 });
      }
    } catch {
      // 忽略瞬时删除
    }
  }
  if (!logs.length) return null;
  logs.sort((a, b) => (b.num - a.num) || (b.mtimeMs - a.mtimeMs));
  return logs[0];
}

export function createChatWakeWatcher({
  worldsDir,
  fvttUrl = 'http://127.0.0.1:30000',
  explicitWorld = '',
  keywords = ['@ai'],
  pollMs = 1000,
  worldPollMs = 15000,
  hasActiveSession = () => false,
  onWake = () => {},
  fetchImpl = globalThis.fetch,
}) {
  const normalizedKeywords = Array.isArray(keywords)
    ? keywords.map((k) => String(k || '').trim()).filter(Boolean)
    : parseWakeKeywords(keywords);
  const cleanFvttUrl = String(fvttUrl || 'http://127.0.0.1:30000').trim().replace(/\/+$/, '');
  const startedAt = Date.now();

  let activeWorld = String(explicitWorld || '').trim();
  let activeLogPath = null;
  let activeLogOffset = 0;
  let dirWatcher = null;
  let debounceTimer = null;
  let pollTimer = null;
  let worldTimer = null;
  let stopped = false;
  const seenIds = new Set();

  function markSeen(id) {
    if (!id) return true;
    const key = String(id);
    if (seenIds.has(key)) return false;
    seenIds.add(key);
    if (seenIds.size > 500) {
      const first = seenIds.values().next().value;
      if (first) seenIds.delete(first);
    }
    return true;
  }

  function processChatDoc(doc) {
    if (!doc || typeof doc !== 'object') return;
    const id = doc._id || doc.id || null;
    if (!markSeen(id)) return;

    const ts = Number(doc.timestamp || 0);
    if (ts > 0 && ts < startedAt - 5000) return;

    if (doc.flags?.['fvtt-bridge']?.fromBot === true) return;
    if (Array.isArray(doc.rolls) && doc.rolls.length > 0) return;
    if (isSystemChatCard(doc)) return;

    const cleanText = stripHtmlText(doc.content);
    if (!cleanText) return;

    const matchedKeyword = matchWakeKeyword(cleanText, normalizedKeywords);
    if (!matchedKeyword) return;

    // 已有在线浏览器会话时交由浏览器 Hook 广播，避免重复唤醒
    if (hasActiveSession()) return;

    onWake({
      id,
      speaker: String(doc.speaker?.alias || '').trim(),
      authorId: doc.author ? String(doc.author) : null,
      content: cleanText,
      matchedKeyword,
      fromBot: false,
      isSystemCard: false,
      worldId: activeWorld || null,
      source: 'server-wal',
      timestamp: ts || Date.now(),
    });
  }

  function scanActiveWorld(initializeToEof = false) {
    if (stopped || !activeWorld || !worldsDir) return;
    const messagesDir = join(worldsDir, activeWorld, 'data', 'messages');
    const latest = findLatestWalFile(messagesDir);
    if (!latest) return;

    if (latest.full !== activeLogPath) {
      const isInitialAttach = !activeLogPath || initializeToEof;
      activeLogPath = latest.full;
      activeLogOffset = isInitialAttach ? latest.size : 0;
      if (isInitialAttach) return;
    }

    if (latest.size < activeLogOffset) {
      // 文件被截断/重建
      activeLogOffset = 0;
    }
    if (latest.size <= activeLogOffset) return;

    const bytesToRead = latest.size - activeLogOffset;
    if (bytesToRead <= 0 || bytesToRead > 8 * 1024 * 1024) {
      activeLogOffset = latest.size;
      return;
    }

    let fd;
    let buf;
    try {
      fd = openSync(activeLogPath, 'r');
      buf = Buffer.allocUnsafe(bytesToRead);
      const actuallyRead = readSync(fd, buf, 0, bytesToRead, activeLogOffset);
      buf = buf.subarray(0, actuallyRead);
    } catch {
      return;
    } finally {
      if (fd !== undefined) {
        try {
          closeSync(fd);
        } catch {
          // 忽略
        }
      }
    }

    const { batches, nextOffset } = parseLevelDbWalRecords(buf, activeLogOffset);
    activeLogOffset = nextOffset;

    for (const batch of batches) {
      const ops = parseWriteBatch(batch);
      for (const op of ops) {
        if (op.type !== 'put' || !op.key.startsWith('!messages!')) continue;
        try {
          const doc = JSON.parse(op.value);
          processChatDoc(doc);
        } catch {
          // 忽略非 JSON 条目
        }
      }
    }
  }

  function attachDirWatcher() {
    if (dirWatcher) {
      try {
        dirWatcher.close();
      } catch {
        // 忽略
      }
      dirWatcher = null;
    }
    if (stopped || !activeWorld || !worldsDir) return;
    const messagesDir = join(worldsDir, activeWorld, 'data', 'messages');
    if (!existsSync(messagesDir)) return;
    try {
      dirWatcher = watch(messagesDir, () => {
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          debounceTimer = null;
          scanActiveWorld(false);
        }, 100);
        debounceTimer.unref?.();
      });
      dirWatcher.on?.('error', () => {
        // 轮询兜底会继续工作
      });
    } catch {
      // 忽略 fs.watch 失败，依赖 pollTimer 兜底
    }
  }

  function switchWorld(nextWorld) {
    const clean = String(nextWorld || '').trim();
    if (!clean || clean === activeWorld) return;
    activeWorld = clean;
    activeLogPath = null;
    activeLogOffset = 0;
    scanActiveWorld(true);
    attachDirWatcher();
  }

  async function refreshActiveWorld() {
    if (stopped || explicitWorld || typeof fetchImpl !== 'function') return;
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 2500);
      timer.unref?.();
      try {
        const res = await fetchImpl(`${cleanFvttUrl}/api/status`, { signal: ac.signal });
        if (!res.ok) return;
        const json = await res.json();
        if (json?.active && typeof json.world === 'string' && json.world.trim()) {
          switchWorld(json.world.trim());
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Foundry 尚未启动或重启中，下次轮询再试
    }
  }

  function start() {
    if (!worldsDir || normalizedKeywords.length === 0) return;
    if (activeWorld) {
      scanActiveWorld(true);
      attachDirWatcher();
    } else {
      void refreshActiveWorld();
    }
    if (!explicitWorld && worldPollMs > 0) {
      worldTimer = setInterval(() => {
        void refreshActiveWorld();
      }, worldPollMs);
      worldTimer.unref?.();
    }
    if (pollMs > 0) {
      pollTimer = setInterval(() => {
        scanActiveWorld(false);
      }, pollMs);
      pollTimer.unref?.();
    }
  }

  function stop() {
    stopped = true;
    if (debounceTimer) clearTimeout(debounceTimer);
    if (pollTimer) clearInterval(pollTimer);
    if (worldTimer) clearInterval(worldTimer);
    debounceTimer = null;
    pollTimer = null;
    worldTimer = null;
    if (dirWatcher) {
      try {
        dirWatcher.close();
      } catch {
        // 忽略
      }
      dirWatcher = null;
    }
  }

  function getStatus() {
    return {
      enabled: Boolean(worldsDir && normalizedKeywords.length > 0),
      activeWorld: activeWorld || null,
      keywords: normalizedKeywords,
      logFile: activeLogPath ? activeLogPath.split(/[\\/]/).pop() : null,
    };
  }

  return {
    start,
    stop,
    scanOnce: () => scanActiveWorld(false),
    refreshActiveWorld,
    getStatus,
  };
}
