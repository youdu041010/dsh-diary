/**
 * dsh-diary - 上下文压力与检查点状态机
 * ============================================================================
 * 百分比来源（与聊天输入框的圆环一致，按优先级）：
 *   1. sessionProjections.snapshot(session, ['contextPressure'])
 *      -> projectedTokens / contextWindow
 *   2. tokenMeter.contextPressure(session)
 *      -> pressureTokens / contextWindow
 *   3. tokenMeter.measure(session).totalTokens（无窗口时只给绝对量）
 *
 * 触发几何（超长会话友好，不限次数）：
 *   - 边沿触发：上次 < T 且 本次 >= T 才触发
 *   - 回滞重臂：跌回 T - hysteresisPct 才重新武装该档
 *   - 冷却：距上次检查点至少 minTurns 轮、上下文至少增长 minTokens
 *   - 跳档合并：一次跨过两档时只写高档（低档记 skipped）
 * ============================================================================
 */

export function readPressure(ctx, session) {
  const result = { tokens: 0, window: 0, pct: 0, source: 'none' };
  const projections = ctx.get?.('sessionProjections');
  if (projections !== undefined && projections !== null && typeof projections.snapshot === 'function') {
    try {
      const snapshot = projections.snapshot(session, ['contextPressure']);
      const value = snapshot?.values?.contextPressure;
      const projected = typeof value?.projectedTokens === 'number' ? value.projectedTokens : undefined;
      const pressure = typeof value?.pressureTokens === 'number' ? value.pressureTokens : undefined;
      const window = typeof value?.contextWindow === 'number' ? value.contextWindow : 0;
      const tokens = projected ?? pressure ?? 0;
      if (tokens > 0) {
        result.tokens = tokens;
        result.window = window;
        result.pct = window > 0 ? (tokens / window) * 100 : 0;
        result.source = projected !== undefined ? 'projection.projected' : 'projection.pressure';
        return result;
      }
    } catch {
      // 继续退化
    }
  }
  const meter = ctx.get?.('tokenMeter');
  if (meter !== undefined && meter !== null) {
    try {
      if (typeof meter.contextPressure === 'function') {
        const value = meter.contextPressure(session);
        const tokens = typeof value?.pressureTokens === 'number' ? value.pressureTokens : 0;
        const window = typeof value?.contextWindow === 'number' ? value.contextWindow : 0;
        if (tokens > 0) {
          result.tokens = tokens;
          result.window = window;
          result.pct = window > 0 ? (tokens / window) * 100 : 0;
          result.source = 'tokenMeter.contextPressure';
          return result;
        }
      }
      if (typeof meter.measure === 'function') {
        const value = meter.measure(session);
        const tokens = typeof value?.totalTokens === 'number' ? value.totalTokens : 0;
        if (tokens > 0) {
          result.tokens = tokens;
          result.source = 'tokenMeter.measure';
          const window = typeof session?.requestContext === 'function' ? session.requestContext()?.contextWindow : 0;
          if (typeof window === 'number' && window > 0) {
            result.window = window;
            result.pct = (tokens / window) * 100;
          }
        }
      }
    } catch {
      // 保持 none
    }
  }
  return result;
}

export function createState(settings) {
  return {
    initialized: false,
    lowArmed: true,
    highArmed: true,
    lastPct: 0,
    // 冷却期间跨线，等满足条件再发；跌回线下即取消该次跨线。
    deferredLow: false,
    deferredHigh: false,
    growthFloorPct: 0,
    /** 上一次真正发出检查点时的采样值（百分比 / token / 时间）。 */
    lastFirePct: -1,
    lastFireTokens: 0,
    lastFireAt: 0,
    pending: null,
    /** pending 的发现时间，用于「模型一直不写就放弃」的计时。 */
    pendingSince: 0,
    reminds: 0,
    remindersLocked: false,
    firedLow: 0,
    firedHigh: 0,
    missed: 0,
  };
}

/**
 * 观察一次采样，返回应当触发的档位（'low' | 'high' | null）。
 * @param state 会话状态（就地更新）
 * @param sample { pct, tokens, window, turn, now }
 * @param settings 插件设置
 * @param forced 强制档位（手动/模拟时用，绕过边沿与冷却）
 */
