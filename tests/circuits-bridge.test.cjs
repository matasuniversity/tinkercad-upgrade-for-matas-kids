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

  function makeTerminal(id, name, spid, bbid, x, y) {
    return {
      id: () => id,
      name: () => name,
      spid: () => spid || name,
      bbid: () => bbid || name,
      ...(typeof x === 'number' ? { x, y } : {}),
    };
  }

  function makeDevice({ id, name, typeId, typeName, x = 0, y = 0, rotation = 0, width = 10, height = 30, terminals = [], props = {}, code = '' }) {
    let _name = name;
    let _pos = { x, y };
    let _rot = rotation;
    let _code = code;
    const _props = new MockMap(props);
    // Terminal coordinates follow the device, like Tinkercad's terminal positions do.
    for (const t of terminals) {
      const rx = (typeof t.x === 'number' ? t.x : x) - x;
      const ry = (typeof t.y === 'number' ? t.y : y) - y;
      Object.defineProperty(t, 'x', { get: () => _pos.x + rx, enumerable: true, configurable: true });
      Object.defineProperty(t, 'y', { get: () => _pos.y + ry, enumerable: true, configurable: true });
    }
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
        getBoundingBox: () => ({ x: _pos.x, y: _pos.y, width, height }),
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

  const ledTerms = [makeTerminal('t-led-a', 'Anode', 'a', undefined, 15, 20), makeTerminal('t-led-c', 'Cathode', 'c', undefined, 15, 50)];
  const resTerms = [makeTerminal('t-res-1', 'Terminal 1', '1', undefined, 45, 20), makeTerminal('t-res-2', 'Terminal 2', '2', undefined, 45, 50)];

  const led = makeDevice({
    id: 'dev-1',
    name: 'LED1',
    typeId: '17916',
    typeName: 'LED',
    x: 10,
    y: 20,
    width: 10,
    height: 30,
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
    width: 10,
    height: 30,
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

  vm.runInContext(fs.readFileSync(require.resolve('../extension/routing.js'), 'utf8'), context);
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
      let color = opts.color || 'green';
      class MockPoint {
        constructor(x, y) { this.x = x; this.y = y; }
        endpoint() { return new MockPoint(this.x, this.y); }
      }
      class TerminalPoint {
        constructor(terminal) { this.terminal = terminal; }
        endpoint() { return new MockPoint(this.terminal.x, this.terminal.y); }
        isStartOffset() { return false; }
        isEndOffset() { return false; }
      }
      this.id = () => id;
      this.begin = () => begin;
      this.end = () => end;
      this.color = (value) => { if (value !== undefined) color = value; return color; };
      this.insert = () => opts.insert ?? null;
      this.objects = {
        items: [new TerminalPoint(begin), new TerminalPoint(end)],
        size() { return this.items.length; },
        get(i) { return this.items[i]; },
        remove(i) { this.items.splice(i, 1); },
        insert(i, item) { this.items.splice(i, 0, item); },
      };
      this.addPoint = (point, index) => { this.objects.insert(index, new MockPoint(point.x, point.y)); };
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

  return { send, circuit, root, editor, eventsLog, simButton, makeDevice, makeTerminal };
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
  for (const file of ['uk.js', 'localize.js', 'routing.js', 'circuits-bridge.js']) {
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
  assert.equal(program.mode, 'blocks');
  assert.equal(program.xml, '<xml/>');
  assert.equal(program.code, 'blink();');
  assert.equal(send('status').result.boards[0].id, program.device);
  a.setCode('changed();');
  assert.match(send('edit_blocks', {revision: program.revision, xml: '<xml/>'}).error, /changed/);
  assert.equal(send('get_blocks').result.xml, null);
  assert.equal(send('get_blocks').result.mode, 'text');
  b.getCodeId = () => 995;
  assert.equal(send('get_blocks').ok, false);
  assert.equal(send('get_blocks', {device: program.device}).result.code, 'changed();');
});

test('update_component writes code through the Circuits text editor in Text mode', () => {
  const { send, circuit, editor } = createMockCircuitEnv();
  const [a] = circuit.devices.toArray();
  a.getCodeId = () => 995;
  a.setCode('old();//BLOCK_CODE_XML:<xml/>');
  const calls = [];
  const textEditor = {
    activeDevice: null,
    setCode(code) { calls.push(['setCode', code]); a.setCode(code); },
  };
  const panel = {
    textEditor,
    modeEnum: { NONE: 'None', BLOCKS: 'Blocks', TEXT: 'Text' },
    mode: 'Blocks',
    switchProgrammableComponent(dev) { textEditor.activeDevice = dev; calls.push(['select', dev.name()]); },
    setMode(mode) { panel.mode = mode; calls.push(['mode', mode]); },
  };
  editor.codePanel = panel;

  const program = 'void loop() { digitalWrite(13, HIGH); }';
  const updated = send('update_component', { device: 'dev-1', code: program });
  assert.equal(updated.ok, true, updated.error);
  assert.equal(updated.result.code, program);
  assert.deepEqual(calls, [['select', 'LED1'], ['setCode', program], ['mode', 'Text']]);

  // A running simulation blocks code edits and leaves the program untouched.
  editor.running = true;
  const blocked = send('update_component', { device: 'dev-1', code: 'changed();' });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /Stop simulation before editing code/);
  assert.equal(send('get_device', { device: 'dev-1' }).result.code, program);
});

function addMcu(env, extraTerms = []) {
  const terms = [
    env.makeTerminal('m-5v', '5V', '5v', '5v', 105, 20),
    env.makeTerminal('m-gnd', 'GND', 'gnd', 'gnd', 110, 20),
    env.makeTerminal('m-33v', '3.3V', '33v', '33v', 115, 20),
    env.makeTerminal('m-a0', 'A0', 'a0', 'a0', 120, 20),
    env.makeTerminal('m-sda', 'SDA', 'sda', 'sda', 125, 20),
    env.makeTerminal('m-d13', 'D13', '13', '13', 128, 20),
    ...extraTerms,
  ];
  const mcu = env.makeDevice({
    id: 'dev-mcu', name: 'MCU1', typeId: '1', typeName: 'Board',
    x: 100, y: 20, width: 30, height: 30, terminals: terms,
  });
  env.circuit.devices.add(mcu);
  return mcu;
}

function isOrthogonal(points) {
  return points.slice(1).every((p, i) => p.x === points[i].x || p.y === points[i].y);
}

const plain = value => JSON.parse(JSON.stringify(value));

test('bridge add_wire auto-routes by default and colors by pin role', () => {
  const cases = [
    ['5V', 'LED1', 'Anode', 'red', [105, 20], [15, 20]],
    ['GND', 'LED1', 'Cathode', 'black', [110, 20], [15, 50]],
    ['3.3V', 'LED1', 'Anode', 'orange', [115, 20], [15, 20]],
    ['A0', 'LED1', 'Anode', 'yellow', [120, 20], [15, 20]],
    ['SDA', 'R1', 'Terminal 1', 'blue', [125, 20], [45, 20]],
    ['D13', 'R1', 'Terminal 2', 'green', [128, 20], [45, 50]],
  ];
  for (const [pin, device, terminal, color, start, end] of cases) {
    const env = createMockCircuitEnv();
    addMcu(env);
    const res = env.send('add_wire', { from: { device: 'MCU1', terminal: pin }, to: { device, terminal } });
    assert.equal(res.ok, true, res.error);
    assert.equal(res.result.color, color);
    assert.equal(res.result.fixed, false);
    assert.deepEqual(plain(res.result.points[0]), { x: start[0], y: start[1] });
    assert.deepEqual(plain(res.result.points.at(-1)), { x: end[0], y: end[1] });
    assert.ok(res.result.points.length >= 2);
    assert.ok(isOrthogonal(res.result.points), `${pin}: ${JSON.stringify(res.result.points)}`);
  }

  const env = createMockCircuitEnv();
  addMcu(env);
  const raw = env.send('add_wire', {
    from: { device: 'MCU1', terminal: '5V' }, to: { device: 'LED1', terminal: 'Anode' },
    color: 'purple', route: false,
  });
  assert.equal(raw.ok, true);
  assert.equal(raw.result.color, 'purple');
  assert.equal(raw.result.points.length, 2);

  env.send('simulation', { action: 'start' });
  const blocked = env.send('add_wire', {
    from: { device: 'MCU1', terminal: 'GND' }, to: { device: 'LED1', terminal: 'Cathode' },
  });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /Stop simulation before routing/);
  assert.equal(env.circuit.wires.toArray().length, 1);
});

