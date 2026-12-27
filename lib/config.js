/**
 * dsh-diary - 设置
 * ============================================================================
 * 设置文件放在**固定位置** ~/.dsh/dsh-diary/settings.json：
 *   - 如果 settings.json 跟着「日记目录」走，那改了日记目录之后下次就找不到它，
 *     读回默认值 → 目录又被改回去（这是本插件早期版本的真实 bug）。
 *   - 固定位置也意味着：改目录不会丢设置，删掉它即恢复默认。
 *
 * 日记正文放在 `settings.root`（空串 = 默认目录 ~/.dsh/dsh-diary）。
 * 改目录时由 entries.js 调用 migrateData() 把已有日记搬过去。
 * 所有写操作都是「先写临时文件再 rename」，避免半截 JSON。
 * ============================================================================
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const PLUGIN = 'dsh-diary';

export const DEFAULTS = {
  /** 日记根目录；空串表示用默认目录。 */
  root: '',
  /** 33% 档：是否启用。 */
  bandLow: true,
  /** 67% 档：是否启用。 */
  bandHigh: true,
  /** 33% 档的阈值（百分比数字）。 */
  lowPct: 33,
  /** 67% 档的阈值。 */
  highPct: 67,
  /** 回滞：跌回 阈值-该值 才重新武装。 */
  hysteresisPct: 6,
  /**
   * 两次检查点之间，上下文至少再涨多少个百分点。
   * 实测教训：原来用「轮数 + token 增长」判定冷却，而 turn 常常取不到（恒 0），
   * 导致冷却形同虚设，同一会话 2 分钟内连发 5 次。改为百分比增长后不再依赖 turn。
   */
  minPctGain: 8,
  /** 两次检查点之间的最小时间间隔（毫秒），默认 10 分钟。 */
  cooldownMs: 600000,
  /** 检查点发出后模型一直不写，超过这个时间就放弃并记 missed（毫秒）。 */
  pendingTimeoutMs: 900000,
  /** 同一条检查点最多提醒几次（模型不写就放弃，记 missed）。 */
  remindMaxSteps: 2,
  /** 是否记录子代理会话的日记。 */
  captureSubagent: false,
  /** 新会话开场是否把同工作区历史日记注入模型上下文（默认只展示）。 */
  recallOnSessionStart: false,
  /** /diary-compact 在日记没写成时是否仍然压缩。 */
  compactEvenIfDiaryFails: true,
  /** /diary-compact 等待日记写成的超时（毫秒）。 */
  compactWaitMs: 90000,
  /** /diary-compact 压缩前等待 agent 空闲（无 openTurn）的超时（毫秒）。 */
  compactIdleWaitMs: 15000,
  /** 面板里列出多少条。 */
  listLimit: 200,
  /** 历史召回条数。 */
  recallLimit: 3,
};

const DATE_DIR = /^\d{4}-\d{2}-\d{2}$/u;

/** 设置文件的固定位置，同时是默认的日记目录。 */
export function bootstrapDir() {
  return join(homedir(), '.dsh', 'dsh-diary');
}

export function settingsPath() {
  return join(bootstrapDir(), 'settings.json');
}

export function resolveRoot(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  return value === '' ? bootstrapDir() : value;
}

function coerce(patch, base) {
  const next = { ...base };
  const num = (key, min, max) => {
    const value = Number(patch[key]);
    if (Number.isFinite(value)) next[key] = Math.min(max, Math.max(min, Math.round(value)));
  };
  const bool = (key) => {
    if (typeof patch[key] === 'boolean') next[key] = patch[key];
  };
  const text = (key) => {
    if (typeof patch[key] === 'string') next[key] = patch[key];
  };
  text('root');
  bool('bandLow');
  bool('bandHigh');
  num('lowPct', 5, 95);
  num('highPct', 5, 99);
  num('hysteresisPct', 0, 30);
  num('minPctGain', 0, 90);
  num('cooldownMs', 0, 24 * 60 * 60 * 1000);
  num('pendingTimeoutMs', 60000, 24 * 60 * 60 * 1000);
  num('remindMaxSteps', 1, 10);
  bool('captureSubagent');
  bool('recallOnSessionStart');
  bool('compactEvenIfDiaryFails');
  num('compactWaitMs', 5000, 600000);
  num('compactIdleWaitMs', 1000, 600000);
  num('listLimit', 20, 5000);
  num('recallLimit', 1, 20);
  if (next.lowPct >= next.highPct) next.lowPct = Math.min(base.lowPct, next.highPct - 5);
  return next;
}

/**
 * 读设置。
 * @returns { root, file, settings } —— root 是**生效的日记目录**（settings.root 或默认）。
 */
export function readSettings() {
  const file = settingsPath();
  let stored = {};
  try {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) stored = parsed;
    }
  } catch {
    stored = {};
  }
  const settings = coerce(stored, { ...DEFAULTS });
  return { root: resolveRoot(settings.root), file, settings };
}

/**
 * 把旧目录里的日记搬到新目录（只补缺，不覆盖）。
 * @returns 迁移的条目数；同目录或目标已有索引时返回 0。
 */
export function migrateData(from, to) {
  if (from === to) return 0;
  if (!existsSync(from)) return 0;
  if (existsSync(join(to, 'index.jsonl'))) return 0;
  let dates = [];
  try {
    dates = readdirSync(from, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return 0;
  }
  let moved = 0;
  try {
    mkdirSync(to, { recursive: true });
  } catch {
    return 0;
  }
  for (const name of dates) {
    const source = join(from, name);
    const target = join(to, name);
    if (name === '.git' || name === 'node_modules') continue;
    try {
      cpSync(source, target, { recursive: true, force: false, errorOnExist: false });
      moved += 1;
    } catch {
      // 单目录失败不影响其它
    }
  }
  // 索引与人读索引一并带过去（数据目录的 settings.json 不再使用，跳过）
  for (const file of ['index.jsonl', 'INDEX.md']) {
    const source = join(from, file);
    if (!existsSync(source)) continue;
    try {
      const content = readFileSync(source);
      writeFileSync(join(to, file), content);
    } catch {
      // 忽略
    }
  }
  return moved;
}

/** 写设置；root 变更时先把数据搬过去。 */
export function writeSettings(patch) {
  const current = readSettings();
  const next = coerce(patch ?? {}, current.settings);
  const nextRoot = resolveRoot(next.root);
  if (nextRoot !== current.root) migrateData(current.root, nextRoot);
  const file = settingsPath();
  try {
    mkdirSync(bootstrapDir(), { recursive: true });
  } catch {
    // 写盘失败会在下面抛
  }
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  renameSync(tmp, file);
  return { root: nextRoot, settings: next, migrated: nextRoot !== current.root };
}

/** 目录可写性自检：真实写一个探针文件。 */
export function probeWritable(root) {
  try {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, '.write-probe'), 'ok', 'utf8');
    return true;
  } catch {
    return false;
  }
}

/** 首次启动/换目录后的对账：把散落在默认目录里的日记补进当前 root。 */
export function reconcileRoot() {
  const { root } = readSettings();
  return migrateData(bootstrapDir(), root);
}

export { DATE_DIR };
