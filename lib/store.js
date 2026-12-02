/**
 * dsh-diary - 存储层
 * ============================================================================
 * 目录结构：
 *   <root>/settings.json
 *   <root>/YYYY-MM-DD/HHmmss-slug.md
 *   <root>/_trash/YYYY-MM-DD/<原文件名>.<deletedAt>.md
 *   <root>/index.jsonl        一行一条元数据（append-only，检索只读这里）
 *
 * 约定：
 *   - 正文是纯 Markdown + YAML front-matter，人可读、可被别的工具消费。
 *   - 所有写先落临时文件再 rename，避免半截文件。
 *   - index.jsonl 落地失败不影响正文（正文才是真身），下次 reindex 可重建。
 * ============================================================================
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';

const IGNORED_DIRS = new Set(['_trash', '.git', 'node_modules']);

function pad(value, size = 2) {
  return String(value).padStart(size, '0');
}

export function localDateOf(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function localTimeOf(date = new Date()) {
  return `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export function localClockOf(date = new Date()) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 文件名 slug：只保留 ASCII 安全字符，中文直接丢掉（标题另存在 front-matter）。 */
export function slugOf(title) {
  const base = String(title ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '')
    .slice(0, 48);
  return base === '' ? 'diary' : base;
}

export function yamlValue(value) {
  return JSON.stringify(String(value ?? ''));
}

function yamlList(values) {
  const items = (Array.isArray(values) ? values : [])
    .map((value) => String(value ?? '').trim())
    .filter((value) => value !== '');
  if (items.length === 0) return '[]';
  return `[${items.map((value) => JSON.stringify(value)).join(', ')}]`;
}

function bodySection(heading, value) {
  const text = String(value ?? '').trim();
  if (text === '') return `## ${heading}\n（本次没有记录）\n`;
  return `## ${heading}\n${text}\n`;
}

/** 由结构化 entry 渲染完整 Markdown。 */
export function renderMarkdown(entry) {
  const front = [
    '---',
    `id: ${yamlValue(entry.id)}`,
    `date: ${yamlValue(entry.date)}`,
    `time: ${yamlValue(entry.clock)}`,
    `title: ${yamlValue(entry.title)}`,
    `session: ${yamlValue(entry.session)}`,
    `sessionTitle: ${yamlValue(entry.sessionTitle ?? '')}`,
    `workspace: ${yamlValue(entry.workspace ?? '')}`,
    `agent: ${yamlValue(entry.agent ?? 'main')}`,
    `parentSession: ${yamlValue(entry.parentSession ?? '')}`,
    `trigger: ${yamlValue(entry.trigger)}`,
    `contextPct: ${Number(entry.contextPct ?? 0).toFixed(1)}`,
    `contextTokens: ${Math.round(Number(entry.contextTokens ?? 0))}`,
    `contextWindow: ${Math.round(Number(entry.contextWindow ?? 0))}`,
    `model: ${yamlValue(entry.model ?? '')}`,
    `turn: ${Math.round(Number(entry.turn ?? 0))}`,
    `tags: ${yamlList(entry.tags)}`,
    '---',
    '',
    `# ${entry.title}`,
    '',
    bodySection('今天做了什么', entry.did),
    bodySection('经验', entry.learned),
    bodySection('踩的坑', entry.pitfalls),
    bodySection('建议与想法', entry.advice),
  ];
  const files = (Array.isArray(entry.files) ? entry.files : []).map(String).filter(Boolean);
  if (files.length > 0) {
    front.push('## 相关文件', ...files.map((file) => `- ${file}`), '');
  }
  return `${front.join('\n').replace(/\n{3,}/gu, '\n\n')}\n`;
}

