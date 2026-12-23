const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function createMockCircuitEnv() {
  const listeners = [];
  const posted = [];
  const eventsLog = [];
  let idSeq = 100;

  class HashSet {
    constructor(items = []) { this.items = [...items]; }
    add(x) { if (!this.items.includes(x)) this.items.push(x); }
    remove(x) { this.items = this.items.filter((i) => i !== x); }
    forEach(fn) { this.items.forEach(fn); }
    toArray() { return [...this.items]; }
  }

  class MockMap {
    constructor(init = {}) { this.map = new Map(Object.entries(init)); }
    put(k, v) { this.map.set(k, v); }
    forEach(fn) { this.map.forEach((v, k) => fn(v, k)); }
  }

  function makeTerminal(id, name, spid, bbid) {
    return {
      id: () => id,
      name: () => name,
      spid: () => spid || name,
      bbid: () => bbid || name,
    };
  }

  function makeDevice({ id, name, typeId, typeName, x = 0, y = 0, rotation = 0, terminals = [], props = {}, code = '' }) {
    let _name = name;
    let _pos = { x, y };
    let _rot = rotation;
    let _code = code;
    const _props = new MockMap(props);
    const _sub = { terminals: new HashSet(terminals) };
    const dev = {
      id: () => id,
      name: () => _name,
      setName(n) { _name = n; },
      properties: _props,
      setProperty(k, v) { _props.put(k, { id: k, name: k, value: v }); },
      getDescription: () => ({ device: { id: typeId, name: typeName } }),
      getBaseName: () => _name,
      getSubdevice: () => _sub,
      getTerminalName: (t) => t.name(),
      breadboard: () => ({
        position(next) { if (next) _pos = { ...next }; return _pos; },
        rotate(next) { if (typeof next === 'number') _rot = next; return _rot; },
      }),
      getCode: () => _code,
      setCode(c) { _code = c; },
      removed: false,
      remove() {
        this.removed = true;
        circuit.devices.remove(this);
      },
    };
    return dev;
  }

  const ledTerms = [makeTerminal('t-led-a', 'Anode', 'a'), makeTerminal('t-led-c', 'Cathode', 'c')];
  const resTerms = [makeTerminal('t-res-1', 'Terminal 1', '1'), makeTerminal('t-res-2', 'Terminal 2', '2')];

  const led = makeDevice({
    id: 'dev-1',
    name: 'LED1',
    typeId: '17916',
    typeName: 'LED',
    x: 10,
    y: 20,
    terminals: ledTerms,
    props: { color: { id: 'color', name: 'color', value: 'red' } },
  });
  const res = makeDevice({
    id: 'dev-2',
    name: 'R1',
    typeId: '16511',
    typeName: 'Resistor',
    x: 40,
    y: 20,
    terminals: resTerms,
    props: { resistance: { id: 'resistance', name: 'resistance', value: '220' } },
  });

  const circuit = {
    devices: new HashSet([led, res]),
    wires: new HashSet([]),
    getDeviceById(id) { return this.devices.toArray().find((d) => d.id() === id) || null; },
    findElementByName(name) { return this.devices.toArray().find((d) => d.name() === name) || null; },
    addDevice(desc, props) {
      const id = `dev-${++idSeq}`;
      const dev = makeDevice({
        id,
        name: `${desc.device.base}${idSeq}`,
        typeId: desc.device.id,
        typeName: desc.device.name,
        terminals: [makeTerminal(`${id}-t1`, 'Terminal 1'), makeTerminal(`${id}-t2`, 'Terminal 2')],
        props: props || {},
      });
      this.devices.add(dev);
      return dev;
    },
    removeDevice(dev) { dev.remove(); },
    getJSON() {
      return JSON.stringify({
        devices: this.devices.toArray().map((d) => ({ id: d.id(), name: d.name() })),
        wires: this.wires.toArray().map((w) => ({ id: w.id(), color: w.color() })),
      });
    },
  };

  const simButton = {
    clicks: 0,
    click() { this.clicks++; },
  };

  const context = vm.createContext({
    crypto: require('node:crypto'),
    location: { href: 'https://www.tinkercad.com/things/test-circuit/editel' },
    document: {
      title: 'Test Circuit - Tinkercad',
      querySelector(sel) {
        if (sel.includes('SIMULATION_ID')) return simButton;
        return null;
      },
    },
    addEventListener(type, fn) {
      if (type === 'message') listeners.push(fn);
    },
    postMessage(data) {
      posted.push(data);
    },
    setTimeout,
    clearTimeout,
  });
  context.window = context;

  vm.runInContext(fs.readFileSync(require.resolve('../extension/circuits-bridge.js'), 'utf8'), context);

  // Now simulate Tinkercad loading Circuits bundle after document_start.
  const stateMachine = {
    handle(evt) {
      eventsLog.push(evt);
      if (evt === 'SIM_START') editor.running = true;
      if (evt === 'SIM_STOP') editor.running = false;
    },
  };
  const editor = { running: false };
  const root = {
    circuit,
    deviceLib: {
      getPackagedDeviceDescription(id) {
        if (id === 16511) return { device: { id: '16511', name: 'Resistor', base: 'R' } };
        if (id === 17916) return { device: { id: '17916', name: 'LED', base: 'LED' } };
        return null;
      },
    },
  };

  context.Circuits = {
    GuiEvents: { SIMULATOR_START: 'SIM_START', SIMULATOR_STOP: 'SIM_STOP' },
    localText: {
      _components: {
        16511: { name: 'Резистор', description: 'Обмежує струм' },
        17916: { name: 'Світлодіод' },
      },
    },
    DesignRoot: function DesignRoot() { return root; },
    CircuitEditor: function CircuitEditor() { return editor; },
    CircuitEditorApp: function CircuitEditorApp() {
      this.root = new context.Circuits.DesignRoot();
      this.stateMachine = stateMachine;
      this.circuitEditor = new context.Circuits.CircuitEditor();
    },
    BendableWireData: function BendableWireData(_root, begin, end, opts = {}) {
      const id = `wire-${++idSeq}`;
      this.id = () => id;
      this.begin = () => begin;
      this.end = () => end;
      this.color = () => opts.color || 'green';
      this.insert = () => opts.insert ?? null;
      this.updateNets = () => {};
      this.remove = () => circuit.wires.remove(this);
    },
  };

  // Instantiate app (triggers proxy capture).
  new context.Circuits.CircuitEditorApp();

  const vmWindow = vm.runInContext('window', context);

  function send(command, params = {}) {
    posted.length = 0;
    const id = `req-${++idSeq}`;
    for (const fn of listeners) {
      fn({
        source: vmWindow,
        data: { source: 'matas-circuits-mcp-relay', id, command, params },
      });
    }
    assert.equal(posted.length, 1);
    return posted[0];
  }

  return { send, circuit, root, editor, eventsLog, simButton };
}

