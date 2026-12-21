/**
 * dsh-diary -- 浏览器半端
 * ============================================================================
 * 四处注册（缺一不可）：
 *   1. sidebar.panellist + main       —— 左侧栏入口 + 全局日记面板
 *   2. sidebarRightTabs + pane.tab    —— 右侧栏 tab（会话级）
 *   3. conversation.view              —— 会话视图入口（与 Chat/Trajectory 并排）
 *   4. settings.section               —— 设置页
 *
 * 纪律：
 *   - 只 require('react')，不 import 任何宿主 Client 包；
 *   - 样式只用 --dsw-alias-* 主题变量；
 *   - 所有副作用包在 ctx.effect 里，随卸载自动清理；
 *   - 数据一律走 HTTP 路由（桌面版 /api/dsh-diary/*，源码模式 /dsh-diary/api/*）。
 * ============================================================================
 */
window.__ModuleLoader__.load({
  id: 'dsh-diary',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useState, useCallback, useRef } = React;

    // ---------------------------------------------------------------- HTTP
    const CANDIDATES = ['/api/dsh-diary', '/dsh-diary/api'];
    let BASE = null;

    const isHealth = (data) => typeof data?.root === 'string' && data.root.trim() !== ''
      && typeof data.writable === 'boolean' && data.ok === data.writable;
    let discovering = null;
    const resolveBase = () => {
      if (BASE !== null) return Promise.resolve({ base: BASE });
      // Desktop and source routes differ. Share the probe; a 200 HTML shell is not /health.
      return discovering ??= (async () => {
        for (const candidate of CANDIDATES) {
          try {
            const response = await fetch(`${candidate}/health`, {
              mode: 'same-origin', credentials: 'same-origin', signal: AbortSignal.timeout(2500),
            });
            const health = response.ok && await response.json();
            if (isHealth(health)) {
              BASE = candidate;
              return { base: candidate, health };
            }
          } catch { /* try the other existing route */ }
        }
        // Keep other endpoints usable, but do not cache an unverified route across retries.
        return { base: CANDIDATES[0], health: null };
      })().finally(() => { discovering = null; });
    };

    const asJson = async (response) => {
      const text = await response.text().catch(() => '');
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      if (!response.ok) {
        const detail = data?.error || text.slice(0, 160) || response.statusText;
        throw new Error(`HTTP ${response.status}${detail ? '：' + detail : ''}`);
      }
      if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error(t('invalidResponse'));
      return data;
    };

    const apiGet = async (path) => {
      const { base, health } = await resolveBase();
      if (path === '/health' && health !== undefined) {
        if (health === null) throw new Error('No valid /health response');
        return health;
      }
      const response = await fetch(`${base}${path}`, {
        mode: 'same-origin', credentials: 'same-origin',
        signal: AbortSignal.timeout(15000),
      });
      return asJson(response);
    };

    const apiPost = async (path, body) => {
      const { base } = await resolveBase();
      const response = await fetch(`${base}${path}`, {
        method: 'POST',
        mode: 'same-origin', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(120000),
      });
      return asJson(response);
    };

    // Use an owned namespace: an older client may have left its original dictionary registered.
    const NS = 'dsh-diary-ui';
    const copy = {
      library: ['当前知识库路径', 'Current library path', '使用中のライブラリパス'],
      loading: ['读取中…', 'Loading…', '読み込み中…'],
      locationFailed: ['无法读取当前路径。', 'Could not read the current path.', '現在のパスを取得できません。'],
      notWritable: ['目录不可写', 'Directory is not writable', '書き込み不可'],
      retry: ['重试', 'Retry', '再試行'],
      copyPath: ['复制路径', 'Copy path', 'パスをコピー'],
      copiedPath: ['已复制路径', 'Path copied', 'パスをコピーしました'],
      copyFailed: ['复制失败。请选中文本后手动复制。', 'Copy failed. Select the text and copy it manually.', 'コピーできませんでした。テキストを選択してコピーしてください。'],
      guide: ['在当前会话查历史故障', 'Look up past failures in the current chat', '現在の会話で過去の障害を調べる'],
      guideGlobal: ['查历史故障：在会话中提问', 'Look up past failures in a chat', '会話で過去の障害を調べる'],
      restore: ['恢复示例', 'Restore example', '質問例に戻す'],
      editRoot: ['修改保存目录（保存后生效）', 'Change storage directory (save to apply)', '保存先を変更（保存後に反映）'],
      instructions: ['将示例中的症状换成一句简短描述。不要粘贴整段日志、密钥或其他敏感信息。', 'Replace the example symptom with a short description. Do not paste logs, keys or other sensitive information.', '例の症状を短い説明に書き換えてください。ログや鍵などの機密情報は貼り付けないでください。'],
      question: ['提问示例（可编辑）', 'Example question (editable)', '質問例（編集可）'],
      sample: ['请用 diary_failure_search 在当前会话的工作区查找“连接超时”的历史记录，区分已核验的办法与仅供参考的来源。', 'Use diary_failure_search in this chat’s workspace to look up “connection timed out”. Distinguish verified past fixes from references.', 'diary_failure_search でこの会話のワークスペース内の「接続タイムアウト」を調べ、過去に検証済みの対処法と参考資料を区別してください。'],
      handoff: ['粘贴到目标工作区的会话，确认后自行发送。这里不查询、不写日记；结果在会话中查看。', 'Paste into a chat in the intended workspace. Review it before sending. This panel does not run the lookup or write a diary entry; results appear in chat.', '対象ワークスペースの会話に貼り付け、確認してから送信してください。ここでは検索や日記の作成はしません。結果は会話で確認できます。'],
      copyQuestion: ['复制提问', 'Copy question', '質問をコピー'],
      copiedQuestion: ['已复制提问，尚未发送', 'Question copied, not sent', '質問をコピーしました（未送信）'],
      browse: ['全库筛选', 'Filter library', '全体を絞り込み'],
      keywords: ['关键词、项目或文件路径', 'Keyword, project or file path', 'キーワード、プロジェクト、ファイルパス'],
      workspace: ['工作区筛选', 'Workspace filter', 'ワークスペースの絞り込み'],
      trigger: ['触发方式筛选', 'Trigger filter', 'トリガーの絞り込み'],
      noMatch: ['没有符合这些条件的日记。', 'No entries match these filters.', '条件に一致する日記はありません。'],
      clear: ['清除筛选', 'Clear filters', '絞り込みを解除'],
      empty: ['知识库中还没有日记。', 'No entries in this library yet.', 'ライブラリにはまだ日記がありません。'],
      hiddenOnly: ['当前只有隐藏条目。勾选“含隐藏”即可查看。', 'All entries are hidden. Include hidden entries to view them.', 'すべての項目は非表示です。「非表示を含む」を選択してください。'],
      showHidden: ['含隐藏', 'Include hidden', '非表示を含む'],
      invalidResponse: ['日记服务返回了无法识别的响应。', 'Unexpected response from the diary service.', '日記サービスから予期しない応答が返されました。'],
      sessionEmpty: ['最近记录中未找到本会话的日记，可到左侧“日记”筛选查看。', 'No entries for this chat among recent records. Open Diary in the left sidebar to search the library.', '最近の記録にこの会話の日記はありません。左の「日記」でライブラリを絞り込めます。'],
      listFailed: ['无法读取日记列表。', 'Could not load the diary list.', '日記の一覧を取得できません。'],
      settingsFile: ['设置文件位置固定，不随知识库目录迁移：', 'Settings stay at this fixed location when the library moves:', 'ライブラリを移動しても設定ファイルの場所は変わりません：'],
      panelGuide: ['从左侧“日记”筛选全库条目。要按症状查找历史办法，可使用下面的提问示例。', 'Open Diary in the left sidebar to filter all entries. To look up past fixes by symptom, use the chat question below.', '左の「日記」から全項目を絞り込めます。過去の対処法を症状から調べるには、下の質問例を使ってください。'],
    };
    const dictionary = (col) => Object.fromEntries(Object.entries(copy).map(([key, texts]) => [key, texts[col]]));
    const fallbackText = (key, fallback) => fallback ?? copy[key]?.[0] ?? (key === 'entry.title' ? '日记' : key);
    let t = fallbackText;

    // ------------------------------------------------------------ 小工具
    const fmtBytes = (value) => {
      const size = Number(value ?? 0);
      if (size < 1024) return `${size} B`;
      if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
      return `${(size / 1024 / 1024).toFixed(1)} MB`;
    };

    const pctText = (value) => `${Number(value ?? 0).toFixed(1)}%`;

    const triggerLabel = (trigger) => {
      if (trigger === 'low') return '33%';
      if (trigger === 'high') return '67%';
      if (trigger === 'compaction') return '压缩';
      if (trigger === 'manual') return '手动';
      return String(trigger ?? '');
    };

    function useAsync(load, deps) {
      const [state, setState] = useState({ loading: true, data: null, error: null });
      const alive = useRef(true);
      const run = useCallback(() => {
        let cancelled = false;
        setState((previous) => ({ ...previous, loading: true, error: null }));
        load()
          .then((data) => {
            if (!cancelled && alive.current) setState({ loading: false, data, error: null });
          })
          .catch((error) => {
            if (!cancelled && alive.current) setState({ loading: false, data: null, error: String(error?.message ?? error) });
          });
        return () => { cancelled = true; };
      }, deps ?? []);
      useEffect(() => {
        alive.current = true;
        const cancel = run();
        return () => {
          alive.current = false;
          cancel();
        };
      }, [run]);
      return [state, run];
    }

    // -------------------------------------------------- 内联 Markdown 渲染
    function splitFrontMatter(text) {
      const source = String(text ?? '');
      const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/u.exec(source);
      if (match === null) return { meta: {}, body: source };
      const meta = {};
      for (const line of match[1].split(/\r?\n/u)) {
        const at = line.indexOf(':');
        if (at <= 0) continue;
        const key = line.slice(0, at).trim();
        let raw = line.slice(at + 1).trim();
        if (raw.startsWith('[') && raw.endsWith(']')) {
          meta[key] = raw.slice(1, -1).split(',').map((item) => item.trim().replace(/^"|"$/gu, '')).filter(Boolean);
          continue;
        }
        if (raw.startsWith('"') && raw.endsWith('"')) {
          try {
            raw = JSON.parse(raw);
          } catch {
            raw = raw.slice(1, -1);
          }
        }
        meta[key] = raw;
      }
      return { meta, body: source.slice(match[0].length) };
    }

    function inline(hh, text, keyPrefix) {
      const nodes = [];
      const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*]+\*)|(\[[^\]]+\]\([^)]+\))/gu;
      let last = 0;
      let index = 0;
      let match = pattern.exec(text);
      while (match !== null) {
        if (match.index > last) nodes.push(text.slice(last, match.index));
        const token = match[0];
        const key = `${keyPrefix}-i${index}`;
        index += 1;
        if (token.startsWith('`')) {
          nodes.push(hh('code', { key, className: 'dshd-inline-code' }, token.slice(1, -1)));
        } else if (token.startsWith('**')) {
          nodes.push(hh('strong', { key }, token.slice(2, -2)));
        } else if (token.startsWith('*')) {
          nodes.push(hh('em', { key }, token.slice(1, -1)));
        } else {
          const link = /^\[([^\]]+)\]\(([^)]+)\)$/u.exec(token);
          if (link === null) nodes.push(token);
          else nodes.push(hh('a', {
            key,
            className: 'dshd-link',
            href: link[2],
            target: '_blank',
            rel: 'noreferrer noopener',
          }, link[1]));
        }
        last = match.index + token.length;
        match = pattern.exec(text);
      }
      if (last < text.length) nodes.push(text.slice(last));
      return nodes;
    }

    function parseTable(lines) {
      const rows = lines.map((line) => line.replace(/^\||\|$/gu, '').split('|').map((cell) => cell.trim()));
      const separator = rows[1] ?? [];
      const isSeparator = separator.length > 0 && separator.every((cell) => /^:?-{2,}:?$/u.test(cell));
      return {
        header: rows[0] ?? [],
        body: isSeparator ? rows.slice(2) : rows.slice(1),
      };
    }

    function renderMarkdown(text) {
      const lines = String(text ?? '').replace(/\r\n/gu, '\n').split('\n');
      const blocks = [];
      let index = 0;
      let keySeq = 0;
      const nextKey = () => `md${keySeq++}`;

      while (index < lines.length) {
        const line = lines[index];
        if (line.trim() === '') {
          index += 1;
          continue;
        }

        if (/^```/u.test(line.trim())) {
          const lang = line.trim().slice(3).trim();
          const code = [];
          index += 1;
          while (index < lines.length && !/^```/u.test(lines[index].trim())) {
            code.push(lines[index]);
            index += 1;
          }
          index += 1;
          blocks.push(h('pre', { key: nextKey(), className: 'dshd-pre' },
            h('code', { className: 'dshd-code', 'data-lang': lang || undefined }, code.join('\n'))));
          continue;
        }

        const heading = /^(#{1,6})\s+(.*)$/u.exec(line);
        if (heading !== null) {
          const level = Math.min(4, Math.max(1, heading[1].length));
          blocks.push(h(`h${level}`, { key: nextKey(), className: `dshd-h dshd-h${level}` }, inline(h, heading[2], nextKey())));
          index += 1;
          continue;
        }

        if (/^(-{3,}|\*{3,})$/u.test(line.trim())) {
          blocks.push(h('hr', { key: nextKey(), className: 'dshd-hr' }));
          index += 1;
          continue;
        }

        if (/^\|/u.test(line.trim()) && index + 1 < lines.length && /^\|?[\s:|-]+\|/u.test(lines[index + 1])) {
          const chunk = [];
          while (index < lines.length && /^\|/u.test(lines[index].trim())) {
            chunk.push(lines[index].trim());
            index += 1;
          }
          const table = parseTable(chunk);
          blocks.push(h('table', { key: nextKey(), className: 'dshd-table' },
            h('thead', null, h('tr', null, table.header.map((cell, cellIndex) => h('th', { key: `th${cellIndex}` }, inline(h, cell, `${nextKey()}th${cellIndex}`))))),
            h('tbody', null, table.body.map((row, rowIndex) => h('tr', { key: `tr${rowIndex}` },
              row.map((cell, cellIndex) => h('td', { key: `td${cellIndex}` }, inline(h, cell, `${nextKey()}td${rowIndex}_${cellIndex}`))))))));
          continue;
        }

        if (/^>\s?/u.test(line)) {
          const chunk = [];
          while (index < lines.length && /^>\s?/u.test(lines[index])) {
            chunk.push(lines[index].replace(/^>\s?/u, ''));
            index += 1;
          }
          blocks.push(h('blockquote', { key: nextKey(), className: 'dshd-quote' }, inline(h, chunk.join(' '), nextKey())));
          continue;
        }

        if (/^\s*[-*+]\s+/u.test(line)) {
          const items = [];
          while (index < lines.length && /^\s*[-*+]\s+/u.test(lines[index])) {
            items.push(lines[index].replace(/^\s*[-*+]\s+/u, ''));
            index += 1;
          }
          blocks.push(h('ul', { key: nextKey(), className: 'dshd-ul' },
            items.map((item, itemIndex) => h('li', { key: `li${itemIndex}` }, inline(h, item, `${nextKey()}li${itemIndex}`)))));
          continue;
        }

        if (/^\s*\d+[.)]\s+/u.test(line)) {
          const items = [];
          while (index < lines.length && /^\s*\d+[.)]\s+/u.test(lines[index])) {
            items.push(lines[index].replace(/^\s*\d+[.)]\s+/u, ''));
            index += 1;
          }
          blocks.push(h('ol', { key: nextKey(), className: 'dshd-ol' },
            items.map((item, itemIndex) => h('li', { key: `li${itemIndex}` }, inline(h, item, `${nextKey()}li${itemIndex}`)))));
          continue;
        }

        const chunk = [];
        while (index < lines.length && lines[index].trim() !== ''
          && !/^```/u.test(lines[index].trim())
          && !/^#{1,6}\s+/u.test(lines[index])
          && !/^>\s?/u.test(lines[index])
          && !/^\s*[-*+]\s+/u.test(lines[index])
          && !/^\s*\d+[.)]\s+/u.test(lines[index])
          && !/^\|/u.test(lines[index].trim())) {
          chunk.push(lines[index]);
          index += 1;
        }
        if (chunk.length === 0) {
          index += 1;
          continue;
        }
        blocks.push(h('p', { key: nextKey(), className: 'dshd-p' }, inline(h, chunk.join(' '), nextKey())));
      }

      return blocks;
    }

    // ---------------------------------------------------------------- 样式
    const CSS = `
/* 只用宿主 Theme 提供的 14 个 token（--dsw-alias-*），其余走字面兜底。
   缺失的变量不会炸，只会降级成默认外观。 */
.dshd-root{display:flex;flex-direction:column;gap:14px;min-width:0;height:100%;
  box-sizing:border-box;padding:16px 18px;overflow:auto;
  color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;}
.dshd-root[data-compact]{padding:12px 12px;gap:10px;}
.dshd-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex:none;}
.dshd-title{display:flex;flex-direction:column;gap:2px;min-width:0;}
.dshd-title h1{margin:0;font-size:16px;line-height:24px;font-weight:600;}
.dshd-sub{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;}
.dshd-actions{display:flex;align-items:center;gap:8px;flex:none;flex-wrap:wrap;}
.dshd-btn{height:28px;padding:0 10px;border-radius:8px;cursor:pointer;
  font:inherit;font-size:12px;line-height:18px;white-space:nowrap;
  border:.5px solid var(--dsw-alias-border-l2);
  background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);}
