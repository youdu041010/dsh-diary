/**
 * dsh-diary - 领域操作（一个操作，两类调用方：模型工具 + 面板 UI）
 * ============================================================================
 * 所有读写在 Host 侧完成，UI 通过 HTTP 路由调用，工具直接调用同一批函数。
 * 路径白名单：只允许 root 下的相对路径，禁止 '..' 与绝对路径。
 * ============================================================================
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { readSettings, writeSettings, probeWritable, reconcileRoot } from './config.js';
import {
  appendIndex,
  foldIndex,
  hardDelete,
  localClockOf,
  localDateOf,
  localTimeOf,
  pruneStale,
  readEntry,
  readIndex,
  rebuildIndex,
  restoreTrashed,
  saveEntry,
  slugOf,
  summarize,
  trashEntry,
  writeIndex,
  writeIndexMarkdown,
} from './store.js';
import { facets, searchRows } from './search.js';

export class DiaryStore {
  constructor() {
    this.cache = { root: '', rows: [], at: 0 };
    // 启动时把散落在默认目录里的日记补进当前 root（只补缺，不覆盖）。
    try {
      reconcileRoot();
    } catch {
      // 忽略
    }
  }

  /** 当前生效的设置（每次读盘，量很小；root 变了也能立刻跟上）。 */
  config() {
    return readSettings();
  }

  root() {
    return this.config().root;
  }

  rows(force = false) {
    const root = this.root();
    const now = Date.now();
    if (!force && this.cache.root === root && this.cache.rows.length >= 0 && now - this.cache.at < 2000) {
      return this.cache.rows;
    }
    const rows = foldIndex(readIndex(root));
    this.cache = { root, rows, at: now };
    return rows;
  }

  invalidate() {
    this.cache = { root: '', rows: [], at: 0 };
  }

  health() {
    const { root, file, settings } = this.config();
    const writable = probeWritable(root);
    const rows = this.rows(true);
    return {
      ok: writable,
      root,
      settingsFile: file,
      writable,
      entries: rows.filter((row) => row.deleted !== true && row.hidden !== true).length,
      hidden: rows.filter((row) => row.hidden === true && row.deleted !== true).length,
      settings,
    };
  }

  list(query = {}) {
    const rows = this.rows();
    const limit = query.limit ?? this.config().settings.listLimit;
    const items = searchRows(rows, query.q ?? '', {
      limit,
      workspace: query.workspace ?? '',
      tag: query.tag ?? '',
      trigger: query.trigger ?? '',
      agent: query.agent ?? '',
      since: query.since ?? '',
      includeHidden: query.includeHidden === true || query.includeHidden === '1',
    });
    return { items, facets: facets(rows), total: rows.length };
  }

  entry(id) {
    const rows = this.rows();
    const row = rows.find((item) => item.id === id) ?? null;
    if (row === null) return null;
    const file = readEntry(this.root(), row.path);
    if (file === null) return { meta: row, body: '', text: '', path: row.path, missing: true };
    return { meta: row, body: file.body, text: file.text, path: row.path };
  }

  search(query, options = {}) {
    const rows = this.rows();
    return searchRows(rows, query, {
      limit: options.limit ?? 5,
      workspace: options.workspace ?? '',
      since: options.since ?? '',
      tag: options.tag ?? '',
      agent: options.agent ?? '',
    });
  }

  /** 写入一条日记。agent 传 'subagent' 时同时写入 parentSession。 */
  write(input, meta) {
    const { root, settings } = this.config();
    const now = new Date();
    const date = localDateOf(now);
    const time = localTimeOf(now);
    const id = `${date.replace(/-/gu, '')}-${time}-${Math.random().toString(36).slice(2, 6)}`;
    const entry = {
      id,
      slug: `${meta?.agent === 'subagent' ? 'sub-' : ''}${slugOf(input.title)}`,
      date,
      time,
      clock: localClockOf(now),
      title: String(input.title ?? '').trim(),
      did: String(input.did ?? '').trim(),
      learned: String(input.learned ?? '').trim(),
      pitfalls: String(input.pitfalls ?? '').trim(),
      advice: String(input.advice ?? '').trim(),
      tags: Array.isArray(input.tags) ? input.tags.slice(0, 8) : [],
      files: Array.isArray(input.files) ? input.files.slice(0, 24) : [],
      session: meta?.session ?? '',
      sessionTitle: meta?.sessionTitle ?? '',
      workspace: meta?.workspace ?? '',
      agent: meta?.agent ?? 'main',
      parentSession: meta?.parentSession ?? '',
      trigger: meta?.trigger ?? 'manual',
      contextPct: meta?.contextPct ?? 0,
      contextTokens: meta?.contextTokens ?? 0,
      contextWindow: meta?.contextWindow ?? 0,
      model: meta?.model ?? '',
      turn: meta?.turn ?? 0,
    };
    if (entry.title === '') throw new Error('diary_write: title 不能为空');
    const saved = saveEntry(root, entry);
    this.invalidate();
    if (settings && !saved.warning) {
      // 索引行已追加；INDEX.md 按需刷新（每次写都刷，代价很小）
      try {
        writeIndexMarkdown(root, this.rows(true));
      } catch {
        // 人读索引失败不影响正文
      }
    }
    return saved;
  }

  remove(id, hard) {
    const { root } = this.config();
    const rows = this.rows(true);
    const row = rows.find((item) => item.id === id);
    if (row === undefined) return { ok: false, error: '没有这条日记' };
    if (hard === true) {
      const deleted = hardDelete(root, row.path);
      this.invalidate();
      const next = this.rows(true).filter((item) => item.id !== id);
      writeIndex(root, next);
      this.invalidate();
      try {
        writeIndexMarkdown(root, this.rows(true));
      } catch {
        // 忽略
      }
      return { ok: deleted, id, hard: true };
    }
    const trashed = trashEntry(root, row.path);
    if (trashed === false) return { ok: false, error: '文件不存在或已被移动' };
    appendIndex(root, { ...row, deleted: true, trashedFrom: row.path, trashedAt: trashed.trashedAt, trashPath: trashed.to });
    this.invalidate();
    try {
      writeIndexMarkdown(root, this.rows(true));
    } catch {
      // 忽略
    }
    return { ok: true, id, hard: false, trashPath: trashed.to, trashedAt: trashed.trashedAt };
  }

  undoRemove(id) {
    const { root } = this.config();
    const rows = this.rows(true);
    const row = rows.find((item) => item.id === id && item.deleted === true);
    if (row === undefined) return { ok: false, error: '没有可撤销的删除' };
    const restored = restoreTrashed(root, row.trashPath, row.trashedFrom ?? row.path);
    if (!restored) return { ok: false, error: '回收站里的文件已不存在' };
    appendIndex(root, { ...row, deleted: false, path: row.trashedFrom ?? row.path, trashedFrom: undefined, trashPath: undefined });
    this.invalidate();
    try {
      writeIndexMarkdown(root, this.rows(true));
    } catch {
      // 忽略
    }
    return { ok: true, id };
  }

  setHidden(id, hidden) {
    const { root } = this.config();
    const rows = this.rows(true);
    const row = rows.find((item) => item.id === id);
    if (row === undefined) return { ok: false, error: '没有这条日记' };
    appendIndex(root, { ...row, hidden: hidden === true });
    this.invalidate();
    try {
      writeIndexMarkdown(root, this.rows(true));
    } catch {
      // 忽略
    }
    return { ok: true, id, hidden: hidden === true };
  }

  reindex() {
    const { root } = this.config();
    const previous = this.rows(true);
    const pruned = pruneStale(root);
    const rows = rebuildIndex(root, previous);
    this.invalidate();
    writeIndexMarkdown(root, rows);
    return { ok: true, total: rows.length, pruned, root };
  }

  updateSettings(patch) {
    const result = writeSettings(patch);
    this.invalidate();
    return { ok: true, root: result.root, settings: result.settings };
  }

  /** 同工作区最近 N 条（给开场召回与右侧栏用）。 */
  recentForWorkspace(workspace, limit) {
    const rows = this.rows()
      .filter((row) => row.deleted !== true && row.hidden !== true && row.agent !== 'subagent')
      .sort((a, b) => Number(b.at ?? 0) - Number(a.at ?? 0));
    if (!workspace) return [];
    const key = (path) => process.platform === 'win32' ? path.replace(/\//gu, '\\').toLowerCase() : path;
    const normalized = key(String(workspace));
    return rows.filter((row) => key(String(row.workspace ?? '')) === normalized)
      .slice(0, Math.max(1, Number(limit ?? 3)));
  }

  stats() {
    const rows = this.rows();
    const date = localDateOf(new Date());
    const visible = rows.filter((row) => row.deleted !== true && row.hidden !== true);
    return {
      total: visible.length,
      today: visible.filter((row) => row.date === date).length,
      last7: 0,
      workspaces: new Set(visible.map((row) => row.workspace).filter((value) => typeof value === 'string' && value !== '')).size,
      bytes: visible.reduce((sum, row) => sum + Number(row.chars ?? 0), 0),
      byTrigger: facets(rows).triggers,
    };
  }
}
