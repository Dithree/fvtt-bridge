/**
 * 持久化 Undo 快照存储（原子写入，最多保留 100 条最新记录）。
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const DEFAULT_MAX_ENTRIES = 100;

export class UndoStore {
  constructor(filePath, { maxEntries = DEFAULT_MAX_ENTRIES } = {}) {
    this.filePath = filePath;
    this.maxEntries = maxEntries;
    this.entries = [];
    this._load();
  }

  _load() {
    if (!this.filePath || !existsSync(this.filePath)) {
      this.entries = [];
      return;
    }
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
      if (Array.isArray(parsed)) {
        this.entries = parsed.slice(-this.maxEntries);
      }
    } catch {
      this.entries = [];
    }
  }

  _persist() {
    if (!this.filePath) return;
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.entries, null, 2), 'utf8');
    renameSync(tmp, this.filePath);
  }

  save({
    label = '',
    worldId = '',
    docType = '',
    uuid = '',
    id = '',
    parentActorId = null,
    beforeSnapshot = null,
    afterId = '',
  } = {}) {
    const snapshotId = `undo-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
    const record = {
      snapshotId,
      createdAt: new Date().toISOString(),
      label: String(label || `${docType}:${id || uuid || afterId}`),
      worldId: String(worldId || ''),
      docType: String(docType || ''),
      uuid: String(uuid || ''),
      id: String(id || afterId || ''),
      parentActorId: parentActorId || null,
      beforeSnapshot: beforeSnapshot ?? null,
      afterId: String(afterId || id || ''),
      restoredAt: null,
    };
    this.entries.push(record);
    if (this.entries.length > this.maxEntries) {
      this.entries = this.entries.slice(-this.maxEntries);
    }
    this._persist();
    return record;
  }

  get(snapshotId) {
    return this.entries.find((e) => e.snapshotId === snapshotId) || null;
  }

  list(limit = 20) {
    const n = Math.max(1, Math.min(this.maxEntries, Number(limit) || 20));
    return this.entries
      .slice(-n)
      .reverse()
      .map(({ beforeSnapshot, ...rest }) => ({
        ...rest,
        isCreateUndo: beforeSnapshot === null,
        hasBeforeSnapshot: beforeSnapshot !== null,
      }));
  }

  markRestored(snapshotId) {
    const rec = this.get(snapshotId);
    if (!rec) return null;
    rec.restoredAt = new Date().toISOString();
    this._persist();
    return rec;
  }

  get count() {
    return this.entries.length;
  }
}