.dshd-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);}
.dshd-btn:disabled{opacity:.5;cursor:default;}
.dshd-btn[data-primary]{border-color:transparent;color:#fff;background:var(--dsw-alias-brand-primary);}
.dshd-btn[data-primary]:hover:not(:disabled){filter:brightness(1.06);}
.dshd-btn[data-ghost]{background:transparent;border-color:transparent;
  color:var(--dsw-alias-label-secondary);padding:0 6px;}
.dshd-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(96px,1fr));gap:8px;flex:none;}
.dshd-stat{display:flex;flex-direction:column;gap:1px;padding:8px 10px;border-radius:10px;
  border:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);}
.dshd-stat b{font-size:15px;line-height:22px;font-weight:600;font-variant-numeric:tabular-nums;}
.dshd-stat span{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);}
.dshd-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:none;}
.dshd-input{height:28px;min-width:120px;flex:1 1 160px;box-sizing:border-box;padding:0 8px;
  border-radius:8px;font:inherit;font-size:12px;
  border:.5px solid var(--dsw-alias-border-l2);
  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);}
.dshd-input:focus{outline:none;border-color:var(--dsw-alias-brand-primary);}
.dshd-select{height:28px;max-width:200px;padding:0 6px;border-radius:8px;font:inherit;font-size:12px;
  border:.5px solid var(--dsw-alias-border-l2);
  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);}
