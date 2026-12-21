/**
 * dsh-diary - 模型工具
 * ============================================================================
 * diary_write / diary_search / diary_read
 *
 * 注意：这里直接调 ctx.tools.register()，不经过 defineTool()，所以 parameters 与
 * output.schema 必须是**真正的 JSON Schema**（对象级 required 数组），不是
 * defineTool 那种「属性表 + 属性内 required: true」的规格写法 —— 后者会被宿主的
 * assertSupportedJsonSchema 拒绝（只允许 type/oneOf/properties/required/
 * additionalProperties/items/enum/const + 注解关键字）。
 * ============================================================================
 */

import {makeFailureTool} from './failure-tool.js';

function objectSchema(properties, required) {
  return {
    type: 'object',
    properties,
    ...required !== undefined && required.length > 0 ? { required } : {},
    additionalProperties: false,
  };
}

const TEXT = { type: 'string' };
const MAYBE_TEXT = { type: 'string' };
const STRING_LIST = { type: 'array', items: { type: 'string' } };

const PARAMS_WRITE = objectSchema({
  title: { ...TEXT, description: 'One-line title: what this work was (written to the file name and the index).' },
  did: { ...TEXT, description: 'What you did: 1-4 concrete bullets — actions and artifacts.' },
  learned: { ...MAYBE_TEXT, description: 'What you learned: reusable conclusions, commands, parameters, reasoning.' },
  pitfalls: { ...MAYBE_TEXT, description: 'What broke: error strings, failed approaches, wrong assumptions.' },
  advice: { ...MAYBE_TEXT, description: 'What you would do differently next time, and what is still missing.' },
  tags: { ...STRING_LIST, description: '2-5 short tags (technology, project) for later search.' },
  files: { ...STRING_LIST, description: 'Relevant file paths, optionally with line numbers, one per entry.' },
}, ['title', 'did']);

const PARAMS_SEARCH = objectSchema({
  query: { ...TEXT, description: 'Keywords; Chinese and English both work (Chinese matches by bigram). Empty means filter/sort only.' },
  workspace: { ...MAYBE_TEXT, description: 'Only this workspace (path prefix match).' },
  since: { ...MAYBE_TEXT, description: 'Earliest date, YYYY-MM-DD.' },
  tag: { ...MAYBE_TEXT, description: 'Only entries carrying this tag.' },
  limit: { type: 'integer', description: 'How many entries to return; default 5, max 20.' },
});

const PARAMS_READ = objectSchema({
  id: { ...MAYBE_TEXT, description: 'Diary id returned by diary_search.' },
  path: { ...MAYBE_TEXT, description: 'Or a relative path such as 2026-11-08/101500-foo.md.' },
});

const OUTPUT_WRITE = objectSchema({
  id: TEXT,
  path: TEXT,
  bytes: { type: 'integer' },
  trigger: TEXT,
  warning: TEXT,
}, ['id', 'path', 'bytes', 'trigger']);

const OUTPUT_SEARCH = objectSchema({
  total: { type: 'integer' },
  items: {
    type: 'array',
    items: objectSchema({
      id: TEXT,
      path: TEXT,
      date: TEXT,
      time: TEXT,
      title: TEXT,
      trigger: TEXT,
      workspace: TEXT,
      agent: TEXT,
      summary: TEXT,
    }, ['id', 'path', 'date', 'time', 'title', 'trigger', 'workspace', 'agent', 'summary']),
  },
}, ['total', 'items']);

const OUTPUT_READ = objectSchema({
  path: TEXT,
  title: TEXT,
  text: TEXT,
  truncated: { type: 'boolean' },
}, ['path', 'title', 'text', 'truncated']);

