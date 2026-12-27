/**
 * dsh-diary -- 宿主半端
 * ============================================================================
 * 做什么
 *   在上下文用到 33% / 67% 时，让模型自己写一条「工作日记」，落到本地 Markdown，
 *   并维护一个可检索的索引；面板/右侧栏/会话视图/设置页都从同一批 HTTP 路由取数。
 *
 * 为什么这样提醒（缓存安全）
 *   提醒以 `user/message` 的形式**追加到会话尾部**，source.kind = 'dsh-diary'、
 *   form = 'notice'。宿主据此把它渲染成一行可折叠的「上下文注入」而不是用户发言。
 *   追加发生在尾部：已发送请求的前缀完全不变，prompt 缓存照常命中。
 *   系统提示只用 `systemPrompt.section()` 写一次常量文本，会话内不再变。
 *
 * 与压缩的关系
 *   本插件**不注册 ctx.compaction**（那是单实现服务，抢它会和 compaction-basic /
 *   billion-context 冲突）。它只观察 `compaction/summary` / `compaction/prune`
 *   事件，并在用户显式调用 `/diary-compact` 时先用 followup 让模型写日记、
 *   等这一轮结束，再调 ctx.compaction.compactNow()。
 * ============================================================================
 */
import { DiaryStore } from './lib/entries.js';
import { readSettings } from './lib/config.js';
import { createState, markMissed, markReminded, markWritten, observe, readPressure, afterCompaction } from './lib/pressure.js';
import { checkpointText, recallText, STATIC_SECTION } from './lib/prompt.js';
import { makeTools } from './lib/tools.js';
import { contextMessage } from './lib/util.js';

export const name = 'dsh-diary';
export const inject = [];

const API = '/api/dsh-diary';
const LEGACY = '/dsh-diary/api';
const COMPACTION_PCT = 80;
const NOTICE_KIND = 'dsh-diary';

function svc(ctx, key) {
  if (ctx === undefined || ctx === null) return undefined;
  try {
    const direct = ctx[key];
    if (direct !== undefined && direct !== null) return direct;
  } catch {
    // 未 inject：继续走 get
  }
  try {
    return ctx.get?.(key) ?? undefined;
  } catch {
    return undefined;
  }
}

function wait(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/**
 * 会话是否还有未结束的轮。
 *
 * compactNow 要求 agent 处于 idle：compaction-basic 的 compactSurfaceRegion
 * 在 entryState.openTurn !== null 时直接抛 ManualCompactionError('busy')。
 * 而 /diary-compact 的 diary_write 是在 turn 内部执行的，所以写完日记那一刻
 * 必然仍有 openTurn。这里从末尾反向扫描判定：遇到 turn/start 说明轮未结束，
 * 遇到 turn/end 或扫到头说明空闲。通常只扫 1-3 个事件。
 */
function hasOpenTurn(session) {
  try {
    if (session === undefined || session === null) return false;
    const last = Number(session.seq ?? 0);
    for (let seq = last - 1; seq >= 0; seq -= 1) {
      let event;
      try {
        event = session.eventAt?.(seq);
      } catch {
        return false;
      }
      if (event === undefined || event === null) continue;
      if (event.type === 'turn/start') return true;
      if (event.type === 'turn/end') return false;
    }
    return false;
  } catch {
    return false;
  }
}

async function waitFor(predicate, timeoutMs, stepMs = 200) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await wait(stepMs);
  }
  return false;
}

/**
 * 等 agent 进入可执行 maintenance 的空闲态。
 *
 * DSH 0.4 的 compaction.compactNow(agent, signal) 自己调用
 * agent.runMaintenance()，并要求 agent 的 phase 已经回到 idle。
 * session 里的 turn/end 先落盘，驱动随后才把 phase 设为 idle，所以仅看
 * 日志里的 turn 边界会在两者之间抢跑。优先用 agent.whenIdle()；旧宿主
 * 没有该方法时再退回扫描 turn 边界。
 */
async function waitIdle(agent, timeoutMs) {
  if (typeof agent?.whenIdle === 'function') {
    const idle = Promise.resolve()
      .then(() => agent.whenIdle())
      .then(() => true, () => false);
    return Promise.race([idle, wait(timeoutMs).then(() => false)]);
  }
  return waitFor(() => !hasOpenTurn(agent?.session), timeoutMs, 300);
}