test('bridge route_wire supports preview, bends, auto routing, colors and fixed wires', () => {
  const env = createMockCircuitEnv();
  const { send } = env;
  const added = send('add_wire', {
    from: { device: 'LED1', terminal: 'Anode' }, to: { device: 'R1', terminal: 'Terminal 1' }, route: false,
  });
  assert.equal(added.ok, true);
  const id = added.result.id;

  const preview = send('route_wire', { wireId: id, bends: [{ x: 15, y: 10 }, { x: 45, y: 10 }], preview: true });
  assert.equal(preview.ok, true, preview.error);
  assert.equal(preview.result.preview, true);
  assert.deepEqual([...preview.result.changed], [id]);
  assert.equal(send('get_summary').result.wires[0].points.length, 2);

  const written = send('route_wire', { wireId: id, bends: [{ x: 15, y: 10 }, { x: 45, y: 10 }] });
  assert.equal(written.ok, true, written.error);
  assert.equal(written.result.preview, false);
  assert.deepEqual(plain(send('get_summary').result.wires[0].points), [
    { x: 15, y: 20 }, { x: 15, y: 10 }, { x: 45, y: 10 }, { x: 45, y: 20 },
  ]);

  const cleared = send('route_wire', { wireId: id, bends: [] });
  assert.equal(cleared.ok, true, cleared.error);
  const autoPoints = send('get_summary').result.wires[0].points;
  assert.ok(autoPoints.length >= 3);
  assert.ok(isOrthogonal(autoPoints));

  const colorPreview = send('route_wire', { wireId: id, color: 'blue', preview: true });
  assert.equal(colorPreview.ok, true);
  assert.deepEqual([...colorPreview.result.changed], [id]);
  assert.equal(send('get_summary').result.wires[0].color, 'green');
  const colored = send('route_wire', { wireId: id, color: 'blue' });
  assert.equal(colored.ok, true);
  assert.equal(send('get_summary').result.wires[0].color, 'blue');

  assert.match(send('route_wire', {}).error, /wireId required/);
  assert.match(send('route_wire', { wireId: 'missing' }).error, /Unknown or fixed wire/);
  assert.match(send('route_wire', { wireId: id, bends: 'bad' }).error, /Invalid bends/);

  const native = env.circuit.wires.toArray()[0];
  native.insert = () => 'locked';
  assert.match(send('route_wire', { wireId: id }).error, /Unknown or fixed wire/);
  const validated = send('validate_layout', {});
  assert.deepEqual([...validated.result.fixed], [id]);
  const routed = send('autoroute', {});
  assert.equal(routed.ok, true);
  assert.ok(!routed.result.changed.includes(id));
});

