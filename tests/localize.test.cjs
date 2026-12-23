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

test('Circuits translates properties and terminals without renaming circuit keys', () => {
  const p = page();
  p.Circuits = {};
  p.Circuits.localText = function(key) { return this.localText[key]; };
  const t = p.Circuits.localText;
  t._components = {
    sensorSoilMoistureid: {name: 'Soil Moisture Sensor'},
    17916: {name: 'LED', properties: {color: {name: 'color', list: {Red: 'Red'}}}},
    330000: {name: 'Hobby Gearmotor'}
  };
  t._terminals = {Cathode: 'Cathode', 'Input 1A': 'Input 1A', GND: 'GND'};
  assert.equal(t._components.sensorSoilMoistureid.name, 'Датчик вологості ґрунту');
  assert.equal(t._components[330000].name, 'Мотор-редуктор');
  assert.deepEqual(t._components[17916].properties.color, {name:'Колір', list:{Red:'Червоний'}});
  assert.deepEqual(t._terminals, {Cathode:'Катод', 'Input 1A':'Вхід 1A', GND:'GND'});
});

test('Blockly and nested dictionaries survive language changes', () => {
  const p = page();
  p.Circuits = {};
  p.Circuits.localText = function(){};
  const t = p.Circuits.localText;
  t._components = {16511:{name:'Resistor'}};
  p.Blockly = {Msg:{NEW_VARIABLE:'Create variable...', LOGIC_OPERATION_AND:'and'}};
  t.loadLanguage = function() {
    this._components[16511].name = 'Resistance';
    p.Blockly.Msg.LOGIC_OPERATION_AND = 'et';
  };
  t.loadLanguage();
  assert.equal(t._components[16511].name, 'Резистор');
  assert.equal(p.Blockly.Msg.LOGIC_OPERATION_AND, 'і');
  assert.equal(p.Blockly.Msg.NEW_VARIABLE, 'Створити змінну…');
});

test('all Circuits block sockets, shortcuts and markup stay in original order', () => {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(require.resolve('../extension/uk.js'), 'utf8'), context);
  const {circuits} = context.__matasUkCatalog;
  const slots = s => s.match(/%\d+|<[^>]+>/g);
  for (const [key, value] of Object.entries(circuits)) assert.deepEqual(slots(value), slots(key), key);
  assert.match(circuits['rotate servo on pin %1 to %2 degrees'], /сервопривод/);
});

test('3D grouping shortcuts, selection counts and settings use the editor dictionary', async () => {
  const p = page();
  const key = 'union group <shortcut>ctrl + g</shortcut>';
  const count = 'only the selected {count} shapes.';
  const original = {
    [key]: 'Union Group <shortcut>Ctrl + G</shortcut>', shapes: 'Shapes',
    [count]: 'Only the selected {{count}} shapes.', 'workspace settings': 'Workspace settings',
    'extrude sketch': 'Extrude sketch', 'reference image': 'Reference Image',
    'x-workplane_lable_margin_x': 37.7, '@@locale': 'en'
  };
  const response = await p.fetch('https://editor.tinkercad.com/assets_v2_x/js/locales/en/editor.json', JSON.stringify(original));
  const d = await response.json();
  assert.equal(d[key], 'Об’єднати фігури <shortcut>Ctrl + G</shortcut>');
  assert.equal(d.shapes + '(2)', 'Фігури(2)');
  assert.equal(d[count].replace('{{count}}', '12'), 'Лише вибрані фігури (12).');
  assert.equal(d['workspace settings'], 'Налаштування робочої області');
  assert.equal(d['extrude sketch'], 'Витягнути ескіз');
  assert.equal(d['reference image'], 'Опорне зображення');
  assert.equal(d['x-workplane_lable_margin_x'], 37.7);
  assert.equal(d['@@locale'], 'en');
});

test('editor commands preserve shortcut elements and key combinations', () => {
  const p = vm.createContext({});
  vm.runInContext(fs.readFileSync(require.resolve('../extension/uk.js'), 'utf8'), p);
  const {editor} = p.__matasUkCatalog;
  const shortcuts = text => text.toLowerCase().match(/<shortcut>.*?<\/shortcut>/g);
  for (const [key, value] of Object.entries(editor)) {
    if (key.includes('<shortcut>')) assert.deepEqual(shortcuts(value), shortcuts(key), key);
  }
});

test('3D literal labels work for initial and dynamically mounted tooltips', async () => {
  const p = page();
  let notify;
  function control(selector, value, aria) {
    const text = {data:value};
    return {
      text, aria, nodeType:1,
      matches: selectors => selectors.includes(selector),
      getAttribute() { return this.aria; },
      setAttribute(name, label) { this.aria = label; }
    };
  }
  const sketch = control('#sidebar-item-sketch1', '', 'Extrude sketch');
  const spin = control('#sidebar-item-sketchRevolve1', '', 'Revolve sketch');
  p.NodeFilter = {SHOW_TEXT:4};
  p.MutationObserver = class {
    constructor(callback) { notify = callback; }
    observe() {}
  };
  p.document = {
    querySelectorAll: selector => [sketch,spin].filter(el => el.matches(selector)),
    createTreeWalker: el => { const nodes = [el.text]; return {nextNode: () => nodes.pop()}; }
  };
  await p.fetch('https://editor.tinkercad.com/js/locales/en/editor.json','{}');
  assert.equal(sketch.aria, 'Витягнути ескіз');
  assert.equal(spin.aria, 'Обернути ескіз');
  const tip = control('.base-tooltip-theme .base-message-container', ' Scribble ');
  const title = control('.design-title', 'Scribble');
  notify([{target:{},addedNodes:[tip,title]}]);
  assert.equal(tip.text.data, ' Малюнок від руки ');
  assert.equal(title.text.data, 'Scribble');
});