export function observe(state, sample, settings, forced) {
  const pct = Number(sample.pct ?? 0);
  const tokens = Number(sample.tokens ?? 0);
  const turn = Number(sample.turn ?? 0);
  const now = Number(sample.now ?? Date.now());
  const low = Number(settings.lowPct ?? 33);
  const high = Number(settings.highPct ?? 67);
  const hysteresis = Number(settings.hysteresisPct ?? 6);

  const begin = (band) => {
    state.pending = band;
    state.pendingSince = now;
    state.noticeId = null;
    state.reminds = 0;
    state.remindersLocked = false;
    return band;
  };
  if (forced === 'low' || forced === 'high' || forced === 'manual') {
    state.lastPct = pct;
    return begin(forced);
  }

  // 回滞重臂
  if (pct <= low - hysteresis) state.lowArmed = true;
  if (pct <= high - hysteresis) state.highArmed = true;

  // 首次采样只建立基线：避免恢复一个已有会话时第一步就弹日记。
  // 例外：真的已经很高（>= highPct）时仍然触发，那种情况下确实该立刻存档。
  if (state.initialized !== true) {
    state.initialized = true;
    state.lastPct = pct;
    if (settings.bandHigh !== false && pct >= high) {
      state.lowArmed = false;
      state.highArmed = false;
      return begin('high');
    }
    return null;
  }

  const previous = state.lastPct;
  state.lastPct = pct;

  state.deferredLow = settings.bandLow !== false && state.lowArmed && pct >= low && (previous < low || state.deferredLow);
  state.deferredHigh = settings.bandHigh !== false && state.highArmed && pct >= high && (previous < high || state.deferredHigh);
  if (state.lastFireAt > 0) state.growthFloorPct = Math.min(state.growthFloorPct, pct);
  if (!state.deferredLow && !state.deferredHigh) return null;

  // 冷却：不再用 turn（可能缺失或恒 0），改用「百分比增长 + 时间」。
  // 只要距离上次检查点增长不足 minPctGain，或间隔不足 cooldownMs，就跳过。
  // 注意：被冷却挡下时不消耗 armed，等基线涨上来还能触发。
  if (state.lastFireAt > 0) {
    const pctGain = pct - state.growthFloorPct;
    const elapsed = now - state.lastFireAt;
    const minPctGain = Number(settings.minPctGain ?? 8);
    const cooldownMs = Number(settings.cooldownMs ?? 10 * 60 * 1000);
    if (pctGain < minPctGain || elapsed < cooldownMs) return null;
  }

  // 跳档合并：一次同时跨过两档时只写高档；只跨低档时不能把高档也解武装。
  const band = state.deferredHigh ? 'high' : 'low';
  state.deferredLow = false;
  state.deferredHigh = false;
  if (band === 'low') {
    state.lowArmed = false;
    // highArmed 保持原样：33% 那次不该顺手关掉 67% 档，
    // 否则这一整段会话都再等不到高档检查点（实测里 67% 档长期失效就是这个原因）。
  } else {
    // 已经写了高档，低档不必再补一条。
    state.lowArmed = false;
    state.highArmed = false;
  }
  return begin(band);
}

/** 提醒已发出一次。返回是否还允许继续提醒。 */
export function markReminded(state, settings) {
  state.reminds += 1;
  const max = Number(settings.remindMaxSteps ?? 2);
  if (state.reminds >= max) {
    state.remindersLocked = true;
    return false;
  }
  return true;
}

/** 模型写成了：清 pending 并记录冷却基线。 */
export function markWritten(state, { band, pct, tokens, now }) {
  state.pending = null;
  state.pendingSince = 0;
  state.reminds = 0;
  state.remindersLocked = false;
  state.lastFirePct = Number(pct ?? state.lastPct ?? 0);
  state.growthFloorPct = state.lastFirePct;
  state.lastFireTokens = Number(tokens ?? 0);
  state.lastFireAt = Number(now ?? Date.now());
  if (band === 'low') state.firedLow += 1;
  if (band === 'high') state.firedHigh += 1;
}

/**
 * 同一条检查点没写成（模型没理会 / 压缩打断 / 提醒次数用尽）。
 * 关键：这里也要推进冷却基线，否则 pending 一清空，下一次采样会立刻再触发一遍
 * —— 这正是实测里「同一会话 2 分钟连发 5 次 high」的成因。
 *
 * @param now 采样时钟。必须与 observe() 用同一个时间源，否则两次取时会算出负的
 *            elapsed，冷却永远成立（表现为高档位彻底不触发）。
 */
export function markMissed(state, reason, now) {
  const at = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  if (state.pending !== null) {
    state.missed += 1;
    state.lastMissed = { reason, at };
  }
  state.pending = null;
  state.pendingSince = 0;
  state.reminds = 0;
  state.remindersLocked = false;
  state.lastFirePct = Number(state.lastPct ?? 0);
  state.growthFloorPct = state.lastFirePct;
  state.lastFireAt = at;
}

/**
 * 压缩发生后调用：重新武装两档，并记录冷却基线。
 *
 * 压缩通常会把上下文打到一半以下，所以两档都该重新武装；但冷却基线必须同时推进，
 * 否则压缩完紧接着的第一次采样（仍在 33% 以上）会立刻再弹一条检查点。
 *
 * @param now 会话事件时间；缺省用当前时间。
 */
export function afterCompaction(state, now) {
  markMissed(state, 'compaction', now);
  state.lowArmed = true;
  state.highArmed = true;
}