test('bridge autoroute, recolor, organize_layout and preview recording', () => {
  const env = createMockCircuitEnv();
  const { send, circuit, root } = env;
  const log = [];
  root.rec = () => log.push('start');
  root.stopRec = () => log.push('publish');
  root.cancelRec = () => log.push('cancel');

  const a = send('add_wire', {
    from: { device: 'LED1', terminal: 'Anode' }, to: { device: 'R1', terminal: 'Terminal 2' }, route: false,
  });
  const b = send('add_wire', {
    from: { device: 'LED1', terminal: 'Cathode' }, to: { device: 'R1', terminal: 'Terminal 1' }, route: false,
  });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  const ids = [a.result.id, b.result.id];
  const before = send('validate_layout', {}).result;
  assert.equal(before.counts.diagonals, 2);
  assert.equal(before.ok, false);

  log.length = 0;
  const preview = send('autoroute', { preview: true });
  assert.equal(preview.ok, true, preview.error);
  assert.equal(preview.result.preview, true);
  assert.deepEqual([...preview.result.changed].sort(), [...ids].sort());
  assert.equal(preview.result.ok, true);
  assert.equal(send('validate_layout', {}).result.counts.diagonals, 2);
  assert.deepEqual(log, []);

  const write = send('autoroute', {});
  assert.equal(write.ok, true, write.error);
  assert.equal(write.result.ok, true);
  const after = send('validate_layout', {}).result;
  assert.equal(after.counts.diagonals, 0);
  assert.equal(after.ok, true);
  assert.deepEqual(log, ['start', 'publish']);
  for (const wire of send('get_summary').result.wires) assert.ok(isOrthogonal(wire.points));

  // Recolor is opt-in and preserves the new paths.
  send('route_wire', { wireId: ids[0], color: 'purple' });
  assert.equal(send('get_summary').result.wires.find(w => w.id === ids[0]).color, 'purple');
  log.length = 0;
  const recolorPreview = send('autoroute', { recolor: true, preview: true });
  assert.equal(recolorPreview.ok, true);
  assert.ok(recolorPreview.result.changed.includes(ids[0]));
  assert.equal(send('get_summary').result.wires.find(w => w.id === ids[0]).color, 'purple');
  assert.deepEqual(log, []);
  const recolored = send('autoroute', { recolor: true });
  assert.equal(recolored.ok, true);
  assert.equal(send('get_summary').result.wires.find(w => w.id === ids[0]).color, 'green');

  // Organize separates a collision, reroutes and recolors by pin role by default.
  assert.equal(send('update_component', { device: 'R1', x: 16 }).ok, true);
  send('route_wire', { wireId: ids[0], color: 'purple' });
  const positionsBefore = send('get_summary').result.devices.map(d => ({ id: d.id, ...d.position }));
  log.length = 0;
  const orgPreview = send('organize_layout', { preview: true });
  assert.equal(orgPreview.ok, true, orgPreview.error);
  assert.equal(orgPreview.result.moves.length, 1);
  assert.deepEqual(send('get_summary').result.devices.map(d => ({ id: d.id, ...d.position })), positionsBefore);
  assert.equal(send('get_summary').result.wires.find(w => w.id === ids[0]).color, 'purple');
  assert.deepEqual(log, []);

  const orgWrite = send('organize_layout', {});
  assert.equal(orgWrite.ok, true, orgWrite.error);
  assert.equal(orgWrite.result.moves.length, 1);
  const summary = send('get_summary').result;
  const moved = summary.devices.find(d => d.name === 'R1');
  assert.equal(moved.position.x, 21);
  assert.equal(moved.position.y, 20);
  const organized = send('validate_layout', {}).result;
  assert.equal(organized.counts.diagonals, 0);
  assert.equal(organized.counts.componentOverlaps, 0);
  assert.equal(organized.counts.close, 0);
  assert.equal(organized.ok, true);
  const wireA = summary.wires.find(w => w.id === ids[0]);
  assert.equal(wireA.color, 'green');
  assert.equal(wireA.points.at(-1).x, 26);
  assert.equal(wireA.points.at(-1).y, 50);
  assert.ok(isOrthogonal(wireA.points));
  assert.deepEqual(log, ['start', 'publish']);
  assert.equal(circuit.wires.toArray().length, 2);
});