/** 极简 front-matter 解析：只认 `key: value` 与 `tags: [a, b]`。 */
export function parseFrontMatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/u.exec(text);
  if (match === null) return { data: {}, body: text };
  const data = {};
  for (const line of match[1].split(/\r?\n/u)) {
    const at = line.indexOf(':');
    if (at <= 0) continue;
    const key = line.slice(0, at).trim();
    const raw = line.slice(at + 1).trim();
    if (raw.startsWith('[') && raw.endsWith(']')) {
      // yamlList writes JSON-compatible arrays (commas, quotes and backslashes are legal in tags).
      try {
        data[key] = JSON.parse(raw);
        continue;
      } catch { /* accept older hand-written unquoted lists */ }
      data[key] = raw
        .slice(1, -1)
        .split(',')
        .map((item) => item.trim().replace(/^"|"$/gu, ''))
        .filter((item) => item !== '');
      continue;
    }
    if (raw.startsWith('"') && raw.endsWith('"')) {
      try {
        data[key] = JSON.parse(raw);
        continue;
      } catch {
        // 落回原串
      }
    }
    data[key] = raw;
  }
  return { data, body: text.slice(match[0].length) };
}

export function ensureDir(path) {
  mkdirSync(path, { recursive: true });
  return path;
}

export function indexFile(root) {
  return join(root, 'index.jsonl');
}

export function readIndex(root) {
  const file = indexFile(root);
  if (!existsSync(file)) return [];
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const rows = [];
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    try {
      const row = JSON.parse(trimmed);
      if (row !== null && typeof row === 'object' && typeof row.id === 'string') rows.push(row);
    } catch {
      // 跳过坏行，坏行不阻塞整个索引
    }
  }
  return rows;
}

/** 索引以「最新一行胜出」为准：同 id 的后续行覆盖前一行（用于 hidden/deleted 标记）。 */
export function foldIndex(rows) {
  const map = new Map();
  for (const row of rows) {
    const previous = map.get(row.id);
    map.set(row.id, previous === undefined ? row : { ...previous, ...row });
  }
  return [...map.values()];
}

export function appendIndex(root, row) {
  ensureDir(root);
  appendFileSync(indexFile(root), `${JSON.stringify(row)}\n`, 'utf8');
}

export function writeIndex(root, rows) {
  ensureDir(root);
  const file = indexFile(root);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length > 0 ? '\n' : ''), 'utf8');
  renameSync(tmp, file);
}

