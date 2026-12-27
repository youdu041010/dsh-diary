// node --test tests/compact.test.mjs
// All files and settings are synthetic. No running DSH instance or network required.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

test('diary-compact waits for the write and idle boundary', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-compact-'));
  const env = { ...process.env };
  const timer = setInterval(() => {}, 1000);
  t.after(() => {
    clearInterval(timer);
    for (const key of ['HOME', 'USERPROFILE', 'DSH_HOME']) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.env.HOME = process.env.USERPROFILE = dir;
  process.env.DSH_HOME = path.join(dir, '.dsh');
  assert.equal(os.homedir(), dir);
  const settings = path.join(dir, '.dsh', 'dsh-diary', 'settings.json');
  const root = path.join(dir, 'entries');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.mkdirSync(root);
  const configure = allow => fs.writeFileSync(settings, JSON.stringify({
    root, compactIdleWaitMs: 1000, compactWaitMs: 5000, compactEvenIfDiaryFails: allow,
  }));
  configure(false);
  const pkg = process.env.DIARY_TEST_ROOT
    ? pathToFileURL(path.resolve(process.env.DIARY_TEST_ROOT) + path.sep)
    : new URL('../', import.meta.url);
  const { readSettings } = await import(new URL('lib/config.js', pkg));
  assert.equal(readSettings().root, root);
  assert.equal(readSettings().settings.compactIdleWaitMs, 1000);
  const { apply } = await import(new URL('index.js', pkg));
  const tools = new Map(), routes = new Map();
  let current, compact, calls = 0;
  const ctx = {
    logger: { info() {}, warn() {} },
    agents: { get: id => id === current?.session.id ? current : undefined },
    workingDirectory: { get: () => dir },
    get(key) { return key === 'compaction' ? { compactNow: compact } : this[key]; },
    inject(_deps, cb) { cb(this); }, effect(fn) { fn(); }, on() {}, provide() {},
    tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name); } },
    systemPrompt: { section() { return () => {}; } },
    connection: { fetch: { register(route) { routes.set(route.path, route); return () => {}; } } },
  };
  apply(ctx);
  const route = routes.get('/api/dsh-diary/command');
  const invoke = async (id, overrides = {}) => {
    let write;
    const agent = current = {
      session: { id, header: { cwd: dir }, seq: 0, eventAt() {}, requestContext() {} },
      options: { provider: 'test', model: 'mock' },
      followup() {
        write = Promise.resolve(tools.get('diary_write').execute({
          title: 'Fixture', did: 'Synthetic task', learned: 'Test', pitfalls: 'none',
          advice: 'none', tags: [], files: [],
        }, { agent }));
      },
      whenIdle: () => write,
      runMaintenance: job => job(new AbortController().signal),
      ...overrides,
    };
    const res = await route.fetch(new Request('http://localhost/api/dsh-diary/command', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: id, command: 'diary-compact' }),
    }));
    return [res.status, await res.json()];
  };
  let idle = false;
  compact = async (agent, signal) => {
    calls++;
    assert.equal(agent, current);
    assert(signal instanceof AbortSignal && !signal.aborted);
    assert.equal(idle, true);
    assert(fs.existsSync(path.join(root, 'index.jsonl')));
    return { shadowedSeqs: [1, 2], shadowedTokenCount: 123 };
  };
  const [ok, body] = await invoke('normal', { async whenIdle() {
    await new Promise(resolve => setTimeout(resolve, 15));
    idle = true;
  } });
  assert.equal(ok, 200);
  assert.match(body.text, /已压缩 2 项/);
  assert.equal(calls, 1);
  const [busy] = await invoke('busy', { whenIdle: () => new Promise(() => {}) });
  assert.equal(busy, 409);
  assert.equal(calls, 1);
  compact = async (agent, signal) => {
    calls++;
    assert.equal(agent.session, current.session);
    assert.equal(await agent.runMaintenance(async s => s), signal);
    return null;
  };
  assert.equal((await invoke('legacy', { whenIdle: undefined, runMaintenance: undefined }))[0], 200);
  assert.equal(calls, 2);
  assert.equal((await invoke('failed', { followup() {} }))[0], 400);
  assert.equal(calls, 2);
  configure(true);
  compact = async () => { calls++; return null; };
  const [allowed, warning] = await invoke('continue', { followup() {} });
  assert.equal(allowed, 200);
  assert.match(warning.text, /日记未写成/);
  assert.equal(calls, 3);
});