.dshd-list{display:flex;flex-direction:column;gap:8px;min-height:0;}
/* 卡片网格：跟随可用宽度自动决定一行几张（参考 dsh-context 的会话卡片密度） */
.dshd-grid{display:grid;gap:10px;min-height:0;align-content:start;
  grid-template-columns:repeat(auto-fill,minmax(min(100%,288px),1fr));}
.dshd-card{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-radius:10px;
  border:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);
  cursor:pointer;text-align:left;min-width:0;height:100%;box-sizing:border-box;}
.dshd-card:hover{background:var(--dsw-alias-bg-layer-2);}
.dshd-card[data-active]{border-color:var(--dsw-alias-brand-primary);}
.dshd-card-row{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap;min-width:0;}
.dshd-card>.dshd-actions{gap:4px;margin-top:auto;padding-top:2px;}
.dshd-card>.dshd-actions .dshd-btn{height:24px;padding:0 8px;font-size:11px;line-height:16px;}
.dshd-card-title{font-size:13px;line-height:20px;font-weight:600;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1 1 auto;}
.dshd-card-meta{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);
  font-variant-numeric:tabular-nums;flex:none;}
.dshd-card-sum{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
  overflow-wrap:anywhere;min-height:36px;flex:1 1 auto;}
.dshd-tag{display:inline-flex;align-items:center;height:16px;padding:0 6px;border-radius:999px;
  font-size:10px;line-height:16px;border:.5px solid var(--dsw-alias-border-l1);
  color:var(--dsw-alias-label-secondary);}
.dshd-tag[data-band="high"]{border-color:var(--dsw-alias-state-warn-primary);
  color:var(--dsw-alias-state-warn-primary);}
.dshd-tag[data-band="low"]{border-color:var(--dsw-alias-brand-primary);
  color:var(--dsw-alias-brand-primary);}
.dshd-tag[data-sub]{border-style:dashed;color:var(--dsw-alias-label-secondary);}
.dshd-empty{padding:28px 12px;text-align:center;font-size:12px;line-height:18px;
  color:var(--dsw-alias-label-secondary);}
.dshd-grid>.dshd-empty{grid-column:1/-1;}
.dshd-grid>.dshd-error{grid-column:1/-1;}
.dshd-error{margin:0;font-size:12px;line-height:18px;overflow-wrap:anywhere;
  color:var(--dsw-alias-state-error-primary);}
.dshd-split{display:flex;gap:12px;min-height:0;flex:1 1 auto;}
.dshd-split>.dshd-list,.dshd-split>.dshd-grid{flex:1 1 44%;overflow:auto;padding-right:2px;min-height:0;}
.dshd-split[data-single]>.dshd-grid{flex:1 1 100%;padding-right:0;}
.dshd-split[data-single]>.dshd-list{flex:1 1 100%;padding-right:0;}
.dshd-pane{flex:1 1 56%;min-width:0;overflow:auto;padding:12px 14px;border-radius:10px;
  border:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);}
.dshd-pane-head{display:flex;align-items:center;justify-content:space-between;gap:8px;
  margin-bottom:8px;flex-wrap:wrap;}
.dshd-meta{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;}
.dshd-h{margin:14px 0 6px;line-height:1.3;font-weight:600;}
.dshd-h1{font-size:17px;}.dshd-h2{font-size:15px;}.dshd-h3{font-size:14px;}.dshd-h4{font-size:13px;}
.dshd-p{margin:0 0 8px;overflow-wrap:anywhere;}
.dshd-ul,.dshd-ol{margin:0 0 8px;padding-left:20px;}
.dshd-ul li,.dshd-ol li{margin:2px 0;overflow-wrap:anywhere;}
.dshd-pre{margin:0 0 10px;padding:10px 12px;border-radius:8px;overflow:auto;
  border:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);
  font-size:12px;line-height:18px;}
.dshd-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre;}
.dshd-inline-code{padding:1px 4px;border-radius:4px;font-size:12px;
  border:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;}
.dshd-quote{margin:0 0 8px;padding:6px 10px;border-left:2px solid var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-secondary);}
.dshd-hr{margin:12px 0;border:none;border-top:.5px solid var(--dsw-alias-border-l1);}
.dshd-table{width:100%;border-collapse:collapse;margin:0 0 10px;font-size:12px;}
.dshd-table th,.dshd-table td{padding:4px 8px;border-bottom:.5px solid var(--dsw-alias-border-l1);text-align:left;}
.dshd-link{color:var(--dsw-alias-brand-primary);text-decoration:none;}
.dshd-link:hover{text-decoration:underline;}
.dshd-meter{display:flex;flex-direction:column;gap:4px;flex:none;}
.dshd-meter-track{position:relative;height:6px;border-radius:999px;overflow:hidden;
  background:var(--dsw-alias-border-l1);}
.dshd-meter-fill{height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary);
  transition:width .2s ease;}
.dshd-meter-fill[data-high]{background:var(--dsw-alias-state-warn-primary);}
.dshd-meter-mark{position:absolute;top:0;bottom:0;width:1px;background:var(--dsw-alias-label-secondary);
  opacity:.6;}
.dshd-meter-legend{display:flex;justify-content:space-between;font-size:11px;line-height:16px;
  color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;}
.dshd-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
.dshd-field{display:flex;flex-direction:column;gap:3px;min-width:0;}
.dshd-field>label{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);}
.dshd-field>small{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);}
.dshd-grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;}
.dshd-check{display:flex;align-items:center;gap:8px;font-size:12px;line-height:18px;}
.dshd-toast{position:fixed;right:20px;bottom:20px;z-index:200;max-width:min(460px,80vw);
  display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;border-radius:10px;
  border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-overlay);
  color:var(--dsw-alias-label-primary);box-shadow:0 6px 24px rgba(0,0,0,.18);font-size:12px;}
.dshd-section-title{margin:2px 0 0;font-size:13px;line-height:20px;font-weight:600;}
.dshd-hint{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;}
.dshd-rail{display:inline-flex;align-items:center;justify-content:center;flex:none;}
.dshd-location,.dshd-guide,.dshd-bundle{min-width:0;flex:none;box-sizing:border-box;}
.dshd-location{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px;padding:6px 10px;
  border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);}
.dshd-location strong,.dshd-filter-label{font-weight:600;font-size:12px;}
.dshd-path,.dshd-question{min-width:0;box-sizing:border-box;font:inherit;font-size:12px;line-height:18px;
  color:var(--dsw-alias-label-primary);overflow-wrap:anywhere;}
.dshd-path{flex:1 1 180px;max-width:100%;height:auto;field-sizing:content;max-height:64px;
  padding:3px 4px;resize:none;border:none;background:transparent;font-family:ui-monospace,Consolas,monospace;user-select:text;}
.dshd-copy{display:inline-flex;align-items:center;flex-wrap:wrap;gap:4px 8px;min-width:0;}
.dshd-guide>summary{cursor:pointer;width:fit-content;max-width:100%;font-weight:600;overflow-wrap:anywhere;}
.dshd-guide-body,.dshd-bundle{display:grid;gap:6px;}
.dshd-guide-body{margin-top:6px;padding-inline-start:10px;border-inline-start:2px solid var(--dsw-alias-border-l2);}
.dshd-guide-body label{display:grid;gap:2px;}
.dshd-question{width:100%;padding:5px 8px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);
  background:var(--dsw-alias-bg-base);resize:vertical;min-height:42px;}
