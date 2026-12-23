const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

test('worker targets only the ready Circuits document and respects explicit tab IDs', async () => {
  const calls = [];
  let bothReady = false;
  const event = {addListener() {}};
  const url = 'https://www.tinkercad.com/';
  const tabs = {
    onUpdated: event,
    query: async () => [{id: 1, active: true}, {id: 2}],
    sendMessage: async (id, {command}, {documentId}) => {
      calls.push([id, documentId, command]);
      return {ok: true, result: {ready: documentId === 'editor' || (bothReady && documentId === 'dashboard')}};
    },
  };
  let socket;
  class WebSocket {
    constructor() { socket = this; }
    addEventListener(name, fn) { this[name] = fn; }
    send(data) { this.last = JSON.parse(data); }
  }
  vm.runInNewContext(fs.readFileSync(require.resolve('../extension/background.js'), 'utf8'), {
    WebSocket,
    chrome: {
      tabs, alarms: {onAlarm: event, create() {}},
      runtime: {onStartup: event, onInstalled: event},
      webNavigation: {getAllFrames: async ({tabId}) => tabId === 1
        ? [{url, documentId: 'dashboard'}]
        : [{url, documentId: 'outer'}, {url, documentId: 'editor'}]},
    },
  });
  const run = params => socket.message({data: JSON.stringify({id: 'x', command: 'add_wire', params})});
  await run({});
  assert.deepEqual(calls.filter(c => c[2] === 'add_wire'), [[2, 'editor', 'add_wire']]);
  await run({tabId: 1});
  assert.equal(socket.last.ok, false);
  bothReady = true;
  await socket.message({data: JSON.stringify({id: 'list', command: 'list_projects'})});
  assert.deepEqual(socket.last.result.projects.map(p => p.tabId), [1,2]);
  assert.equal(calls.filter(c => c[2] === 'add_wire').length, 1);
});

test('test worker reloads only after another local deployment', async t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'matas-'));
  t.after(() => fs.rmSync(dir, {recursive: true}));
  fs.copyFileSync(require.resolve('../extension/manifest.json'), path.join(dir, 'manifest.json'));
  const deploy = () => execFileSync(process.execPath, [require.resolve('../tools/deploy-dev.cjs'), dir]);
  deploy();
  const read = () => fs.readFileSync(path.join(dir, 'dev-worker.js'), 'utf8');
  let tick, reloads = 0;
  vm.runInNewContext(read(), {
    importScripts() {},
    setInterval(fn) { tick = fn; },
    fetch: async () => ({ok: true, text: read}),
    chrome: {
      alarms: {onAlarm: {addListener() {}}},
      runtime: {getURL: name => name, reload() { reloads++; }},
    },
  });
  await tick();
  assert.equal(reloads, 0);
  deploy();
  await tick();
  assert.equal(reloads, 1);
});