test('bridge status, summary, device details, and catalog search', () => {
  const { send } = createMockCircuitEnv();

  const status = send('status');
  assert.equal(status.ok, true);
  assert.equal(status.result.ready, true);
  assert.equal(status.result.deviceCount, 2);
  assert.equal(status.result.wireCount, 0);
  assert.equal(status.result.simulating, false);

  const summary = send('get_summary');
  assert.equal(summary.ok, true);
  assert.equal(summary.result.devices.length, 2);
  assert.equal(summary.result.devices[0].name, 'LED1');

  const device = send('get_device', { device: 'R1' });
  assert.equal(device.ok, true);
  assert.equal(device.result.id, 'dev-2');
  assert.equal(device.result.terminals.length, 2);

  const catalog = send('list_catalog', { query: 'рез' });
  assert.equal(catalog.ok, true);
  assert.equal(catalog.result.count, 1);
  assert.equal(catalog.result.items[0].id, '16511');
});

test('bridge adds, updates, wires, and removes components', () => {
  const { send } = createMockCircuitEnv();

  const added = send('add_component', {
    deviceId: '16511',
    name: 'R_test',
    x: 100,
    y: 50,
    rotation: 90,
    properties: { resistance: { id: 'resistance', name: 'resistance', value: '1000' } },
  });
  assert.equal(added.ok, true);
  assert.equal(added.result.name, 'R_test');
  assert.deepEqual({ ...added.result.position }, { x: 100, y: 50, rotation: 90 });

  const updated = send('update_component', {
    device: 'R_test',
    x: 120,
    rotation: 180,
    name: 'R_moved',
    properties: { resistance: '470' },
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.result.name, 'R_moved');
  assert.deepEqual({ ...updated.result.position }, { x: 120, y: 50, rotation: 180 });
  assert.equal(updated.result.properties.resistance.value, '470');

  const wire = send('add_wire', {
    from: { device: 'LED1', terminal: 'Anode' },
    to: { device: 'R1', terminal: 'Terminal 1' },
    color: 'red',
  });
  assert.equal(wire.ok, true);
  assert.equal(wire.result.color, 'red');
  assert.equal(wire.result.from.deviceName, 'LED1');
  assert.equal(wire.result.to.deviceName, 'R1');

  const rmWire = send('remove_wire', { wireId: wire.result.id });
  assert.equal(rmWire.ok, true);
  assert.equal(rmWire.result.removed, true);

  const rmDev = send('remove_component', { device: 'R_moved' });
  assert.equal(rmDev.ok, true);
  assert.equal(rmDev.result.removed, true);

  const exported = send('export_json');
  assert.equal(exported.ok, true);
  assert.equal(JSON.parse(exported.result.json).devices.length, 2);
});

test('bridge controls simulation and handles errors cleanly', () => {
  const { send, eventsLog } = createMockCircuitEnv();

  const start = send('simulation', { action: 'start' });
  assert.equal(start.ok, true);
  assert.equal(start.result.method, 'stateMachine');
  assert.equal(start.result.simulating, true);

  const stop = send('simulation', { action: 'stop' });
  assert.equal(stop.ok, true);
  assert.equal(stop.result.simulating, false);
  assert.deepEqual(eventsLog, ['SIM_START', 'SIM_STOP']);

  const unknown = send('nope');
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /Unknown bridge command/);

  const missing = send('get_device', { device: 'NO_SUCH_DEVICE' });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /Device not found/);
});