export function makeTools(ctx, diary, hooks) {
  const definitions = [];

  definitions.push({
    name: 'diary_write',
    description: [
      'Write one durable work-diary entry to the local Markdown diary and index it.',
      'Use it when a dsh-diary checkpoint notice appears (context at 33%/67%), or when the user asks for a diary entry.',
      'Four parts: did / learned / pitfalls / advice. Be factual and compact — paths, commands, error strings, decisions;',
      'never paste long source code or the conversation itself. After writing, continue the task in the same step.',
    ].join(' '),
    parameters: PARAMS_WRITE,
    output: {
      schema: OUTPUT_WRITE,
      render: (_args, value) => [{
        type: 'text',
        text: `diary entry written: ${value.path} (${value.bytes} bytes, trigger ${value.trigger})${value.warning ? `\n${value.warning}` : ''}`,
      }],
    },
    async execute(args, exec) {
      // trigger 不再写死 manual：由 Host 依据检查点状态推导，
      // 这样 33%/67% 自动触发写下的日记会正确标注 low/high。
      const meta = hooks.meta(exec?.agent, hooks.currentBand?.(exec?.agent) ?? 'manual');
      const saved = diary.write(args ?? {}, meta);
      hooks.afterWrite(exec?.agent, saved, meta);
      return {
        id: saved.row.id,
        path: saved.relative,
        bytes: saved.bytes,
        trigger: saved.row.trigger,
        ...(saved.warning ? { warning: saved.warning } : {}),
      };
    },
  });

  definitions.push({
    name: 'diary_search',
    description: [
      'Search the local work diary across ALL workspaces (keyword match over title, tags, files, summary, workspace).',
      'Use it before re-attempting something that may already have been solved in an earlier session,',
      'and when the user asks what was done before. Returns id, path, title, date and a short summary per hit.',
    ].join(' '),
    parameters: PARAMS_SEARCH,
    output: {
      schema: OUTPUT_SEARCH,
      render: (_args, value) => [{
        type: 'text',
        text: value.items.length === 0
          ? 'no diary entries matched'
          : value.items
            .map((item) => `- ${item.date} ${item.time} · ${item.title} (${item.trigger}${item.agent === 'subagent' ? ', subagent' : ''}) — ${item.path} [${item.id}]\n  ${item.summary}`)
            .join('\n'),
      }],
    },
    async execute(args) {
      const raw = args ?? {};
      const limit = Number.isFinite(Number(raw.limit)) ? Math.min(20, Math.max(1, Math.round(Number(raw.limit)))) : 5;
      const items = diary.search(typeof raw.query === 'string' ? raw.query : '', {
        limit,
        workspace: typeof raw.workspace === 'string' ? raw.workspace : '',
        since: typeof raw.since === 'string' ? raw.since : '',
        tag: typeof raw.tag === 'string' ? raw.tag : '',
      });
      return {
        total: items.length,
        items: items.map((row) => ({
          id: String(row.id ?? ''),
          path: String(row.path ?? ''),
          date: String(row.date ?? ''),
          time: String(row.time ?? ''),
          title: String(row.title ?? ''),
          trigger: String(row.trigger ?? ''),
          workspace: String(row.workspace ?? ''),
          agent: String(row.agent ?? 'main'),
          summary: String(row.summary ?? '').slice(0, 200),
        })),
      };
    },
  });

  definitions.push({
    name: 'diary_read',
    description: 'Read one full diary entry by id (from diary_search) or by its relative path.',
    parameters: PARAMS_READ,
    output: {
      schema: OUTPUT_READ,
      render: (_args, value) => [{
        type: 'text',
        text: value.truncated ? `${value.text}\n\n[truncated at 12000 chars]` : value.text,
      }],
    },
    async execute(args) {
      const raw = args ?? {};
      const rows = diary.rows();
      let row = null;
      if (typeof raw.id === 'string' && raw.id !== '') row = rows.find((item) => item.id === raw.id) ?? null;
      if (row === null && typeof raw.path === 'string' && raw.path !== '') {
        row = rows.find((item) => item.path === raw.path) ?? null;
      }
      if (row === null) throw new Error('diary_read: entry not found — call diary_search first to get its id or path');
      const entry = diary.entry(row.id);
      if (entry === null || entry.missing === true) throw new Error(`diary_read: file missing for ${row.path}`);
      const limit = 12000;
      const truncated = entry.text.length > limit;
      return {
        path: String(row.path ?? ''),
        title: String(row.title ?? ''),
        text: truncated ? entry.text.slice(0, limit) : entry.text,
        truncated,
      };
    },
  });

  if(hooks.failureSearchEnabled !== false) definitions.push(makeFailureTool(hooks.workspace));
  const disposers = [];
  for (const definition of definitions) {
    try {
      disposers.push(ctx.tools.register(definition));
    } catch (error) {
      try {
        ctx.logger?.warn?.(`dsh-diary: failed to register tool ${definition.name}: ${String(error?.message ?? error)}`);
      } catch {
        // 忽略
      }
    }
  }
  return disposers;
}
