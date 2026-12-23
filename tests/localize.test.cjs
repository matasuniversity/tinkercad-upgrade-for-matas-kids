const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function page() {
  class XMLHttpRequest {
    readyState = 4;
    status = 200;
    get response() { return this.data; }
    get responseText() { return this.data; }
  }
  const context = vm.createContext({ XMLHttpRequest, URL, Response, Headers });
  context.window = context;
  context.fetch = async (url, body) => Object.defineProperty(new Response(body), 'url', { value: url });
  for (const file of require('../extension/manifest.json').content_scripts[0].js) {
    vm.runInContext(fs.readFileSync(require.resolve('../extension/' + file), 'utf8'), context);
  }
  return context;
}

test('site text, including Angular prefix and unknown strings', () => {
  const xhr = new (page().XMLHttpRequest)();
  xhr.responseURL = 'https://www.tinkercad.com/assets/i18n/pt-BR.json?v=1';
  const prefix = ")]}',\n";
  xhr.data = prefix + JSON.stringify({ 'home.title': 'Original', project: 'Code' });
  assert.ok(xhr.responseText.startsWith(prefix));
  assert.match(xhr.response, /Усе починається/);
  assert.equal(JSON.parse(xhr.response.slice(prefix.length)).project, 'Code');
  xhr.data = 'broken';
  assert.equal(xhr.response, 'broken');
});

test('editor supports JSON XHR and fetch, preserving metadata', async () => {
  const p = page();
  const xhr = new p.XMLHttpRequest();
  xhr.responseURL = 'https://editor.tinkercad.com/assets_v2_any/js/locales/ru/editor.json';
  xhr.data = { workplane: 'Plane', '@@locale': 'ru', ruler: 2 };
  const result = await p.fetch(xhr.responseURL, JSON.stringify(xhr.data));
  assert.equal(result.url, xhr.responseURL);
  assert.deepEqual(await result.json(), { workplane: 'Робоча площина', '@@locale': 'ru', ruler: 2 });
  assert.equal(xhr.response.workplane, 'Робоча площина');
  assert.equal(xhr.response, xhr.response);
});

test('project data, third-party responses and errors pass through', async () => {
  const p = page();
  const data = '{"workplane":"Box","home.title":"Code"}';
  for (const url of ['https://www.tinkercad.com/api/designs/1', 'https://example.org/assets/i18n/en.json']) {
    assert.equal(await (await p.fetch(url, data)).text(), data);
  }
  const xhr = new p.XMLHttpRequest();
  xhr.responseURL = 'https://www.tinkercad.com/assets/i18n/en.json';
  xhr.data = data;
  xhr.status = 404;
  assert.equal(xhr.responseText, data);
});

test('Circuits callable, direct labels, late language changes and component names', () => {
  const p = page();
  p.Circuits = {};
  p.Circuits.localText = function(key) { return this.localText[key] || key; };
  const app = p.Circuits;
  app.localText.Code = 'Code';
  assert.equal(app.localText('Code'), 'Код');
  app.localText.Code = 'Código';
  assert.equal(app.localText.Code, 'Код');
  app.localText._components = {16511: {name: 'Resistor', other: 'R1'}};
  assert.deepEqual(app.localText('_components')[16511], {name: 'Резистор', other: 'R1'});
  assert.equal(app.localText('Custom'), 'Custom');
});