.dshd-location :focus-visible,.dshd-guide :focus-visible,.dshd-bar :focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;}
.dshd-root[data-root]>.dshd-split{min-height:8rem;}
.dshd-root[data-compact]>.dshd-head{flex-wrap:wrap;}
`;

    /** 侧栏/面板图标：日记本 + 进度弧，跟随宿主传递的 size。 */
    function DiaryIcon({ size = 18 }) {
      return h('svg', {
        viewBox: '0 0 24 24',
        width: size,
        height: size,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
        style: { display: 'block', flex: 'none' },
      },
        h('path', { d: 'M6.5 4.5h8.2a1.8 1.8 0 0 1 1.8 1.8v11.4a1.3 1.3 0 0 1-2 1.1l-2.5-1.5-2.5 1.5a1.3 1.3 0 0 1-2-1.1V6.3a1.8 1.8 0 0 1 1.8-1.8Z' }),
        h('path', { d: 'M9 8.6h4.6M9 11.5h3.2' }),
        h('circle', { cx: 18.6, cy: 6.4, r: 2.4 }),
        h('path', { d: 'M18.6 5v1.5l1 .6' }));
    }

    /** 供各组件访问宿主客户端服务（会话跳转、目录选择器）的引用。 */
    const ctxRef = { current: null };

    /**
     * 跨组件的轻提示通道。
     *
     * runSlashCommand() 运行在 apply() 作用域里，拿不到面板组件内部的
     * useState；而 `/diary-compact` 失败的原因（例如本部署没有 compaction
     * 服务）必须让用户看见——原来只 console.error，等于静默吞掉。
     * 这里用一个模块级订阅器：命令侧 push，面板侧订阅并渲染到已有 toast。
     */
    const toastBus = {
      listeners: new Set(),
      push(text) {
        const message = String(text ?? '').trim();
        if (message === '') return;
        for (const listener of toastBus.listeners) {
          try {
            listener(message);
          } catch (error) {
            console.error('[dsh-diary] toast listener failed', error);
          }
        }
      },
      subscribe(listener) {
        toastBus.listeners.add(listener);
        return () => toastBus.listeners.delete(listener);
      },
    };

    /** 面板侧把 toastBus 接进自己的 setToast。 */
    function useToastBus(setToast) {
      useEffect(() => toastBus.subscribe((text) => setToast({ text })), [setToast]);
    }

    function useStyles() {
      useEffect(() => {
        const style = document.createElement('style');
        style.setAttribute('data-plugin', 'dsh-diary');
        style.textContent = CSS;
        document.head.appendChild(style);
        return () => { style.remove(); };
      }, []);
    }

    // -------------------------------------------------------------- 小组件
    function Meter({ pct, low, high }) {
      const value = Math.max(0, Math.min(100, Number(pct ?? 0)));
      return h('div', { className: 'dshd-meter' },
        h('div', { className: 'dshd-meter-track' },
          h('div', { className: 'dshd-meter-fill', 'data-high': value >= high ? '' : undefined, style: { width: `${value}%` } }),
          h('div', { className: 'dshd-meter-mark', style: { left: `${low}%` } }),
          h('div', { className: 'dshd-meter-mark', style: { left: `${high}%` } })),
        h('div', { className: 'dshd-meter-legend' },
          h('span', null, pctText(value)),
          h('span', null, `${low}% · ${high}% · 压缩 ${80}%`)));
    }

    /**
     * 一条日记卡片：按用户要求只显示摘要。
     * 正文不进面板 —— 点卡片跳到产生这条日记的会话去看；需要当场读全文时点「展开」。
     */
    function EntryCard({ item, active, onOpen, onJump, onHide, onDelete }) {
      const canJump = typeof item.session === 'string' && item.session !== '';
      return h('div', {
        className: 'dshd-card',
        'data-active': active ? '' : undefined,
        role: 'button',
        tabIndex: 0,
        title: canJump ? '打开这条日记所在的会话' : '展开全文',
        onClick: () => { if (canJump) onJump?.(item); else onOpen?.(item); },
        onKeyDown: (event) => {
          if (event.key !== 'Enter') return;
          if (canJump) onJump?.(item);
          else onOpen?.(item);
        },
      },
        h('div', { className: 'dshd-card-row' },
          h('span', { className: 'dshd-card-title' }, item.title || '(无标题)'),
          h('span', { className: 'dshd-card-meta' }, `${item.date} ${item.time}`)),
        h('div', { className: 'dshd-card-row' },
          h('span', { className: 'dshd-tag', 'data-band': item.trigger }, triggerLabel(item.trigger)),
          item.agent === 'subagent' ? h('span', { className: 'dshd-tag', 'data-sub': '' }, '子代理') : null,
          typeof item.pct === 'number' && item.pct > 0 ? h('span', { className: 'dshd-card-meta' }, pctText(item.pct)) : null,
          (item.tags ?? []).slice(0, 4).map((tag) => h('span', { key: tag, className: 'dshd-tag' }, tag))),
        h('div', { className: 'dshd-card-sum' }, item.summary || ''),
        h('div', { className: 'dshd-actions', onClick: (event) => event.stopPropagation() },
          h('button', { type: 'button', className: 'dshd-btn', 'data-ghost': '', onClick: () => onOpen?.(item) },
            active ? '收起' : '展开'),
          canJump ? h('button', {
            type: 'button',
            className: 'dshd-btn',
            'data-ghost': '',
            onClick: () => onJump?.(item),
          }, '去会话') : null,
          h('button', { type: 'button', className: 'dshd-btn', 'data-ghost': '', onClick: () => onHide?.(item) }, '隐藏'),
          h('button', { type: 'button', className: 'dshd-btn', 'data-ghost': '', onClick: () => onDelete?.(item) }, '删除')));
    }

    /**
     * 打开一条日记对应的会话。
     *
     * 两步缺一不可：`uiWorkspace.openSession()` 只改变选中的会话，不会把中央面板从
     * 「日记」切回会话；所以先 selectPanel('conversation') 再 openSession。
     */
    function openSourceSession(sessionId) {
      if (typeof sessionId !== 'string' || sessionId === '') return { ok: false, reason: '这条日记没有记录会话 id' };
      const ctx = ctxRef.current;
      if (ctx === null || typeof ctx?.get !== 'function') return { ok: false, reason: '插件上下文不可用' };
      const problems = [];
      let opened = false;
      // openSession 的契约就是「选中会话并显示它的会话面板」这一个导航动作，
      // 所以只调它，不再额外 selectPanel（多加一步反而会把导航覆盖掉）。
      try {
        const uiWorkspace = ctx.get('uiWorkspace');
        if (uiWorkspace === undefined) problems.push('uiWorkspace 服务不可用');
        else if (typeof uiWorkspace.openSession !== 'function') problems.push('uiWorkspace.openSession 不可用');
        else {
          uiWorkspace.openSession(sessionId);
          opened = true;
        }
      } catch (error) {
        problems.push(`openSession: ${String(error?.message ?? error)}`);
      }
      if (problems.length > 0) console.warn('[dsh-diary] jump problems:', problems.join('; '));
      return opened ? { ok: true } : { ok: false, reason: problems.join('; ') || '未知原因' };
    }

    function EntryView({ entry, loading, error, onClose, onJump }) {
      if (loading) return h('div', { className: 'dshd-empty' }, '加载中…');
      if (error !== null) return h('p', { className: 'dshd-error' }, error);
      if (entry === null) return h('div', { className: 'dshd-empty' }, '点一张卡片可展开全文，或直接跳到它所在的会话。');
      const parsed = splitFrontMatter(entry.text ?? '');
      const meta = parsed.meta ?? {};
      const sessionId = typeof meta.session === 'string' ? meta.session : '';
      const chips = [
        meta.date ? `${meta.date} ${meta.time ?? ''}` : null,
        meta.trigger ? triggerLabel(meta.trigger) : null,
        meta.contextPct ? `${meta.contextPct}%` : null,
        meta.agent === 'subagent' ? '子代理' : null,
        meta.workspace || null,
      ].filter(Boolean);
      return h('div', null,
        h('div', { className: 'dshd-pane-head' },
          h('p', { className: 'dshd-section-title' }, meta.title ?? entry.meta?.title ?? ''),
          h('div', { className: 'dshd-actions' },
            sessionId === '' ? null : h('button', {
              type: 'button',
              className: 'dshd-btn',
              onClick: () => onJump?.(sessionId),
            }, '去会话'),
            h('button', {
              type: 'button',
              className: 'dshd-btn',
              'data-ghost': '',
              onClick: () => onClose?.(),
            }, '收起'))),
        h('span', { className: 'dshd-hint' }, entry.path),
        h('div', { className: 'dshd-meta' }, chips.map((chip, index) => h('span', { key: `${index}`, className: 'dshd-tag' }, chip))),
        renderMarkdown(parsed.body));
    }

    function useHealth(reloadKey) {
      const [health] = useAsync(async () => {
        const data = await apiGet('/health');
        if (!isHealth(data)) throw new Error('Invalid /health response');
        return { root: data.root, writable: data.writable, entries: data.entries, hidden: data.hidden };
      }, [reloadKey]);
      return health;
    }

    // Only an explicit button activation writes the displayed value to the clipboard.
    function CopyAction({ t, value, label, success }) {
      const [message, setMessage] = useState(null);
      return h('span', { className: 'dshd-copy' },
        h('button', { type: 'button', className: 'dshd-btn', disabled: !value.trim(), onClick: async () => {
          try {
            await navigator.clipboard.writeText(value);
            setMessage(success);
          } catch { setMessage('copyFailed'); }
        } }, t(label)),
        h('span', { role: 'status', className: message === 'copyFailed' ? 'dshd-error' : 'dshd-hint' }, message && t(message)));
    }

    function LibraryLocation({ t, health, retry }) {
      const root = !health.loading && !health.error ? health.data?.root : null;
      return h('div', { className: 'dshd-location', role: 'group', 'aria-label': t('library') },
        h('strong', null, t('library')),
        root ? h('textarea', { className: 'dshd-path', rows: 1, readOnly: true, value: root,
          dir: 'ltr', translate: 'no', spellCheck: false, title: root, 'aria-label': t('library') }) : null,
        h('span', { role: 'status', className: health.error ? 'dshd-error' : 'dshd-sub' },
          health.loading ? t('loading') : !root ? t('locationFailed') : health.data.writable ? '' : t('notWritable')),
        root ? h(CopyAction, { key: root, t, value: root, label: 'copyPath', success: 'copiedPath' })
          : !health.loading && h('button', { type: 'button', className: 'dshd-btn', onClick: retry }, t('retry')));
    }

    function FailureGuide({ t, inSession = false }) {
      const [edited, setEdited] = useState(null);
      const value = edited ?? t('sample');
      return h('details', { className: 'dshd-guide' },
        h('summary', null, t(inSession ? 'guide' : 'guideGlobal')),
        h('div', { className: 'dshd-guide-body' },
          h('span', { className: 'dshd-sub' }, t('instructions')),
          h('label', null, h('span', { className: 'dshd-hint' }, t('question')),
            h('textarea', { className: 'dshd-question', rows: 2, value, spellCheck: false, autoComplete: 'off',
              onChange: (event) => setEdited(event.target.value) })),
          h('span', { className: 'dshd-sub' }, t('handoff')),
          h('div', { className: 'dshd-row' },
            h(CopyAction, { key: value, t, value, label: 'copyQuestion', success: 'copiedQuestion' }),
            h('button', { type: 'button', className: 'dshd-btn', 'data-ghost': '', disabled: edited === null,
              onClick: () => setEdited(null) }, t('restore')))));
    }

    function BundleInfo({ t }) {
      useStyles();
      const [revision, setRevision] = useState(0);
      const health = useHealth(revision);
      return h('div', { className: 'dshd-bundle' },
        h(LibraryLocation, { t, health, retry: () => setRevision((n) => n + 1) }),
        h('span', { className: 'dshd-sub' }, t('panelGuide')), h(FailureGuide, { t }));
    }

    // ------------------------------------------------------- 主面板（左侧栏）
    function Panel({ t }) {
      useStyles();
      const [query, setQuery] = useState('');
      const [workspace, setWorkspace] = useState('');
      const [trigger, setTrigger] = useState('');
      const [showHidden, setShowHidden] = useState(false);
      const [selected, setSelected] = useState(null);
      const [toast, setToast] = useState(null);
      useToastBus(setToast);
      const [reloadKey, setReloadKey] = useState(0);

      const listDeps = [query, workspace, trigger, showHidden, reloadKey];
      const [listState] = useAsync(async () => {
        const params = new URLSearchParams();
        if (query.trim() !== '') params.set('q', query.trim());
        if (workspace !== '') params.set('workspace', workspace);
        if (trigger !== '') params.set('trigger', trigger);
        if (showHidden) params.set('includeHidden', '1');
        params.set('limit', '300');
        const data = await apiGet(`/list?${params.toString()}`);
        if (data?.ok !== true || !Array.isArray(data.items)) throw new Error(t('listFailed'));
        return data;
      }, listDeps);

      const health = useHealth(reloadKey);
      const [entryState] = useAsync(async () => {
        if (selected === null) return null;
        return apiGet(`/entry?id=${encodeURIComponent(selected)}`);
      }, [selected, reloadKey]);

      const refreshAll = useCallback(() => {
        setReloadKey((value) => value + 1);
      }, []);

      const onDelete = useCallback(async (item) => {
        try {
          const result = await apiPost('/delete', { id: item.id, hard: false });
          setToast({ text: `已删除「${item.title}」`, undoId: item.id });
          if (selected === item.id) setSelected(null);
          refreshAll();
        } catch (error) {
          setToast({ text: `删除失败：${String(error?.message ?? error)}` });
        }
      }, [selected, refreshAll]);

      const onUndo = useCallback(async () => {
        if (toast?.undoId === undefined) return;
        try {
          await apiPost('/undo', { id: toast.undoId });
          setToast({ text: '已撤销删除' });
          refreshAll();
        } catch (error) {
          setToast({ text: `撤销失败：${String(error?.message ?? error)}` });
        }
      }, [toast, refreshAll]);

      const onHide = useCallback(async (item) => {
        try {
          await apiPost('/hide', { id: item.id, hidden: item.hidden !== true });
          if (selected === item.id) setSelected(null);
          refreshAll();
        } catch (error) {
          setToast({ text: `操作失败：${String(error?.message ?? error)}` });
        }
      }, [selected, refreshAll]);

      const items = listState.data?.items ?? [];
      const facets = listState.data?.facets ?? { workspaces: [], tags: [], triggers: [] };
      const filtered = query.trim() !== '' || workspace !== '' || trigger !== '';
      const count = (value) => listState.data ? String(value ?? 0) : '—';

      return h('div', { className: 'dshd-root', 'data-root': '' },
        h('div', { className: 'dshd-head' },
          h('div', { className: 'dshd-title' }, h('h1', null, t('entry.title'))),
          h('div', { className: 'dshd-actions' },
            h('button', {
              type: 'button',
              className: 'dshd-btn',
              onClick: async () => {
                try {
                  const result = await apiPost('/reindex', {});
                  setToast({ text: `索引已重建：${result.total} 条` });
                  refreshAll();
                } catch (error) {
                  setToast({ text: `重建失败：${String(error?.message ?? error)}` });
                }
              },
            }, '重建索引'),
            h('button', {
              type: 'button',
              className: 'dshd-btn',
              onClick: refreshAll,
            }, '刷新'))),

        h(LibraryLocation, { t, health, retry: refreshAll }),
        h('div', { className: 'dshd-stats' },
          h('div', { className: 'dshd-stat' }, h('b', null, count(facets.total)), h('span', null, '总条目')),
          h('div', { className: 'dshd-stat' }, h('b', null, count(facets.workspaces?.length)), h('span', null, '工作区')),
          h('div', { className: 'dshd-stat' }, h('b', null, count(facets.tags?.length)), h('span', null, '标签')),
          h('div', { className: 'dshd-stat' }, h('b', null, count(facets.hidden)), h('span', null, '已隐藏'))),

        h(FailureGuide, { t }),
        h('div', { className: 'dshd-bar' },
          h('strong', { className: 'dshd-filter-label' }, t('browse')),
          h('input', {
            className: 'dshd-input', 'aria-label': t('browse'),
            placeholder: t('keywords'),
            value: query,
            onChange: (event) => setQuery(event.target.value),
          }),
          h('select', {
            className: 'dshd-select', 'aria-label': t('workspace'),
            value: workspace,
            onChange: (event) => setWorkspace(event.target.value),
          },
            h('option', { value: '' }, '全部工作区'),
            (facets.workspaces ?? []).map((item) => h('option', { key: item.name, value: item.name }, `${item.name}（${item.count}）`))),
          h('select', {
            className: 'dshd-select', 'aria-label': t('trigger'),
            value: trigger,
            onChange: (event) => setTrigger(event.target.value),
          },
            h('option', { value: '' }, '全部触发档'),
            h('option', { value: 'low' }, '33%'),
            h('option', { value: 'high' }, '67%'),
            h('option', { value: 'manual' }, '手动'),
            h('option', { value: 'compaction' }, '压缩')),
          h('label', { className: 'dshd-check' },
            h('input', { type: 'checkbox', checked: showHidden, onChange: (event) => setShowHidden(event.target.checked) }),
            t('showHidden'))),
        listState.error !== null ? h('p', { className: 'dshd-error', role: 'status' }, listState.error) : null,

        h('div', { className: 'dshd-split', 'data-single': selected === null ? '' : undefined },
          h('div', { className: 'dshd-grid', 'aria-busy': listState.loading },
            listState.loading && items.length === 0 ? h('div', { className: 'dshd-empty' }, t('loading')) : null,
            !listState.loading && listState.error === null && items.length === 0 ? h('div', { className: 'dshd-empty' },
              h('span', { role: 'status' }, t(filtered ? 'noMatch' : !showHidden && facets.hidden > 0 ? 'hiddenOnly' : 'empty')),
              filtered ? h('button', { type: 'button', className: 'dshd-btn', 'data-ghost': '', onClick: () => {
                setQuery(''); setWorkspace(''); setTrigger(''); setShowHidden(false); setSelected(null);
              } }, t('clear')) : null) : null,
            items.map((item) => h(EntryCard, {
              key: item.id,
              item,
              active: selected === item.id,
              onOpen: (row) => setSelected((current) => (current === row.id ? null : row.id)),
              onJump: (row) => {
                const result = openSourceSession(row.session);
                if (result.ok) {
                  setSelected(null);
                  setToast({ text: '已跳转到这条日记所在的会话。' });
                  return;
                }
                // 跳不过去（没有会话 id，或宿主服务不可用）就地展开，别让点击落空。
                setToast({ text: `跳转失败：${result.reason}。已改为展开全文。` });
                setSelected(row.id);
              },
              onHide,
              onDelete,
            }))),
          selected === null ? null : h('div', { className: 'dshd-pane' },
            h(EntryView, {
              entry: entryState.data,
              loading: entryState.loading,
              error: entryState.error,
              onClose: () => setSelected(null),
              onJump: (sessionId) => {
                const result = openSourceSession(sessionId);
                if (!result.ok) setToast({ text: `跳转失败：${result.reason}` });
              },
            }))),

        toast === null ? null : h('div', { className: 'dshd-toast' },
          h('span', null, toast.text),
          h('div', { className: 'dshd-row' },
            toast.undoId === undefined ? null : h('button', { type: 'button', className: 'dshd-btn', onClick: onUndo }, '撤销'),
            h('button', { type: 'button', className: 'dshd-btn', 'data-ghost': '', onClick: () => setToast(null) }, '关闭'))));
    }

    // ------------------------------------------------- 右侧栏 / 会话视图共用体
    function SessionBody({ t, sessionId, compact }) {
      useStyles();
      const [reloadKey, setReloadKey] = useState(0);
      const [selected, setSelected] = useState(null);
      const [toast, setToast] = useState(null);
      useToastBus(setToast);

      const [state] = useAsync(async () => {
        const data = await apiGet(`/session?sessionId=${encodeURIComponent(sessionId ?? '')}`);
        if (data.ok !== true || !Array.isArray(data.items)) throw new Error(t('listFailed'));
        return data;
      }, [sessionId, reloadKey]);
      const [entryState] = useAsync(async () => {
        if (selected === null) return null;
        return apiGet(`/entry?id=${encodeURIComponent(selected)}`);
      }, [selected, reloadKey]);
      const [settings] = useAsync(async () => {
        try {
          return await apiGet('/settings');
        } catch {
          return null;
        }
      }, [reloadKey]);

      const pressure = state.data?.pressure ?? { pct: 0, tokens: 0, window: 0 };
      const checkpoint = state.data?.checkpoint ?? null;
      const items = state.data?.items ?? [];
      const low = settings?.settings?.lowPct ?? 33;
      const high = settings?.settings?.highPct ?? 67;

      const writeNow = useCallback(async () => {
        try {
          await apiPost('/write-now', { sessionId });
          setToast({ text: '已请求写一条日记，等模型下一步处理。' });
          setReloadKey((value) => value + 1);
        } catch (error) {
          setToast({ text: `请求失败：${String(error?.message ?? error)}` });
        }
      }, [sessionId]);

      return h('div', { className: 'dshd-root', 'data-compact': compact ? '' : undefined },
        h('div', { className: 'dshd-head' },
          h('div', { className: 'dshd-title' },
            h('h1', null, compact ? '日记' : '本会话日记'),
            h('span', { className: 'dshd-sub' },
              checkpoint === null
                ? (state.error !== null ? null : state.loading ? t('loading') : '本会话暂无检查点状态')
                : `已写 33%×${checkpoint.firedLow} / 67%×${checkpoint.firedHigh}${checkpoint.missed > 0 ? ` · 漏写 ${checkpoint.missed}` : ''}`)),
          h('div', { className: 'dshd-actions' },
            h('button', { type: 'button', className: 'dshd-btn', 'data-primary': '', onClick: writeNow }, '现在写一条'),
            h('button', { type: 'button', className: 'dshd-btn', onClick: () => setReloadKey((value) => value + 1) }, '刷新'))),

        h(Meter, { pct: pressure.pct, low, high }),
        h('div', { className: 'dshd-hint' },
          pressure.window > 0
            ? `${Math.round(pressure.tokens)} / ${pressure.window} tokens · 来源 ${pressure.source}`
            : `${Math.round(pressure.tokens)} tokens · 未取到窗口大小`),
        h(FailureGuide, { t, inSession: true, key: sessionId }),
        state.error !== null ? h('p', { className: 'dshd-error', role: 'status' }, state.error) : null,

        items.length === 0
          ? state.error !== null ? null : h('div', { className: 'dshd-empty' }, t(state.loading ? 'loading' : 'sessionEmpty'))
          : h('div', { className: 'dshd-grid' },
            items.map((item) => h(EntryCard, {
              key: item.id,
              item,
              active: selected === item.id,
              onOpen: (row) => setSelected((current) => (current === row.id ? null : row.id)),
              onHide: async (row) => {
                try {
                  await apiPost('/hide', { id: row.id, hidden: row.hidden !== true });
                  setReloadKey((value) => value + 1);
                } catch (error) {
                  setToast({ text: String(error?.message ?? error) });
                }
              },
              onDelete: async (row) => {
                try {
                  await apiPost('/delete', { id: row.id, hard: false });
                  setToast({ text: `已删除「${row.title}」`, undoId: row.id });
                  if (selected === row.id) setSelected(null);
                  setReloadKey((value) => value + 1);
                } catch (error) {
                  setToast({ text: String(error?.message ?? error) });
                }
              },
            }))),

        selected === null ? null : h('div', { className: 'dshd-pane' },
          h(EntryView, {
            entry: entryState.data,
            loading: entryState.loading,
            error: entryState.error,
            onClose: () => setSelected(null),
            onJump: (sessionId) => {
              const result = openSourceSession(sessionId);
              if (!result.ok) setToast({ text: `跳转失败：${result.reason}` });
            },
          })),

        toast === null ? null : h('div', { className: 'dshd-toast' },
          h('span', null, toast.text),
          h('div', { className: 'dshd-row' },
            toast.undoId === undefined ? null : h('button', {
              type: 'button',
              className: 'dshd-btn',
              onClick: async () => {
                try {
                  await apiPost('/undo', { id: toast.undoId });
                  setToast({ text: '已撤销删除' });
                  setReloadKey((value) => value + 1);
                } catch (error) {
                  setToast({ text: String(error?.message ?? error) });
                }
              },
            }, '撤销'),
            h('button', { type: 'button', className: 'dshd-btn', 'data-ghost': '', onClick: () => setToast(null) }, '关闭'))));
    }

    // ------------------------------------------------------------ 设置页
    function Settings({ t, compact }) {
      useStyles();
      const rootFieldId = React.useId();
      const [reloadKey, setReloadKey] = useState(0);
      const [toast, setToast] = useState(null);
      useToastBus(setToast);
      const [draft, setDraft] = useState(null);
      const [saving, setSaving] = useState(false);
      const [state] = useAsync(async () => apiGet('/settings'), [reloadKey]);
      const health = useHealth(reloadKey);

      useEffect(() => {
        if (state.data?.settings !== undefined && draft === null) setDraft({ ...state.data.settings });
      }, [state.data, draft]);

      const set = (key, value) => setDraft((previous) => ({ ...(previous ?? {}), [key]: value }));

      const save = useCallback(async () => {
        if (draft === null || saving) return;
        setSaving(true);
        try {
          const result = await apiPost('/settings', draft);
          setToast({ text: `已保存${result.root ? `（${result.root}）` : ''}` });
          setDraft({ ...result.settings });
          setReloadKey((value) => value + 1);
        } catch (error) {
          setToast({ text: `保存失败：${String(error?.message ?? error)}` });
        } finally {
          setSaving(false);
        }
      }, [draft, saving]);

      const pickDirectory = useCallback(async () => {
        // 目录选择是宿主能力：优先用 uiWorkspace.pickDirectory()，拿不到就手填。
        try {
          const uiWorkspace = typeof ctxRef.current?.get === 'function' ? ctxRef.current.get('uiWorkspace') : undefined;
          if (uiWorkspace !== undefined && typeof uiWorkspace.pickDirectory === 'function') {
            const picked = await uiWorkspace.pickDirectory();
            if (typeof picked === 'string' && picked !== '') {
              set('root', picked);
              return;
            }
            if (picked === null) return;
          }
        } catch {
          // 继续走手填
        }
        const current = draft?.root ?? '';
        const typed = typeof window === 'undefined' ? null : window.prompt('输入日记保存目录（留空使用默认 ~/.dsh/dsh-diary）', current);
        if (typed !== null) set('root', typed.trim());
      }, [draft]);

      const value = draft ?? state.data?.settings ?? {};

      return h('div', { className: 'dshd-root', 'data-compact': compact ? '' : undefined },
        h('div', { className: 'dshd-head' },
          h('div', { className: 'dshd-title' },
            h('h1', null, '日记'),
            h('span', { className: 'dshd-sub' }, '上下文检查点、保存位置、检索与子代理策略')),
          h('div', { className: 'dshd-actions' },
            h('button', { type: 'button', className: 'dshd-btn', 'data-primary': '', disabled: saving, onClick: save }, saving ? '保存中…' : '保存'),
            h('button', { type: 'button', className: 'dshd-btn', onClick: () => setReloadKey((n) => n + 1) }, '刷新'))),

        health.loading || !health.data ? null : h('div', { className: 'dshd-stats' },
          h('div', { className: 'dshd-stat' }, h('b', null, String(health.data.entries ?? 0)), h('span', null, '条目')),
          h('div', { className: 'dshd-stat' }, h('b', null, health.data.writable ? '可写' : '不可写'), h('span', null, '目录状态')),
          h('div', { className: 'dshd-stat' }, h('b', null, String(health.data.hidden ?? 0)), h('span', null, '已隐藏'))),

        state.error !== null ? h('p', { className: 'dshd-error' }, state.error) : null,

        h('div', { className: 'dshd-field' },
          h('label', { htmlFor: rootFieldId }, t('editRoot')),
          h('div', { className: 'dshd-row' },
            h('input', {
              id: rootFieldId, className: 'dshd-input', spellCheck: false, autoComplete: 'off',
              value: value.root ?? '',
              placeholder: '留空使用 ~/.dsh/dsh-diary',
              onChange: (event) => set('root', event.target.value),
            }),
            h('button', { type: 'button', className: 'dshd-btn', onClick: pickDirectory }, '选择')),
          h(LibraryLocation, { t, health, retry: () => setReloadKey((n) => n + 1) })),

        h('p', { className: 'dshd-section-title' }, '检查点'),
        h('div', { className: 'dshd-grid2' },
          h('label', { className: 'dshd-check' },
            h('input', { type: 'checkbox', checked: value.bandLow !== false, onChange: (event) => set('bandLow', event.target.checked) }),
            '启用 33% 档'),
          h('label', { className: 'dshd-check' },
            h('input', { type: 'checkbox', checked: value.bandHigh !== false, onChange: (event) => set('bandHigh', event.target.checked) }),
            '启用 67% 档'),
          h('div', { className: 'dshd-field' },
            h('label', null, '33% 阈值'),
            h('input', { className: 'dshd-input', type: 'number', min: 5, max: 95, value: value.lowPct ?? 33, onChange: (event) => set('lowPct', Number(event.target.value)) })),
          h('div', { className: 'dshd-field' },
            h('label', null, '67% 阈值'),
            h('input', { className: 'dshd-input', type: 'number', min: 5, max: 99, value: value.highPct ?? 67, onChange: (event) => set('highPct', Number(event.target.value)) })),
          h('div', { className: 'dshd-field' },
            h('label', null, '回滞（百分点）'),
            h('input', { className: 'dshd-input', type: 'number', min: 0, max: 30, value: value.hysteresisPct ?? 6, onChange: (event) => set('hysteresisPct', Number(event.target.value)) })),
          h('div', { className: 'dshd-field' },
            h('label', null, '两次检查点最小涨幅（百分点）'),
            h('input', { className: 'dshd-input', type: 'number', min: 0, max: 90, value: value.minPctGain ?? 8, onChange: (event) => set('minPctGain', Number(event.target.value)) })),
          h('div', { className: 'dshd-field' },
            h('label', null, '两次检查点最小间隔（分钟）'),
            h('input', { className: 'dshd-input', type: 'number', min: 0, max: 1440, value: Math.round((value.cooldownMs ?? 600000) / 60000), onChange: (event) => set('cooldownMs', Number(event.target.value) * 60000) })),
          h('div', { className: 'dshd-field' },
            h('label', null, '提醒后多久不写就放弃（分钟）'),
            h('input', { className: 'dshd-input', type: 'number', min: 1, max: 1440, value: Math.round((value.pendingTimeoutMs ?? 900000) / 60000), onChange: (event) => set('pendingTimeoutMs', Number(event.target.value) * 60000) })),
          h('div', { className: 'dshd-field' },
            h('label', null, '同一条提醒次数上限'),
            h('input', { className: 'dshd-input', type: 'number', min: 1, max: 10, value: value.remindMaxSteps ?? 2, onChange: (event) => set('remindMaxSteps', Number(event.target.value)) }))),

        h('p', { className: 'dshd-section-title' }, '行为'),
        h('div', { className: 'dshd-grid2' },
          h('label', { className: 'dshd-check' },
            h('input', { type: 'checkbox', checked: value.captureSubagent === true, onChange: (event) => set('captureSubagent', event.target.checked) }),
            '记录子代理会话（路径与主 agent 一致）'),
          h('label', { className: 'dshd-check' },
            h('input', { type: 'checkbox', checked: value.recallOnSessionStart === true, onChange: (event) => set('recallOnSessionStart', event.target.checked) }),
            '新会话开场注入同工作区历史日记'),
          h('label', { className: 'dshd-check' },
            h('input', { type: 'checkbox', checked: value.compactEvenIfDiaryFails !== false, onChange: (event) => set('compactEvenIfDiaryFails', event.target.checked) }),
            '/diary-compact 日记失败时仍压缩'),
          h('div', { className: 'dshd-field' },
            h('label', null, '等日记写成的超时（秒）'),
            h('input', { className: 'dshd-input', type: 'number', min: 5, max: 600, value: Math.round((value.compactWaitMs ?? 90000) / 1000), onChange: (event) => set('compactWaitMs', Number(event.target.value) * 1000) })),
          h('div', { className: 'dshd-field' },
            h('label', null, '列表条数上限'),
            h('input', { className: 'dshd-input', type: 'number', min: 20, max: 5000, value: value.listLimit ?? 200, onChange: (event) => set('listLimit', Number(event.target.value)) })),
          h('div', { className: 'dshd-field' },
            h('label', null, '历史召回条数'),
            h('input', { className: 'dshd-input', type: 'number', min: 1, max: 20, value: value.recallLimit ?? 3, onChange: (event) => set('recallLimit', Number(event.target.value)) }))),

        h('div', { className: 'dshd-row' },
          h('button', {
            type: 'button',
            className: 'dshd-btn',
            onClick: async () => {
              try {
                const result = await apiPost('/reindex', {});
                setToast({ text: `索引已重建：${result.total} 条，清理回收站 ${result.pruned} 个` });
                setReloadKey((value2) => value2 + 1);
              } catch (error) {
                setToast({ text: `重建失败：${String(error?.message ?? error)}` });
              }
            },
          }, '重建索引'),
          h('span', { className: 'dshd-hint' }, t('settingsFile'), ' ',
            h('code', { translate: 'no' }, state.data?.file || '~/.dsh/dsh-diary/settings.json'))),

        toast === null ? null : h('div', { className: 'dshd-toast' },
          h('span', null, toast.text),
          h('button', { type: 'button', className: 'dshd-btn', 'data-ghost': '', onClick: () => setToast(null) }, '关闭')));
    }

    /**
     * 注册 dsh-diary 的 `/` 菜单项。
     *
     * 三行同源：名称固定是 `diary`-系，`/` 后只输前缀就命中。
     * `candidates` 只回「已加载数据」能算出的东西，不在这里发请求。
     */
    function registerSlashSource(ctx, t) {
      // 与 dsh-context 的 ne() 完全同构：apply 里直接 ctx.inject，
      // registerSource 的 disposer 由**注入进来的那个 ctx** 的 effect 管理。
      // 外面不要再包一层 ctx.effect —— 那会让 source 与会话控制器的生命周期脱节。
      ctx.inject(['inputTriggers'], (scope) => {
        const triggers = scope.get('inputTriggers');
        if (triggers === undefined || typeof triggers.registerSource !== 'function') return;

        /** 一条菜单行：图标 + 中文标题 + 中文说明。 */
        const row = (name, label, description) => ({
          name,
          label,
          description,
          icon: (props) => h(DiaryIcon, { size: typeof props?.size === 'number' ? props.size : 14 }),
          section: t('slash.section', '日记'),
        });

        const catalog = () => [
          row('diary', t('slash.write.label', '写一条日记'),
            t('slash.write.desc', '立刻让模型写一条工作日记（做了什么 / 经验 / 踩的坑 / 建议）')),
          row('diary-list', t('slash.list.label', '查看最近日记'),
            t('slash.list.desc', '列出最近的日记条目与文件路径')),
          row('diary-compact', t('slash.compact.label', '先写日记再压缩'),
            t('slash.compact.desc', '先让模型写日记，等这一轮结束再压缩这段上下文')),
        ];

        /** 中文标题也要能搜到：名字前缀或标题包含即可。 */
        const matches = (query, candidate) => {
          const q = String(query ?? '').trim().toLowerCase();
          if (q === '') return true;
          return candidate.name.startsWith(q)
            || String(candidate.label ?? '').toLowerCase().includes(q);
        };

        scope.effect(() => triggers.registerSource({
          trigger: '/',
          name: 'dsh-diary',
          // 分组顺序：命令目录 0 → 日记 1 → 技能 2。
          // 之前写 3 会排在「技能」之后、被 400px 的菜单滚动区挡住。
          order: 1,
          candidates: (session, req) => {
            if (req.position !== 'leading') return Promise.resolve([]);
            return Promise.resolve(catalog().filter((candidate) => matches(req.query, candidate)));
          },
          onPick: (pick) => {
            const name = String(pick?.candidate?.name ?? '');
            if (name === '') return undefined;
            runSlashCommand(pick.session?.sessionId, name);
            return 'handled';
          },
          matchEnter: (session, line) => {
            const text = String(line ?? '').trim();
            const verb = text.replace(/^\//, '').split(/\s+/u)[0] ?? '';
            if (!['diary', 'diary-list', 'diary-compact'].includes(verb)) return Promise.resolve(undefined);
            runSlashCommand(session?.sessionId ?? session?.id, verb);
            return Promise.resolve('handled');
          },
        }), 'dsh-diary: slash source');
      });
    }

    /**
     * 把菜单选择转成一次 Host 调用。
     *
     * 必须把结果告诉用户：`/diary-compact` 在缺少 compaction 服务时，
     * 宿主返回 400 且 error 里写明了原因。原实现只 console.error，
     * 用户看到的是「日记写了但没压缩、也没有任何提示」，无从判断。
     * 现在成功/失败都推一条轻提示。
     */
    async function runSlashCommand(sessionId, command) {
      const body = { sessionId: sessionId ?? '', command };
      try {
        const result = await apiPost('/command', body);
        if (result !== null && result !== undefined && result.ok === false) {
          toastBus.push(`${command} 失败：${result.error ?? '宿主未说明原因'}`);
          return result;
        }
        const text = result?.text;
        if (typeof text === 'string' && text !== '') toastBus.push(text);
        return result;
      } catch (error) {
        const detail = String(error?.message ?? error);
        toastBus.push(`${command} 失败：${detail}`);
        console.error('[dsh-diary] slash command failed', command, error);
        return undefined;
      }
    }

    // ------------------------------------------------------------ 注册入口
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctxRef.current = ctx;
        const slots = (typeof ctx.get === 'function' ? ctx.get('slots') : undefined) || ctx.slots;
        if (slots === undefined || typeof slots.inject !== 'function' || typeof slots.register !== 'function') {
          console.error('[dsh-diary] slots 不可用，界面未注册');
          return;
        }

        try {
          const locale = ctx.get('locale');
          if (locale?.register !== undefined) {
            ctx.effect(() => locale.register(NS, {
              zh: {
                ...dictionary(0),
                'entry.title': '日记',
                'entry.guide': '上下文检查点与工作日记',
                'slash.section': '日记',
                'slash.write.label': '写一条日记',
                'slash.write.desc': '立刻让模型写一条工作日记（做了什么 / 经验 / 踩的坑 / 建议）',
                'slash.list.label': '查看最近日记',
                'slash.list.desc': '列出最近的日记条目与文件路径',
                'slash.compact.label': '先写日记再压缩',
                'slash.compact.desc': '先让模型写日记，等这一轮结束再压缩这段上下文',
              },
              en: {
                ...dictionary(1),
                'entry.title': 'Diary',
                'entry.guide': 'Context checkpoints and work diary',
                'slash.section': 'Diary',
                'slash.write.label': 'Write a diary entry',
                'slash.write.desc': 'Ask the model to write one work diary now (did / learned / pitfalls / advice)',
                'slash.list.label': 'Recent diary entries',
                'slash.list.desc': 'List the most recent entries with their file paths',
                'slash.compact.label': 'Diary, then compact',
                'slash.compact.desc': 'Write a diary entry first, then compact this conversation',
              },
              ja: {
                ...dictionary(2),
                'entry.title': '日記',
                'entry.guide': 'コンテキストのチェックポイントと作業日記',
                'slash.section': '日記',
                'slash.write.label': '日記を書く',
                'slash.write.desc': '作業日記を今すぐ書かせる（やったこと / 学び / つまずき / 提案）',
                'slash.list.label': '最近の日記',
                'slash.list.desc': '最近の日記とファイルパスを一覧する',
                'slash.compact.label': '日記を書いてから圧縮',
                'slash.compact.desc': '先に日記を書かせ、このターンが終わってから会話を圧縮する',
              },
            }), 'dsh-diary: UI locale');
          }
          if (locale?.bind !== undefined) {
            const bound = locale.bind(NS);
            t = (key, fallback) => {
              let value;
              try {
                value = bound(key);
              } catch {
                return fallbackText(key, fallback);
              }
              // 字典缺失时 bind 会把 key 原样返回：此时必须回退到给定的兜底文案。
              return typeof value === 'string' && value !== '' && value !== key ? value : fallbackText(key, fallback);
            };
          }
        } catch {
          // 保留兜底
        }

        // 1) 左侧栏
        ctx.effect(() => slots.inject('sidebar.panellist', () => slots.register({
          name: 'sidebar.panellist',
          id: 'dsh-diary',
          order: 30,
          label: () => t('entry.title', '日记'),
        }, (props) => h(DiaryIcon, { size: typeof props?.size === 'number' ? props.size : 18 }))), 'dsh-diary: panellist');

        ctx.effect(() => slots.inject('main', () => slots.register({
          name: 'main', key: 'dsh-diary', locale: NS,
        }, (props) => h(Panel, { t: props?.t ?? t }))), 'dsh-diary: main panel');

        ctx.effect(() => slots.inject('plugins.bundle.config', () => slots.register({
          name: 'plugins.bundle.config', key: 'dsh-diary', locale: NS,
        }, (props) => props?.view === 'page' ? h(BundleInfo, { t: props.t ?? t }) : null)), 'dsh-diary: bundle info');

        // 2) 右侧栏 tab
        ctx.effect(() => slots.inject('sidebar.right.pane.tab', () => slots.register({
          name: 'sidebar.right.pane.tab', key: 'dsh-diary', locale: NS,
        }, (props) => h(SessionBody, { t: props?.t ?? t, sessionId: props?.sessionId, compact: true }))), 'dsh-diary: rightbar body');

        ctx.inject(['sidebarRightTabs'], (c) => {
          const tabs = c.sidebarRightTabs;
          if (tabs === undefined || typeof tabs.register !== 'function') return;
          try {
            const dispose = tabs.register({
              id: 'dsh-diary',
              kind: 'dsh-diary',
              title: () => t('entry.title', '日记'),
              guide: [{
                order: 40,
                title: () => t('entry.title', '日记'),
                description: () => t('entry.guide', '上下文检查点与工作日记'),
              }],
            });
            c.effect(() => () => {
              try {
                dispose?.();
              } catch {
                // 忽略
              }
            }, 'dsh-diary: rightbar tab type');
          } catch (error) {
            console.error('[dsh-diary] 右侧栏 tab 注册失败', error);
          }
        });

        // 3) 会话视图
        ctx.effect(() => slots.inject('conversation.view', () => slots.register({
          name: 'conversation.view',
          id: 'dsh-diary', locale: NS,
          order: 40,
          label: () => t('entry.title', '日记'),
        }, (props) => h(SessionBody, { t: props?.t ?? t, sessionId: props?.sessionId, compact: false }))), 'dsh-diary: conversation view');

        // 4) 设置页
        ctx.effect(() => slots.inject('settings.section', () => slots.register({
          name: 'settings.section',
          id: 'dsh-diary', locale: NS,
          order: 60,
          label: () => t('entry.title', '日记'),
        }, (props) => h(Settings, { t: props?.t ?? t, compact: false }))), 'dsh-diary: settings section');

        // 5) `/` 菜单：自行注册一个 slash source（与 dsh-context 的 `/上下文` 同一做法）。
        //    不用 ctx.commandUi —— 它不是公开契约；也正因为绕开了命令目录，
        //    图标、中文标题与说明完全由本插件给出。
        registerSlashSource(ctx, t);
      },
    };
  },
});