export function apply(ctx) {
  const log = (line) => {
    try {
      ctx.logger?.info?.(`[dsh-diary] ${line}`);
    } catch {
      // 忽略
    }
  };

  // ---------------------------------------------------------------- 配置与存储
  const diary = new DiaryStore();

  const states = new Map();
  const sessionMeta = new Map();
  const recallDone = new Set();
  const pendingDone = new Map();

  const settingsOf = () => readSettings().settings;

  function stateFor(session) {
    const id = String(session?.id ?? '');
    let state = states.get(id);
    if (state === undefined) {
      state = createState(settingsOf());
      states.set(id, state);
    }
    return state;
  }

  /**
   * 读一个会话当前所在的轮次。
   *
   * `agents.turnBoundaryOf()` 返回的是 TurnBoundaryProjection，它的字段是
   * `lastTurn` / `openTurnStartSeq` / `lastStepStartSeq` —— **没有 `turn`**。
   * 早先代码一直写 `?.turn`，恒得 undefined，落回 0，于是 30 条日记的 turn 全是 0。
   */
  function turnOf(session) {
    try {
      const boundary = svc(ctx, 'agents')?.turnBoundaryOf?.(session);
      const value = boundary?.lastTurn;
      return Number.isFinite(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }

  function workspaceOf(session) {
    try {
      return svc(ctx, 'workingDirectory')?.get?.(session) ?? session?.header?.cwd ?? '';
    } catch {
      return session?.header?.cwd ?? '';
    }
  }

  function metaFor(agent, trigger) {
    const session = agent?.session;
    const cached = sessionMeta.get(String(session?.id ?? ''));
    const cwd = workspaceOf(session);
    const header = session?.header ?? {};
    const options = agent?.options ?? {};
    const pressure = cached?.pressure ?? { pct: 0, tokens: 0, window: 0 };
    // turn 不能只信 sessionMeta：工具可能在 pre-step 之前被调用（或第一次调用），
    // 那时缓存还没建立，一律退回 0 —— 实测 30 条日记 turn 全是 0 就是这个原因。
    // 注意 TurnBoundaryProjection 的字段叫 `lastTurn`，不是 `turn`；
    // 早先读 `?.turn` 恒得 undefined，才一直落回 0。
    let turn = cached?.turn ?? 0;
    try {
      const resolved = turnOf(session);
      if (Number.isFinite(resolved)) turn = resolved;
    } catch {
      // 保留缓存值
    }
    return {
      session: String(session?.id ?? ''),
      sessionTitle: cached?.title ?? '',
      workspace: cwd,
      agent: header.origin === 'subagent' ? 'subagent' : 'main',
      parentSession: String(header.parentSession ?? ''),
      trigger,
      contextPct: pressure.pct,
      contextTokens: pressure.tokens,
      contextWindow: pressure.window,
      model: `${options.provider ?? ''}/${options.model ?? ''}`,
      turn,
    };
  }

  function markWrittenFor(agent, saved, meta) {
    const session = agent?.session;
    const id = String(session?.id ?? '');
    const state = states.get(id);
    if (state === undefined) return;
    const cached = sessionMeta.get(id) ?? {};
    // band 取写日记那一刻仍在 pending 的档位；meta.trigger 可能已被 currentBand 覆盖。
    const band = state.pending ?? (meta?.trigger === 'low' || meta?.trigger === 'high' ? meta.trigger : null);
    markWritten(state, {
      band: band ?? 'manual',
      pct: cached.pressure?.pct ?? 0,
      tokens: cached.pressure?.tokens ?? 0,
      now: Date.now(),
    });
    pendingDone.set(id, { at: Date.now(), path: saved?.relative ?? '' });
  }

  // ------------------------------------------------------------- 路由（桌面/源码）
  const routes = new Map();

  const respond = (body, status = 200) => new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

  async function readBody(request) {
    try {
      return await request.json();
    } catch {
      return {};
    }
  }

  function registerRoute(path, method, handler) {
    routes.set(`${method} ${path}`, handler);
  }

  registerRoute('/health', 'GET', async () => respond(diary.health()));
  registerRoute('/stats', 'GET', async () => respond({ ok: true, stats: diary.stats() }));

  registerRoute('/list', 'GET', async (request) => {
    const url = new URL(request.url, 'http://localhost');
    const query = Object.fromEntries(url.searchParams.entries());
    const result = diary.list({
      q: query.q ?? '',
      workspace: query.workspace ?? '',
      tag: query.tag ?? '',
      trigger: query.trigger ?? '',
      agent: query.agent ?? '',
      since: query.since ?? '',
      includeHidden: query.includeHidden === '1',
      limit: query.limit === undefined ? undefined : Number(query.limit),
    });
    return respond({ ok: true, ...result });
  });

  registerRoute('/entry', 'GET', async (request) => {
    const url = new URL(request.url, 'http://localhost');
    const id = url.searchParams.get('id') ?? '';
    const entry = diary.entry(id);
    if (entry === null) return respond({ ok: false, error: '没有这条日记' }, 404);
    return respond({ ok: true, ...entry });
  });

  registerRoute('/session', 'GET', async (request) => {
    const url = new URL(request.url, 'http://localhost');
    const sessionId = url.searchParams.get('sessionId') ?? '';
    const agents = svc(ctx, 'agents');
    const agent = agents?.get?.(sessionId);
    const pressure = agent === undefined ? { pct: 0, tokens: 0, window: 0, source: 'none' } : readPressure(ctx, agent.session);
    const state = agent === undefined ? null : states.get(sessionId) ?? null;
    const items = diary.list({ limit: 200 }).items.filter((row) => row.session === sessionId);
    return respond({
      ok: true,
      pressure: { pct: Number(pressure.pct.toFixed(2)), tokens: pressure.tokens, window: pressure.window, source: pressure.source },
      checkpoint: state === null ? null : {
        pending: state.pending,
        reminds: state.reminds,
        locked: state.remindersLocked,
        lowArmed: state.lowArmed,
        highArmed: state.highArmed,
        firedLow: state.firedLow,
        firedHigh: state.firedHigh,
        missed: state.missed,
      },
      items,
    });
  });

  registerRoute('/settings', 'GET', async () => {
    const { root, file, settings } = diary.config();
    return respond({ ok: true, root, file, settings, defaults: settings });
  });

  registerRoute('/settings', 'POST', async (request) => {
    const body = await readBody(request);
    const result = diary.updateSettings(body ?? {});
    return respond(result);
  });

  registerRoute('/reindex', 'POST', async () => respond(diary.reindex()));

  registerRoute('/delete', 'POST', async (request) => {
    const body = await readBody(request);
    const result = diary.remove(String(body?.id ?? ''), body?.hard === true);
    return respond(result, result.ok === true ? 200 : 400);
  });

  registerRoute('/undo', 'POST', async (request) => {
    const body = await readBody(request);
    const result = diary.undoRemove(String(body?.id ?? ''));
    return respond(result, result.ok === true ? 200 : 400);
  });

  registerRoute('/hide', 'POST', async (request) => {
    const body = await readBody(request);
    const result = diary.setHidden(String(body?.id ?? ''), body?.hidden === true);
    return respond(result, result.ok === true ? 200 : 400);
  });

  registerRoute('/write-now', 'POST', async (request) => {
    const body = await readBody(request);
    const agents = svc(ctx, 'agents');
    const sessionId = String(body?.sessionId ?? '');
    const agent = agents?.get?.(sessionId);
    if (agent === undefined) return respond({ ok: false, error: '会话不在运行中' }, 400);
    const message = fireCheckpoint(agent, 'manual', true);
    if (message === false) return respond({ ok: false, error: '无法触发（会话不可用或子代理日记已关闭）' }, 400);
    try {
      agent.followup(message);
    } catch (error) {
      return respond({ ok: false, error: `无法唤醒会话：${String(error?.message ?? error)}` }, 500);
    }
    return respond({ ok: true, band: 'manual' });
  });

  registerRoute('/open-folder', 'POST', async () => {
    const { root } = diary.config();
    return respond({ ok: true, root });
  });

  // 仅用于验证触发几何；不影响真实状态机以外的东西
  registerRoute('/_simulate', 'POST', async (request) => {
    const body = await readBody(request);
    const agents = svc(ctx, 'agents');
    const sessionId = String(body?.sessionId ?? '');
    const agent = agents?.get?.(sessionId);
    if (agent === undefined) return respond({ ok: false, error: '会话不在运行中' }, 400);
    const settings = settingsOf();
    const state = stateFor(agent.session);
    const pct = Number(body?.pct ?? 0);
    const tokens = Number(body?.tokens ?? Math.round((pct / 100) * 200000));
    const band = observe(state, { pct, tokens, window: 200000, turn: Number(body?.turn ?? 0) }, settings, undefined);
    if (band === null) return respond({ ok: true, band: null, state });
    const text = checkpointText(band, { pct, tokens, window: 200000, compactionPct: COMPACTION_PCT });
    const message = contextMessage(NOTICE_KIND, 'notice', `dsh-diary ${band} checkpoint`, text);
    return respond({ ok: true, band, text, message, state });
  });

  // `/` 菜单的唯一入口：客户端 source 选完行之后调这里。
  // 用 HTTP 而不是 ctx.commands，是为了让菜单的图标与本地化说明归客户端所有，
  // 同时保留「一个操作、两类调用方」——这里和面板按钮走同一个函数。
  registerRoute('/command', 'POST', async (request) => {
    const body = await readBody(request);
    const agents = svc(ctx, 'agents');
    const sessionId = String(body?.sessionId ?? '');
    const command = String(body?.command ?? '');
    const agent = agents?.get?.(sessionId);
    if (agent === undefined) return respond({ ok: false, error: '会话不在运行中（先切到那个会话再试）' }, 400);

    if (command === 'diary-list') {
      const items = diary.list({ limit: 10 }).items;
      return respond({ ok: true, command, text: renderList(items) });
    }

    if (command === 'diary' || command === 'diary-compact') {
      const isCompact = command === 'diary-compact';
      const settings = settingsOf();
      const fired = fireCheckpoint(agent, isCompact ? 'high' : 'manual', true);
      if (fired === false) return respond({ ok: false, error: '无法触发日记（会话不可用，或子代理日记已关闭）' }, 400);
      // 快速的 followup 可能在返回前就已完成写入，先划定本次请求的起点。
      const baseline = Date.now();
      if (isCompact) pendingDone.delete(sessionId);
      try {
        agent.followup(fired);
      } catch (error) {
        return respond({ ok: false, error: `无法唤醒会话：${String(error?.message ?? error)}` }, 500);
      }
      if (!isCompact) return respond({ ok: true, command, text: '已请求写一条日记，等模型下一步处理。' });

      // diary-compact：等这一轮把日记写成，再压缩。
      const wrote = await waitFor(() => {
        const end = pendingDone.get(sessionId);
        return end !== undefined && end.at >= baseline;
      }, settings.compactWaitMs);
      pendingDone.delete(sessionId);

      // diary_write 在 turn 内执行，此刻 agent 仍在运行。
      // 0.4 的 compactNow 要求 agent 已回到 idle；等 whenIdle() 而不是只等
      // session 出现 turn/end，避免 phase 尚未切回 idle 时被当成 busy。
      const idle = await waitIdle(agent, Number(settings.compactIdleWaitMs ?? 15000));

      const compaction = svc(ctx, 'compaction');
      if (compaction?.compactNow === undefined) {
        return respond({
          ok: false,
          command,
          error: wrote ? '日记已写入，但本部署没有 compaction 服务，未压缩。' : '日记未写成，且本部署没有 compaction 服务。',
        }, 400);
      }
      if (!idle) {
        return respond({
          ok: false,
          command,
          error: wrote
            ? '日记已写入，但这一轮迟迟没有结束，压缩已跳过；等空闲后可用内置压缩。'
            : '日记未写成，且这一轮没有结束，压缩已跳过。',
        }, 409);
      }
      if (!wrote && settings.compactEvenIfDiaryFails !== true) {
        return respond({ ok: false, command, error: '日记未写成，按设置跳过压缩。' }, 400);
      }
      try {
        // 有 runMaintenance 时必须传原始 Agent，保留其状态和方法绑定。
        // 旧宿主缺少该方法时沿用原来的兼容对象。
        const signal = new AbortController().signal;
        const target = typeof agent.runMaintenance === 'function'
          ? agent
          : { session: agent.session, options: {}, runMaintenance: (job) => job(signal) };
        const result = await compaction.compactNow(target, signal);
        const status = wrote ? '日记已写入' : '日记未写成，已按设置继续压缩';
        if (result === null) {
          return respond({ ok: true, command, text: `${status}；没有可压缩的历史。` });
        }
        return respond({
          ok: true,
          command,
          text: `${status}；已压缩 ${result.shadowedSeqs.length} 项（约 ${result.shadowedTokenCount} tokens）。`,
        });
      } catch (error) {
        const reason = String(error?.code ?? error?.message ?? error);
        return respond({
          ok: false,
          command,
          error: wrote ? `日记已写入，但压缩失败：${reason}` : `日记未写成，压缩也失败：${reason}`,
        }, 500);
      }
    }

    return respond({ ok: false, error: `未知命令：${command}` }, 400);
  });

  /** `/diary-list` 的正文；工具与面板共用同一份列表数据。 */
  function renderList(items) {
    if (items.length === 0) return '还没有日记。';
    return [`最近 ${items.length} 条：`, ...items.map((row) => `- ${row.date} ${row.time} · ${row.title} — ${row.path}`)].join('\n');
  }

  async function handle(method, path, request) {
    const route = routes.get(`${method} ${path}`);
    if (route === undefined) return respond({ ok: false, error: `没有这个接口：${method} ${path}` }, 404);
    try {
      return await route(request);
    } catch (error) {
      log(`${method} ${path} 失败：${String(error?.message ?? error)}`);
      return respond({ ok: false, error: String(error?.message ?? error).slice(0, 400) }, 500);
    }
  }

  ctx.inject(['connection'], (c) => {
    const fetchHost = c.connection?.fetch;
    if (fetchHost?.register === undefined) {
      log('connection 没有 fetch 路由能力，跳过桌面通道');
      return;
    }
    const disposers = [];
    const paths = new Set([...routes.keys()].map((key) => key.split(' ')[1]));
    for (const path of paths) {
      try {
        disposers.push(fetchHost.register({
          path: `${API}${path}`,
          methods: ['GET', 'POST'],
          requestBody: 'buffered',
          fetch: async (request) => {
            const url = new URL(request.url, 'http://localhost');
            const sub = url.pathname.startsWith(API) ? url.pathname.slice(API.length) || '/' : url.pathname;
            return handle((request.method || 'GET').toUpperCase(), sub, request);
          },
        }));
      } catch (error) {
        log(`注册路由 ${path} 失败：${String(error?.message ?? error)}`);
      }
    }
    ctx.effect(() => () => {
      for (const dispose of disposers) {
        try {
          dispose?.();
        } catch {
          // 忽略
        }
      }
    }, 'dsh-diary: connection routes');
    log(`connection.fetch 已挂载 ${API}/*（${disposers.length} 条）`);
  });

  ctx.inject(['webServer', 'connection'], (c) => {
    if (!c.webServer?.register || typeof c.connection?.admit !== 'function') return;
    const dispose = c.webServer.register({
      kind: 'prefix',
      path: LEGACY,
      handler: async (req, res) => {
        // The raw Web carrier does not perform Connection's admission or owner check.
        const admission = c.connection.admit(req);
        if (admission.peer?.principal.kind !== 'owner') {
          res.writeHead(admission.rejection ?? 403, { 'cache-control': 'no-store' });
          res.end();
          return;
        }
        const url = new URL(req.url || '/', 'http://localhost');
        const sub = url.pathname.startsWith(LEGACY) ? url.pathname.slice(LEGACY.length) || '/' : url.pathname;
        const response = await handle((req.method || 'GET').toUpperCase(), sub, {
          method: req.method,
          url: req.url,
          json: async () => new Promise((resolve) => {
            let size = 0;
            const chunks = [];
            req.on('data', (chunk) => {
              size += chunk.length;
              if (size > 256 * 1024) {
                resolve({});
                req.destroy();
                return;
              }
              chunks.push(chunk);
            });
            req.on('end', () => {
              try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
              } catch {
                resolve({});
              }
            });
            req.on('error', () => resolve({}));
          }),
        });
        const text = await response.text();
        res.statusCode = response.status;
        res.setHeader('content-type', 'application/json; charset=utf-8');
        res.end(text);
      },
    });
    ctx.effect(() => () => {
      try {
        dispose?.();
      } catch {
        // 忽略
      }
    }, 'dsh-diary: webServer route');
  });

  // --------------------------------------------------------------- 检查点触发
  function fireCheckpoint(agent, band, force) {
    const session = agent?.session;
    if (session === undefined) return false;
    const settings = settingsOf();
    const header = session.header ?? {};
    const isSubagent = header.origin === 'subagent';
    if (isSubagent && settings.captureSubagent !== true) return false;
    const state = stateFor(session);
    const pressure = readPressure(ctx, session);
    const cached = sessionMeta.get(String(session.id)) ?? {};
    const turn = turnOf(session) ?? cached.turn ?? 0;
    sessionMeta.set(String(session.id), {
      ...cached,
      pressure: { pct: pressure.pct, tokens: pressure.tokens, window: pressure.window },
      turn,
      workspace: cached.workspace,
    });
    const chosen = observe(state, {
      pct: pressure.pct,
      tokens: pressure.tokens,
      window: pressure.window,
      turn,
      now: Date.now(),
    }, settings, force === true ? band : undefined);
    if (chosen === null) return false;
    const text = checkpointText(chosen, {
      pct: pressure.pct,
      tokens: pressure.tokens,
      window: pressure.window,
      compactionPct: COMPACTION_PCT,
    });
    const message = contextMessage(
      NOTICE_KIND,
      'notice',
      `dsh-diary ${chosen} checkpoint · ${pressure.pct.toFixed(1)}%`,
      text,
    );
    // 记一次提醒，避免 pre-step 看到 pending 后立刻又发同一条。
    // 不调用时 reminds 仍为 0，pre-step 的「还没写成，再提醒一次」分支
    // 会在几毫秒内追加一条内容相同的检查点（实测 seq 相差 4ms）。
    state.noticeId = message.id;
    markReminded(state, settings);
    return message;
  }


  // ------------------------------------------------------------ pre-step 监听
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next();
    if (decision?.kind === 'reject') return decision;
    const agent = payload.agent;
    const session = agent?.session;
    if (session === undefined) return decision;
    const settings = settingsOf();
    const sessionId = String(session.id);
    const isSubagent = session.header?.origin === 'subagent';

    // 会话元数据（工作目录/标题）
    const cached = sessionMeta.get(sessionId) ?? {};
    const workspace = workspaceOf(session);
    const pressure = readPressure(ctx, session);
    const turn = turnOf(session) ?? cached.turn ?? 0;
    sessionMeta.set(sessionId, { ...cached, workspace, pressure: { pct: pressure.pct, tokens: pressure.tokens, window: pressure.window }, turn });

    const additions = [];

    // 开场召回（默认关闭）
    if (settings.recallOnSessionStart === true && !recallDone.has(sessionId) && !isSubagent) {
      recallDone.add(sessionId);
      const entries = diary.recentForWorkspace(workspace, settings.recallLimit);
      if (entries.length > 0) {
        additions.push(contextMessage(
          NOTICE_KIND,
          'notice',
          `dsh-diary history · ${entries.length} entries`,
          recallText(entries, workspace),
        ));
      }
    }

    // 禁用子代理时不进入状态机，否则未发出的 pending 会在下一步变成提醒。
    if (isSubagent && settings.captureSubagent !== true) {
      states.delete(sessionId);
      return decision;
    }
    const state = stateFor(session);
    const now = Date.now();
    // 手动 followup 已经在这一轮的输入中。这一步是首次交付，不是一次漏写。
    const delivering = state.noticeId != null && decision.messages.some((message) => message.id === state.noticeId);
    if (delivering) state.noticeId = null; // 再次携带同一条历史消息时，不能一直绕过待写超时和提醒预算。
    if (state.pending !== null && !delivering) {
      if (now - state.pendingSince >= settings.pendingTimeoutMs) markMissed(state, 'timeout', now);
      else if (state.remindersLocked) markMissed(state, 'reminders-exhausted', now);
    }
    if (state.pending === null) {
      const band = observe(state, {
        pct: pressure.pct,
        tokens: pressure.tokens,
        window: pressure.window,
        turn,
        now: Date.now(),
      }, settings, undefined);
      if (band !== null) {
        const text = checkpointText(band, {
          pct: pressure.pct,
          tokens: pressure.tokens,
          window: pressure.window,
          compactionPct: COMPACTION_PCT,
        });
        additions.push(contextMessage(NOTICE_KIND, 'notice', `dsh-diary ${band} checkpoint · ${pressure.pct.toFixed(1)}%`, text));
        markReminded(state, settings);
      }
    } else if (!delivering) {
      // 还没写成：再提醒一次（受 remindMaxSteps 限制）
      const band = state.pending;
      const text = checkpointText(band, {
        pct: pressure.pct,
        tokens: pressure.tokens,
        window: pressure.window,
        compactionPct: COMPACTION_PCT,
      });
      additions.push(contextMessage(NOTICE_KIND, 'notice', `dsh-diary ${band} checkpoint (reminder)`, text));
      markReminded(state, settings);
    }

    if (additions.length === 0) return decision;
    return { ...decision, messages: [...decision.messages, ...additions] };
  });

  // ------------------------------------------------------- 压缩与生命周期事件
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'compaction/summary' && event?.type !== 'compaction/prune') return;
    const state = states.get(String(session?.id ?? ''));
    if (state === undefined) return;
    afterCompaction(state, event?.time ?? Date.now());
  });

  ctx.on('agent/disposed', ({ agent }) => {
    const id = String(agent?.session?.id ?? '');
    states.delete(id);
    sessionMeta.delete(id);
    recallDone.delete(id);
    pendingDone.delete(id);
  });

  // ------------------------------------------------------------------ 系统提示
  ctx.inject(['systemPrompt'], (c) => {
    try {
      c.effect(() => c.systemPrompt.section({
        name: 'dsh-diary',
        order: 90,
        text: STATIC_SECTION,
      }), 'dsh-diary: system prompt');
    } catch (error) {
      log(`系统提示段注册失败：${String(error?.message ?? error)}`);
    }
  });

  // -------------------------------------------------------------------- 工具
  ctx.inject(['tools'], (c) => {
    const disposes = makeTools(c, diary, {
      failureSearchEnabled: process.env.DSH_DIARY_FAILURE_SEARCH !== '0',
      workspace: (agent) => {
        // wd.get() may supply the deployment launch directory for a Session without
        // an original project. Require an explicit project, then use its CURRENT scope.
        if (!agent?.session?.header?.cwd) return null;
        // A failed scope lookup must not silently fall back to a different workspace.
        const wd = svc(ctx, 'workingDirectory');
        return wd?.get(agent.session) ?? null;
      },
      meta: (agent, trigger) => {
        const sessionId = String(agent?.session?.id ?? '');
        const cached = sessionMeta.get(sessionId) ?? {};
        const pressure = cached.pressure ?? readPressure(ctx, agent?.session);
        const base = metaFor(agent, trigger);
        return {
          ...base,
          contextPct: Number(pressure.pct ?? base.contextPct ?? 0),
          contextTokens: Number(pressure.tokens ?? base.contextTokens ?? 0),
          contextWindow: Number(pressure.window ?? base.contextWindow ?? 0),
        };
      },
      // 工具被调用时，若正好有未完成的检查点，就用它的档位；
      // 否则说明是模型主动/用户手动要求写的，记 manual。
      currentBand: (agent) => {
        const state = states.get(String(agent?.session?.id ?? ''));
        return state?.pending ?? 'manual';
      },
      afterWrite: (agent, saved, meta) => {
        markWrittenFor(agent, saved, meta);
      },
    });
    c.effect(() => () => {
      for (const dispose of disposes) {
        try {
          dispose?.();
        } catch {
          // 忽略
        }
      }
    }, 'dsh-diary: tools');
  });

  // 宿主命令已退役：`/` 菜单改由客户端 slash source 提供（图标与中文说明归客户端），
  // 真正干活走 POST /command，避免与 ui-commands 的同名冲突。

  // 启动时做一次索引体检（不阻塞）
  try {
    const health = diary.health();
    if (!health.writable) log(`警告：日记目录不可写 ${health.root}`);
    else log(`就绪：${health.root}（${health.entries} 条）`);
  } catch (error) {
    log(`初始化体检失败：${String(error?.message ?? error)}`);
  }

  // 供其它代码/诊断读取
  ctx.provide?.('dshDiary', {
    store: diary,
    health: () => diary.health(),
    stateFor: (session) => states.get(String(session?.id ?? '')) ?? null,
  });
}
