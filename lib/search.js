/**
 * dsh-diary - 检索
 * ============================================================================
 * 纯关键词、无外部依赖：
 *   - ASCII 走小写词切分（长度 >= 2）
 *   - CJK 走二元组（bigram），中文不需要分词器
 *   - 字段权重：title 3 / tags 2.5 / files 2 / summary 1 / workspace 1
 *   - 加分项：同工作区（前缀匹配）+0.8，近期 +0.3
 * 数据量级：一万条索引在内存里扫一遍是毫秒级，不需要倒排表。
 * ============================================================================
 */
const CJK = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/u;

export function tokenize(text) {
  const source = String(text ?? '').toLowerCase();
  const tokens = new Set();
  for (const word of source.match(/[a-z0-9][a-z0-9._+-]*/gu) ?? []) {
    if (word.length >= 2) tokens.add(word);
  }
  const chars = [...source];
  for (let index = 0; index + 1 < chars.length; index += 1) {
    const pair = chars[index] + chars[index + 1];
    if (CJK.test(chars[index]) && CJK.test(chars[index + 1])) tokens.add(pair);
  }
  if (tokens.size === 0 && source.trim() !== '') tokens.add(source.trim().slice(0, 32));
  return tokens;
}

function flatten(value) {
  return String(value ?? '').toLowerCase();
}

function matchScore(row, tokens) {
  const title = flatten(row.title);
  const tags = flatten((row.tags ?? []).join(' '));
  const files = flatten((row.files ?? []).join(' '));
  const summary = flatten(row.summary);
  const space = flatten(row.workspace);
  const sessionTitle = flatten(row.sessionTitle);
  let score = 0;
  for (const token of tokens) {
    if (title.includes(token)) score += 3;
    if (tags.includes(token)) score += 2.5;
    if (files.includes(token)) score += 2;
    if (sessionTitle.includes(token)) score += 1.5;
    if (summary.includes(token)) score += 1;
    if (space.includes(token)) score += 1;
  }
  return score;
}

function recencyBoost(row, now) {
  const at = Number(row.at ?? 0);
  if (!Number.isFinite(at) || at <= 0) return 0;
  const days = (now - at) / (1000 * 60 * 60 * 24);
  if (days <= 1) return 0.3;
  if (days <= 7) return 0.15;
  if (days <= 30) return 0.05;
  return 0;
}

/**
 * @param rows 索引行（已 fold）
 * @param query 关键词；空串表示只做过滤与排序
 * @param options { limit, workspace, tag, trigger, agent, since, includeHidden }
 */
export function searchRows(rows, query, options = {}) {
  const limit = Number.isFinite(Number(options.limit)) ? Math.max(1, Math.round(Number(options.limit))) : 20;
  const workspace = typeof options.workspace === 'string' ? options.workspace : '';
  const tag = typeof options.tag === 'string' ? options.tag.toLowerCase() : '';
  const trigger = typeof options.trigger === 'string' ? options.trigger : '';
  const agent = typeof options.agent === 'string' ? options.agent : '';
  const since = typeof options.since === 'string' ? options.since : '';
  const includeHidden = options.includeHidden === true;
  const tokens = tokenize(query);
  const now = Date.now();

  const filtered = [];
  for (const row of rows) {
    if (row.deleted === true || (!includeHidden && row.hidden === true)) continue;
    if (tag !== '' && !(row.tags ?? []).some((item) => String(item).toLowerCase() === tag)) continue;
    if (trigger !== '' && String(row.trigger ?? '') !== trigger) continue;
    if (agent !== '' && String(row.agent ?? 'main') !== agent) continue;
    if (since !== '' && String(row.date ?? '') < since) continue;
    if (workspace !== '' && !String(row.workspace ?? '').toLowerCase().startsWith(workspace.toLowerCase())) continue;
    filtered.push(row);
  }

  if (tokens.size === 0) {
    return filtered.sort((a, b) => Number(b.at ?? 0) - Number(a.at ?? 0)).slice(0, limit);
  }

  const scored = filtered
    .map((row) => ({ row, score: matchScore(row, tokens) }))
    .filter((item) => item.score > 0)
    .map(({ row, score }) => ({ row, score: score + (workspace ? 0.8 : 0) + recencyBoost(row, now) - (row.agent === 'subagent' ? 0.05 : 0) }))
    .sort((a, b) => b.score - a.score || Number(b.row.at ?? 0) - Number(a.row.at ?? 0));

  return scored.slice(0, limit).map((item) => ({ ...item.row, score: Number(item.score.toFixed(2)) }));
}

/** 给 UI 用的分面统计。 */
export function facets(rows) {
  const workspaces = new Map();
  const tags = new Map();
  const triggers = new Map();
  let visible = 0;
  let subagent = 0;
  let hidden = 0;
  for (const row of rows) {
    if (row.deleted === true) continue;
    if (row.hidden === true) {
      hidden += 1;
      continue;
    }
    visible += 1;
    if (row.agent === 'subagent') subagent += 1;
    const space = String(row.workspace ?? '');
    if (space !== '') workspaces.set(space, (workspaces.get(space) ?? 0) + 1);
    for (const tag of row.tags ?? []) {
      const key = String(tag);
      tags.set(key, (tags.get(key) ?? 0) + 1);
    }
    const trigger = String(row.trigger ?? '');
    if (trigger !== '') triggers.set(trigger, (triggers.get(trigger) ?? 0) + 1);
  }
  const top = (map, size) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, size).map(([name, count]) => ({ name, count }));
  return {
    total: visible,
    subagent,
    hidden,
    workspaces: top(workspaces, 20),
    tags: top(tags, 30),
    triggers: top(triggers, 10),
  };
}