test('bridge captures Circuits app even when localize.js already watches window.Circuits', () => {
  const listeners = [];
  const posted = [];
  class XMLHttpRequest { readyState = 4; status = 200; }
  const context = vm.createContext({
    XMLHttpRequest,
    URL,
    Response,
    Headers,
    location: { href: 'https://www.tinkercad.com/things/combo/editel' },
    document: { title: 'Combo', querySelector: () => null },
    addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
    postMessage(data) { posted.push(data); },
    setTimeout,
    clearTimeout,
  });
  context.window = context;

  // Load in exact manifest order: uk.js, localize.js, circuits-bridge.js
  for (const file of ['uk.js', 'localize.js', 'circuits-bridge.js']) {
    vm.runInContext(fs.readFileSync(require.resolve('../extension/' + file), 'utf8'), context);
  }

  const fakeCircuit = { devices: [], wires: [] };
  context.Circuits = {};
  context.Circuits.localText = function (k) { return this.localText[k] || k; };
  context.Circuits.localText.Code = 'Code';
  context.Circuits.DesignRoot = function () { this.circuit = fakeCircuit; };
  context.Circuits.CircuitEditorApp = function () { this.root = new context.Circuits.DesignRoot(); };
  new context.Circuits.CircuitEditorApp();

  // Both localization AND bridge capture must work!
  assert.equal(context.Circuits.localText('Code'), 'Код');
  const vmWindow = vm.runInContext('window', context);
  listeners[0]({ source: vmWindow, data: { source: 'matas-circuits-mcp-relay', id: 'combo-1', command: 'status', params: {} } });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].ok, true);
  assert.equal(posted[0].result.ready, true);
});

test('real editor IDs, duplicate names, property setter and circuit serialization', () => {
  const {send, circuit} = createMockCircuitEnv();
  const [led, resistor] = circuit.devices.toArray();
  led.setName('1');
  resistor.setName('1');
  resistor.versions_id = 'version-id';
  assert.match(send('remove_component', {device: '1'}).error, /Ambiguous/);
  assert.equal(send('get_summary').result.devices[1].id, 'version-id');
  const calls = [];
  resistor.setProperty = function (name, show, value, prefix) {
    calls.push([name, show, value, prefix]);
  };
  const updated = send('update_component', {device: 'version-id', properties: {resistance: 330}});
  assert.equal(updated.ok, true);
  assert.deepEqual(calls, [['resistance', null, 330, undefined]]);
  circuit.getJSON = () => { throw new Error('Circular reference'); };
  circuit.jsonify = () => ({devices: {'version-id': {name: '1'}}});
  assert.deepEqual(JSON.parse(send('export_json').result.json), circuit.jsonify());
});

test('MCP edits are recorded, published once, and cancelled on failure', () => {
  const {send, root} = createMockCircuitEnv();
  const log = [];
  root.rec = () => log.push('start');
  root.stopRec = () => log.push('publish');
  root.cancelRec = () => log.push('cancel');
  send('status');
  assert.equal(send('add_component', {deviceId:'16511'}).ok, true);
  assert.equal(send('remove_component', {device:'missing'}).ok, false);
  root.recordDepth = 1;
  assert.equal(send('remove_component', {device:'R1'}).ok, false);
  assert.deepEqual(log, ['start', 'publish', 'start', 'cancel']);
});

test('program discovery, board selection and stale-write protection', () => {
  const {send, circuit} = createMockCircuitEnv();
  const [a,b] = circuit.devices.toArray();
  a.getCodeId = () => 995;
  a.setCode('blink();//BLOCK_CODE_XML:<xml/>');
  const program = send('get_blocks').result;
  assert.equal(program.xml, '<xml/>');
  assert.equal(program.code, 'blink();');
  assert.equal(send('status').result.boards[0].id, program.device);
  a.setCode('changed();');
  assert.match(send('edit_blocks', {revision: program.revision, xml: '<xml/>'}).error, /changed/);
  assert.equal(send('get_blocks').result.xml, null);
  b.getCodeId = () => 995;
  assert.equal(send('get_blocks').ok, false);
  assert.equal(send('get_blocks', {device: program.device}).result.code, 'changed();');
});