/** 摘要：去掉 Markdown 标记后取前 N 个字符。 */
export function summarize(text, size = 240) {
  const plain = String(text ?? '')
    .replace(/^---[\s\S]*?---\r?\n?/u, '')
    .replace(/```[\s\S]*?```/gu, ' ')
    .replace(/^#{1,6}\s+/gmu, '')
    .replace(/[*_`>#-]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return plain.length > size ? `${plain.slice(0, size)}…` : plain;
}

/** 写一条日记：正文落盘 + 索引追加。返回落盘结果。 */
export function saveEntry(root, entry) {
  const date = entry.date;
  const dir = ensureDir(join(root, date));
  let name = `${entry.time}-${entry.slug ?? slugOf(entry.title)}.md`;
  let path = join(dir, name);
  let suffix = 2;
  while (existsSync(path)) {
    name = `${entry.time}-${entry.slug ?? slugOf(entry.title)}-${suffix}.md`;
    path = join(dir, name);
    suffix += 1;
  }
  const markdown = renderMarkdown(entry);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, markdown, 'utf8');
  renameSync(tmp, path);

  const relative = `${date}/${name}`;
  const row = {
    id: entry.id,
    path: relative,
    date,
    time: entry.clock,
    title: entry.title,
    session: entry.session ?? '',
    sessionTitle: entry.sessionTitle ?? '',
    workspace: entry.workspace ?? '',
    agent: entry.agent ?? 'main',
    parentSession: entry.parentSession ?? '',
    trigger: entry.trigger,
    pct: Number(entry.contextPct ?? 0),
    tokens: Math.round(Number(entry.contextTokens ?? 0)),
    window: Math.round(Number(entry.contextWindow ?? 0)),
    model: entry.model ?? '',
    turn: Math.round(Number(entry.turn ?? 0)),
    tags: Array.isArray(entry.tags) ? entry.tags : [],
    files: Array.isArray(entry.files) ? entry.files : [],
    chars: markdown.length,
    summary: summarize(markdown),
    at: Date.now(),
  };
  const result = { row, path, relative, bytes: Buffer.byteLength(markdown, 'utf8') };
  try {
    appendIndex(root, row);
  } catch (error) {
    // rename 已提交正文；不能谎报整条失败，让调用方重试写出重复正文。
    result.warning = `正文已保存，索引未更新（${error.code ?? '写入失败'}）。请勿重复写入；修复索引写入问题后，在日记面板选择“重建索引”。`;
  }
  return result;
}

export function entryPath(root, relative) {
  const safe = String(relative ?? '').replace(/\\/gu, '/');
  if (safe === '' || safe.includes('..') || safe.startsWith('/')) return null;
  const path = join(root, safe);
  return existsSync(path) ? path : null;
}

export function readEntry(root, relative) {
  const path = entryPath(root, relative);
  if (path === null) return null;
  try {
    const text = readFileSync(path, 'utf8');
    const parsed = parseFrontMatter(text);
    return { text, body: parsed.body, meta: parsed.data, path, relative };
  } catch {
    return null;
  }
}

/** 软删除：移到 _trash/<date>/。 */
export function trashEntry(root, relative) {
  const path = entryPath(root, relative);
  if (path === null) return false;
  const stamp = Date.now();
  const targetDir = ensureDir(join(root, '_trash', String(relative).split('/')[0] ?? 'misc'));
  const target = join(targetDir, `${basename(path)}.${stamp}.md`);
  renameSync(path, target);
  return { from: path, to: target, trashedAt: stamp };
}

/** 撤销软删除。 */
export function restoreTrashed(root, absolutePath, relative) {
  const path = entryPath(root, relative);
  if (path !== null) return false;
  if (!existsSync(absolutePath)) return false;
  ensureDir(join(root, String(relative).split('/')[0] ?? 'misc'));
  renameSync(absolutePath, join(root, relative));
  return true;
}

export function hardDelete(root, relative) {
  const path = entryPath(root, relative);
  if (path === null) return false;
  unlinkSync(path);
  return true;
}

// renderMarkdown 在末尾生成相关文件段；旧正文无需转换格式即可恢复这一列。
function relatedFiles(body) {
  const lines = body.trimEnd().split(/\r?\n/u);
  const at = lines.lastIndexOf('## 相关文件');
  const items = at < 0 ? [] : lines.slice(at + 1);
  return items.every((line) => line.startsWith('- ')) ? items.map((line) => line.slice(2)) : [];
}

/** 扫盘重建索引：以磁盘为准，保留已有的 hidden/deleted 标记。 */
export function rebuildIndex(root, previousRows = []) {
  const previous = new Map();
  for (const row of foldIndex(previousRows)) previous.set(row.id, row);
  const rows = [];
  let dates = [];
  try {
    dates = readdirSync(root, { withFileTypes: true })
      .filter((dirent) => dirent.isDirectory() && !IGNORED_DIRS.has(dirent.name) && /^\d{4}-\d{2}-\d{2}$/u.test(dirent.name))
      .map((dirent) => dirent.name)
      .sort()
      .reverse();
  } catch {
    return [];
  }
  for (const date of dates) {
    let files = [];
    try {
      files = readdirSync(join(root, date)).filter((name) => name.endsWith('.md'));
    } catch {
      continue;
    }
    for (const name of files.sort()) {
      const relative = `${date}/${name}`;
      let text = '';
      try {
        text = readFileSync(join(root, relative), 'utf8');
      } catch {
        continue;
      }
      const parsed = parseFrontMatter(text);
      const id = typeof parsed.data.id === 'string' && parsed.data.id !== '' ? parsed.data.id : `${date}-${name.replace(/\.md$/u, '')}`;
      const previousRow = previous.get(id) ?? {};
      rows.push({
        id,
        path: relative,
        date,
        time: typeof parsed.data.time === 'string' ? parsed.data.time : name.slice(0, 8),
        title: typeof parsed.data.title === 'string' ? parsed.data.title : name.replace(/\.md$/u, ''),
        session: parsed.data.session ?? '',
        sessionTitle: parsed.data.sessionTitle ?? '',
        workspace: parsed.data.workspace ?? '',
        agent: parsed.data.agent ?? 'main',
        parentSession: parsed.data.parentSession ?? '',
        trigger: parsed.data.trigger ?? 'manual',
        pct: Number(parsed.data.contextPct ?? 0),
        tokens: Number(parsed.data.contextTokens ?? 0),
        window: Number(parsed.data.contextWindow ?? 0),
        model: parsed.data.model ?? '',
        turn: Number(parsed.data.turn ?? 0),
        tags: Array.isArray(parsed.data.tags) ? parsed.data.tags : [],
        files: relatedFiles(parsed.body),
        chars: text.length,
        summary: summarize(text),
        at: previousRow.at ?? Date.now(),
        ...previousRow.hidden === true ? { hidden: true } : {},
        ...previousRow.deleted === true ? { deleted: true } : {},
        ...previousRow.trashedFrom === undefined ? {} : { trashedFrom: previousRow.trashedFrom, trashedAt: previousRow.trashedAt },
      });
    }
  }
  // 已软删的正文不在日期目录。只保留本 root 回收站中仍有对应文件的撤销记录。
  const live = new Set(rows.map((row) => row.id));
  for (const row of previous.values()) {
    if (row.deleted !== true || live.has(row.id) || !Number.isSafeInteger(row.trashedAt)) continue;
    const match = /^(\d{4}-\d{2}-\d{2})\/([^/\\]+\.md)$/u.exec(row.path ?? '');
    if (!match) continue;
    const trashPath = join(root, '_trash', match[1], `${match[2]}.${row.trashedAt}.md`);
    if (existsSync(trashPath)) rows.push({ ...row, trashPath, trashedFrom: row.path });
  }
  writeIndex(root, rows);
  return rows;
}

/** 索引重建后生成人读版 INDEX.md。 */
export function writeIndexMarkdown(root, rows) {
  const visible = rows.filter((row) => row.deleted !== true && row.hidden !== true);
  const byDate = new Map();
  for (const row of visible) {
    const list = byDate.get(row.date) ?? [];
    list.push(row);
    byDate.set(row.date, list);
  }
  const lines = ['# 日记索引', ''];
  for (const [date, list] of [...byDate.entries()].sort().reverse()) {
    lines.push(`## ${date}`);
    for (const row of list.sort((a, b) => String(a.time).localeCompare(String(b.time)))) {
      const mark = row.agent === 'subagent' ? ' [子代理]' : '';
      lines.push(`- ${row.time} · ${row.title}${mark} — \`${row.path}\` (${row.trigger})`);
    }
    lines.push('');
  }
  if (visible.length === 0) lines.push('（还没有日记）', '');
  const file = join(root, 'INDEX.md');
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, lines.join('\n'), 'utf8');
  renameSync(tmp, file);
  return file;
}

export function pruneStale(root) {
  try {
    const trash = join(root, '_trash');
    if (!existsSync(trash)) return 0;
    let removed = 0;
    const cutoff = Date.now() - 1000 * 60 * 60 * 24 * 30;
    for (const dirent of readdirSync(trash, { withFileTypes: true })) {
      if (!dirent.isDirectory()) continue;
      const dir = join(trash, dirent.name);
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        try {
          // rename 不会更新 mtime；保留期从软删除的时间戳算起，不能按正文写入日清除。
          const stamp = /\.md\.(\d+)\.md$/u.exec(name);
          if (stamp && Number(stamp[1]) < cutoff) {
            rmSync(path, { force: true });
            removed += 1;
          }
        } catch {
          // 忽略单文件失败
        }
      }
    }
    return removed;
  } catch {
    return 0;
  }
}
