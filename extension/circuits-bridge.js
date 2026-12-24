(() => {
  'use strict';

  const REQ_SOURCE = 'matas-circuits-mcp-relay';
  const RES_SOURCE = 'matas-circuits-mcp-page';

  const state = {
    app: null,
    root: null,
    editor: null,
    stateMachine: null,
    simRunning: null,
  };

  function captureApp(app) {
    if (!app || typeof app !== 'object') return;
    state.app = app;
    if (app.root) state.root = app.root;
    if (app.circuitEditor) state.editor = app.circuitEditor;
    if (app.stateMachine) state.stateMachine = app.stateMachine;
  }

  function wrapAppConstructor(Ctor) {
    if (typeof Ctor !== 'function' || Ctor.__matasWrapped) return Ctor;
    const Wrapped = new Proxy(Ctor, {
      construct(target, args, newTarget) {
        const instance = Reflect.construct(target, args, newTarget);
        captureApp(instance);
        return instance;
      },
      apply(target, thisArg, args) {
        const result = Reflect.apply(target, thisArg, args);
        captureApp(thisArg);
        return result;
      },
    });
    Object.defineProperty(Wrapped, '__matasWrapped', { value: true });
    return Wrapped;
  }

  function hookIfObject(value, onSet) {
    if (value && (typeof value === 'object' || typeof value === 'function')) {
      return onSet(value);
    }
    return value;
  }

  function wrapProperty(target, key, onSet) {
    if (!target || (typeof target !== 'object' && typeof target !== 'function')) return;
    const desc = Object.getOwnPropertyDescriptor(target, key);
    if (desc && !desc.configurable) return;
    if (desc && Object.hasOwn(desc, 'value')) {
      const wrapped = onSet(desc.value);
      Object.defineProperty(target, key, {
        configurable: true,
        enumerable: desc.enumerable,
        writable: true,
        value: wrapped,
      });
      return;
    }
    if (desc && (desc.get || desc.set)) {
      const prevGet = desc.get;
      const prevSet = desc.set;
      Object.defineProperty(target, key, {
        configurable: true,
        enumerable: desc.enumerable,
        get() {
          return prevGet ? prevGet.call(this) : undefined;
        },
        set(value) {
          if (prevSet) prevSet.call(this, value);
          const nextDesc = Object.getOwnPropertyDescriptor(this, key);
          const current = nextDesc && Object.hasOwn(nextDesc, 'value') ? nextDesc.value : value;
          hookIfObject(current, onSet);
        },
      });
      return;
    }
    Object.defineProperty(target, key, {
      configurable: true,
      enumerable: true,
      get: () => undefined,
      set(value) {
        const wrapped = onSet(value);
        Object.defineProperty(target, key, {
          configurable: true,
          enumerable: true,
          writable: true,
          value: wrapped,
        });
      },
    });
  }

  function hookCircuits(circuits) {
    if (!circuits || typeof circuits !== 'object') return circuits;
    wrapProperty(circuits, 'CircuitEditorApp', wrapAppConstructor);
    wrapProperty(circuits, 'DesignRoot', (Ctor) => {
      if (typeof Ctor !== 'function' || Ctor.__matasWrapped) return Ctor;
      const Wrapped = new Proxy(Ctor, {
        construct(target, args, newTarget) {
          const instance = Reflect.construct(target, args, newTarget);
          state.root = instance;
          return instance;
        },
      });
      Object.defineProperty(Wrapped, '__matasWrapped', { value: true });
      return Wrapped;
    });
    wrapProperty(circuits, 'CircuitEditor', (Ctor) => {
      if (typeof Ctor !== 'function' || Ctor.__matasWrapped) return Ctor;
      const Wrapped = new Proxy(Ctor, {
        construct(target, args, newTarget) {
          const instance = Reflect.construct(target, args, newTarget);
          state.editor = instance;
          if (args[2] && !state.root) state.root = args[2];
          if (args[3] && !state.stateMachine) state.stateMachine = args[3];
          if (args[4] && !state.app) state.app = args[4];
          return instance;
        },
      });
      Object.defineProperty(Wrapped, '__matasWrapped', { value: true });
      return Wrapped;
    });
    return circuits;
  }

  if (typeof window !== 'undefined') {
    wrapProperty(window, 'Circuits', hookCircuits);
  }

  // ---- Collection helpers for Tinkercad HashSet/HashMap/Array ----

  function toArray(collection) {
    if (!collection) return [];
    if (Array.isArray(collection)) return collection;
    if (typeof collection.toArray === 'function') return collection.toArray();
    const out = [];
    if (typeof collection.forEach === 'function') {
      collection.forEach((item) => out.push(item));
      return out;
    }
    if (typeof collection[Symbol.iterator] === 'function') {
      return Array.from(collection);
    }
    return out;
  }

  function callOrVal(obj, key) {
    if (!obj) return undefined;
    const v = obj[key];
    return typeof v === 'function' ? v.call(obj) : v;
  }

  const localIds = new WeakMap();
  let nextId = 0;
  function objectId(obj) {
    const native = obj.versions_id ?? callOrVal(obj, 'id');
    if (native != null) return String(native);
    if (!localIds.has(obj)) localIds.set(obj, 'local-' + (++nextId));
    return localIds.get(obj);
  }

  function terminalName(t) {
    return callOrVal(t, 'name') || t.getBreadboardDescription?.()?.name
      || t.getSchematicName?.() || callOrVal(t, 'bbid') || callOrVal(t, 'spid');
  }

  function getRoot() {
    return state.app?.root || state.root || null;
  }

  function getCircuit() {
    const root = getRoot();
    return root?.circuit || null;
  }

  function getSimulationState() {
    const editor = state.app?.circuitEditor || state.editor;
    if (editor && typeof editor.running === 'boolean') return editor.running;

    if (typeof document !== 'undefined') {
      const stopIcon = document.querySelector('#SIMULATION_ID .js-simulation-stop, .js-toggleSimulation .js-simulation-stop');
      if (stopIcon?.getClientRects?.().length) return true;
      const playIcon = document.querySelector('#SIMULATION_ID .js-simulation-play, .js-toggleSimulation .js-simulation-play');
      if (playIcon?.getClientRects?.().length) return false;
      const textEl = document.querySelector('#SIMULATION_ID .js-simulation-text, .js-toggleSimulation .js-simulation-text');
      const txt = (textEl?.textContent || '').trim().toLowerCase();
      if (txt.includes('stop') || txt.includes('зупинити') || txt.includes('остановить')) return true;
      if (txt.includes('start') || txt.includes('почати') || txt.includes('начать')) return false;
    }
    return state.simRunning;
  }

  function readProperties(device) {
    const out = {};
    const props = device?.properties;
    if (!props) return out;
    const put = (key, val) => {
      const k = key ?? val?.id ?? val?.name;
      if (k === undefined) return;
      out[String(k)] = val && typeof val === 'object' ? {
        id: val.id,
        name: val.name,
        value: val.value ?? val.val,
        unit: val.unit,
        prefix: val.prefix,
      } : val;
    };
    if (typeof props.forEach === 'function') {
      // Tinkercad HashMap.forEach passes (key, value); JS Map passes (value, key).
      props.forEach((a, b) => {
        if (typeof a === 'object' && a !== null && (typeof b === 'string' || typeof b === 'number')) {
          put(b, a);
        } else {
          put(a, b);
        }
      });
    } else if (typeof props === 'object') {
      for (const [k, v] of Object.entries(props)) put(k, v);
    }
    return out;
  }

  function getSubdevice(device) {
    if (!device) return null;
    if (typeof device.getSubdevice === 'function') return device.getSubdevice(0) || null;
    if (device.subdevice && typeof device.subdevice.getIndex === 'function') return device.subdevice.getIndex(0) || null;
    return null;
  }

  function mapValuesToArray(collection) {
    if (!collection) return [];
    if (Array.isArray(collection)) return collection;
    if (typeof collection.toArray === 'function') return collection.toArray();
    const out = [];
    if (typeof collection.forEach === 'function') {
      collection.forEach((a, b) => {
        // Tinkercad HashMap.forEach passes (key, value); HashSet passes (value, value/index).
        if ((typeof a === 'string' || typeof a === 'number') && b && typeof b === 'object') {
          out.push(b);
        } else {
          out.push(a);
        }
      });
      return out;
    }
    if (typeof collection[Symbol.iterator] === 'function') return Array.from(collection);
    return out;
  }

  function getDeviceTerminals(device) {
    const sub = getSubdevice(device);
    const terms = mapValuesToArray(device?.terminals || sub?.terminals);
    return terms.map((t) => ({
      id: callOrVal(t, 'id') ?? callOrVal(t, 'bbid') ?? callOrVal(t, 'spid'),
      name: terminalName(t),
      spid: callOrVal(t, 'spid'),
      sdid: callOrVal(t, 'sdid'),
      bbid: callOrVal(t, 'bbid'),
    }));
  }

  function getDevicePosition(device) {
    const bb = typeof device?.breadboard === 'function' ? device.breadboard() : device?.breadboard;
    if (!bb) return null;
    const pos = callOrVal(bb, 'pos') || callOrVal(bb, 'position') || null;
    const angle = typeof bb.getAngle === 'function'
      ? bb.getAngle()
      : (typeof bb.angle === 'function' ? bb.angle() : callOrVal(bb, 'rotate'));
    return {
      x: typeof pos?.x === 'number' ? pos.x : null,
      y: typeof pos?.y === 'number' ? pos.y : null,
      rotation: typeof angle === 'number' ? angle : null,
    };
  }

  function serializeDevice(device, includeDetails = false) {
    const desc = (typeof device.getDescription === 'function' ? device.getDescription() : device.description) || {};
    const devDesc = desc.device || desc;
    const base = {
      id: objectId(device),
      name: callOrVal(device, 'name') || (typeof device.getBaseName === 'function' ? device.getBaseName() : undefined),
      typeId: desc.id ?? devDesc.id ?? null,
      typeName: devDesc.name ?? desc.name ?? null,
      position: getDevicePosition(device),
      box: callOrVal(device,'breadboard')?.getBoundingBox?.(),
      properties: readProperties(device),
    };
    if (includeDetails) {
      base.terminals = getDeviceTerminals(device);
      if (typeof device.getCode === 'function') {
        try {
          const code = device.getCode();
          if (typeof code === 'string' && code.length > 0) base.code = code;
        } catch {
          // non-programmable component
        }
      }
    }
    return base;
  }

  function findTerminalOwner(circuit, terminal) {
    if (!terminal) return { deviceId: null, deviceName: null, terminal: null };
    const termId = callOrVal(terminal, 'id');
    for (const dev of toArray(circuit?.devices)) {
      const sub = getSubdevice(dev);
      for (const t of mapValuesToArray(dev?.terminals || sub?.terminals)) {
        if (t === terminal || (!terminal.parent && termId && callOrVal(t, 'id') === termId)) {
          const tName = terminalName(t);
          return {
            deviceId: objectId(dev),
            deviceName: callOrVal(dev, 'name'),
            terminal: tName,
            terminalId: termId ?? callOrVal(t, 'bbid') ?? callOrVal(t, 'spid'),
          };
        }
      }
    }
    return {
      deviceId: null,
      deviceName: null,
      terminal: callOrVal(terminal, 'name') || callOrVal(terminal, 'bbid') || callOrVal(terminal, 'spid'),
      terminalId: termId,
    };
  }

  function serializeWire(circuit, wire) {
    const begin = typeof wire.begin === 'function' ? wire.begin() : wire.begin;
    const end = typeof wire.end === 'function' ? wire.end() : wire.end;
    return {
      id: objectId(wire),
      points: wirePoints(wire),
      fixed: !!callOrVal(wire,'insert') || !wire.objects?.size || wire.objects.size() < 2 ||
        !!wire.objects.get(1).isStartOffset?.() || !!wire.objects.get(wire.objects.size()-2).isEndOffset?.(),
      color: callOrVal(wire, 'color') || null,
      insert: callOrVal(wire, 'insert') ?? null,
      from: findTerminalOwner(circuit, begin),
      to: findTerminalOwner(circuit, end),
    };
  }

  function findDevice(circuit, ref) {
    if (!circuit || !ref) return null;
    const devices = toArray(circuit.devices);
    const exact = devices.find(d => objectId(d) === String(ref));
    if (exact) return exact;
    const matches = devices.filter(d => String(callOrVal(d, 'name')).toLowerCase() === String(ref).toLowerCase());
    if (matches.length > 1) throw new Error('Ambiguous device name. Use the ID from get_summary.');
    return matches[0] || null;
  }

  function findTerminal(device, terminalRef) {
    if (!device || !terminalRef) return null;
    const sub = getSubdevice(device);
    const terms = mapValuesToArray(device?.terminals || sub?.terminals);
    const target = String(terminalRef).toLowerCase();
    for (const t of terms) {
      const name = String(terminalName(t) || '');
      const id = String(callOrVal(t, 'id') ?? '');
      const spid = String(callOrVal(t, 'spid') ?? '');
      const bbid = String(callOrVal(t, 'bbid') ?? '');
      if (id === String(terminalRef) || name.toLowerCase() === target || spid.toLowerCase() === target || bbid.toLowerCase() === target) {
        return t;
      }
    }
    return null;
  }

  function requireCircuit() {
    const circuit = getCircuit();
    if (!circuit) {
      const err = new Error('Tinkercad Circuits editor instance is not ready on this tab.');
      err.code = 'EDITOR_NOT_READY';
      throw err;
    }
    return circuit;
  }

  function setDevicePosition(device, x, y, rotation) {
    const bb = typeof device.breadboard === 'function' ? device.breadboard() : device.breadboard;
    if (!bb) return false;
    if (typeof x === 'number' || typeof y === 'number') {
      const cur = callOrVal(bb, 'pos') || callOrVal(bb, 'position') || { x: 0, y: 0 };
      const nx = typeof x === 'number' ? x : (typeof cur?.x === 'number' ? cur.x : 0);
      const ny = typeof y === 'number' ? y : (typeof cur?.y === 'number' ? cur.y : 0);
      const next = (cur && typeof cur === 'object' && typeof cur.constructor === 'function' && cur.constructor.name && cur.constructor.name !== 'Object')
        ? new cur.constructor(nx, ny)
        : { x: nx, y: ny };
      if (typeof bb.pos === 'function') {
        bb.pos(next);
      } else if (typeof bb.position === 'function') {
        bb.position(next);
      } else if (cur && typeof cur === 'object') {
        if (typeof x === 'number') cur.x = nx;
        if (typeof y === 'number') cur.y = ny;
        bb.position = cur;
      }
    }
    if (typeof rotation === 'number') {
      if (typeof bb.setAngle === 'function') bb.setAngle(rotation);
      else if (typeof bb.rotate === 'function') bb.rotate(rotation);
      else bb.rotate = rotation;
    }
    return true;
  }

  function applyProperties(device, props) {
    if (!props || typeof props !== 'object') return;
    for (const [key, value] of Object.entries(props)) {
      if (typeof device.setProperty === 'function') {
        if (device.setProperty.length >= 3) {
          const props = readProperties(device);
          const prop = props[key] || Object.values(props).find(p => p?.name === key);
          if (!prop?.name) throw new Error('Unknown device property: ' + key);
          device.setProperty(prop.name, null, value, prop.prefix);
        } else {
          device.setProperty(key, value);
        }
      } else if (device.properties && typeof device.properties.put === 'function') {
        device.properties.put(key, { id: key, name: key, value });
      }
    }
  }

  const marker = '//BLOCK_CODE_XML:';
  const revisions = new WeakMap();

  // device.setCode() only changes the local property, which Tinkercad restores
  // from ShareJS/CodeMirror on reload. Drive the real text editor so the new
  // program is saved, recompiled and persisted as plain C++ (Text mode).
  function setBoardCode(dev, code) {
    if (typeof dev.setCode !== 'function') throw new Error('Device does not accept code: ' + callOrVal(dev, 'name'));
    const panel = (state.app?.circuitEditor || state.editor)?.codePanel;
    const editor = panel?.textEditor;
    if (!panel || !editor || typeof editor.setCode !== 'function') {
      dev.setCode(code);
      return;
    }
    if (getSimulationState()) throw new Error('Stop simulation before editing code.');
    if (editor.activeDevice !== dev && typeof panel.switchProgrammableComponent === 'function') {
      panel.switchProgrammableComponent(dev, true);
    }
    if (editor.activeDevice !== dev) throw new Error('Could not select requested board.');
    editor.setCode(code);
    if (panel.modeEnum?.TEXT && typeof panel.setMode === 'function') panel.setMode(panel.modeEnum.TEXT, panel.modeEnum.TEXT);
  }

  function boards() {
    return toArray(getCircuit()?.devices).filter(d => d.getCodeId?.() != null);
  }

  function board(ref) {
    const choices = boards();
    const dev = ref ? findDevice(requireCircuit(), ref) : choices.length === 1 && choices[0];
    if (!dev || !choices.includes(dev)) throw new Error('Specify a programmable board ID from circuits_list_projects.');
    return dev;
  }

  function readBlocks(dev) {
    const raw = dev.getCode() || '';
    const at = raw.lastIndexOf(marker);
    if (revisions.get(dev)?.raw !== raw) revisions.set(dev, {raw, revision: crypto.randomUUID()});
    return {device: objectId(dev), revision: revisions.get(dev).revision,
      mode: at < 0 ? 'text' : 'blocks',
      xml: at < 0 ? null : raw.slice(at + marker.length), code: at < 0 ? raw : raw.slice(0, at)};
  }

  function editorFor(dev) {
    const panel = (state.app?.circuitEditor || state.editor)?.codePanel;
    if (!panel?.blockEditor?.workspace || !window.Blockly) throw new Error('Blockly is not ready. Open Code and retry.');
    if (panel.textEditor.activeDevice !== dev) panel.switchProgrammableComponent(dev, true);
    if (panel.textEditor.activeDevice !== dev) throw new Error('Could not select requested board.');
    return panel;
  }

  function parseXml(xml, tag) {
    if (typeof xml !== 'string' || xml.length > 500000 || /<!DOCTYPE|<\?/i.test(xml)) throw new Error('Invalid Blockly XML.');
    const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
    if (root.localName !== tag || root.querySelector('parsererror')) throw new Error('Expected <' + tag + '> XML.');
    return root;
  }

  const serializeXml = node => new XMLSerializer().serializeToString(node);
  const child = (node, tag) => Array.from(node.children).find(e => e.localName === tag);

  function patchBlocks(root, operations) {
    const find = id => {
      const el = Array.from(root.querySelectorAll('block,shadow')).find(e => id && e.id === id);
      if (!el) throw new Error('Unknown block: ' + id);
      return el;
    };
    for (const op of operations) {
      const node = op.op === 'insert' ? parseXml(op.xml, 'block') : find(op.id);
      if (op.op === 'set') {
        const field = Array.from(node.children).find(f => f.localName === 'field' && f.getAttribute('name') === op.field);
        if (!field || typeof op.value !== 'string') throw new Error('Expected an existing field and a string value.');
        field.textContent = op.value;
        continue;
      }
      if (op.op === 'remove' || op.op === 'move') {
        const parent = node.parentElement;
        const next = child(node, 'next');
        if (next?.firstElementChild) node.replaceWith(next.firstElementChild);
        else node.remove();
        next?.remove();
        if (!parent.children.length && parent !== root) parent.remove();
        if (op.op === 'remove') continue;
      } else if (op.op !== 'insert') throw new Error('Unsupported block operation.');
      const target = find(op.target);
      let slot = op.slot ? Array.from(target.children).find(e => ['statement','value'].includes(e.localName)
        && e.getAttribute('name') === op.slot) : child(target, 'next');
      if (!slot) {
        slot = root.ownerDocument.createElementNS(root.namespaceURI, op.slot ? 'statement' : 'next');
        if (op.slot) slot.setAttribute('name', op.slot);
        target.append(slot);
      }
      const successor = child(slot, 'block');
      if (successor) {
        if (slot.localName === 'value') throw new Error('Remove the previous value block first.');
        let tail = node;
        while (child(tail, 'next')?.firstElementChild) tail = child(tail, 'next').firstElementChild;
        const next = root.ownerDocument.createElementNS(root.namespaceURI, 'next');
        next.append(successor);
        tail.append(next);
      }
      slot.append(node);
    }
  }

  function validateBlocks(root, B) {
    const ids = new Set();
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (!/^(xml|variables|variable|block|shadow|field|value|statement|next|mutation|arg|comment|data)$/.test(el.localName)
        || el.prefix || Array.from(el.attributes).some(a => /^(on|style|href|src)/i.test(a.name))) {
        throw new Error('Invalid Blockly element: ' + el.nodeName);
      }
      if (!['block', 'shadow'].includes(el.localName)) continue;
      const type = el.getAttribute('type');
      if (!Object.hasOwn(B.Blocks, type)) throw new Error('Unknown Blockly type: ' + type);
      if (el.id && ids.has(el.id)) throw new Error('Duplicate block ID: ' + el.id);
      if (el.id) ids.add(el.id);
    }
    return ids;
  }

  function editBlocks({device, revision, xml, operations, preview = false}) {
    const dev = board(device);
    const previous = readBlocks(dev);
    if (previous.revision !== revision) throw new Error('Program changed. Read blocks again.');
    if (getSimulationState()) throw new Error('Stop simulation before editing blocks.');
    if ((xml != null) === (operations != null) || (operations != null && (!Array.isArray(operations) || !operations.length))) {
      throw new Error('Provide either complete XML or a nonempty array of operations.');
    }
    if (!previous.xml && !xml) throw new Error('Text-only program requires full replacement XML.');
    const root = parseXml(xml ?? previous.xml, 'xml');
    if (operations) patchBlocks(root, operations);
    const panel = editorFor(dev);
    const B = window.Blockly;
    const ids = validateBlocks(root, B);
    if (!root.querySelector('block')) throw new Error('A program needs at least one block.');
    const blocks = panel.blockEditor;
    const workspace = blocks.workspace;
    const editor = panel.textEditor;
    if (panel.readOnly || editor.readOnly || dev.isShareJSCodePathReady?.() === false) {
      throw new Error('Board is read-only or not yet synchronized.');
    }
    const generator = editor.isActiveDeviceMicrobit() ? B.Microbit : B.Arduino;
    const saved = B.Xml.workspaceToDom(workspace);
    let committed = false;
    B.Events.disable();
    try {
      workspace.clear();
      B.Xml.domToWorkspace(B.Xml.textToDom(serializeXml(root)), workspace);
      for (const id of ids) if (!workspace.getBlockById(id)) throw new Error('Lost block: ' + id);
      // Some Blockly versions accept arbitrary strings from XML even for dropdowns.
      for (const block of workspace.getAllBlocks(false)) {
        for (const input of block.inputList) for (const field of input.fieldRow) {
          if (!field.name || !field.getOptions || (B.FieldVariable && field instanceof B.FieldVariable)) continue;
          const options = field.getOptions();
          if (options?.length && !options.some(pair => String(pair[1]) === String(field.getValue()))) {
            throw new Error('Invalid dropdown value for ' + block.type + '.' + field.name);
          }
        }
      }
      for (const op of operations || []) {
        if (op.op === 'set' && String(workspace.getBlockById(op.id)?.getFieldValue(op.field)) !== op.value) {
          throw new Error('Blockly rejected the field value.');
        }
      }
      const code = generator.workspaceToCode(workspace);
      if (typeof code !== 'string' || code.includes(marker)) throw new Error('Invalid generated program.');
      const normalized = serializeXml(B.Xml.workspaceToDom(workspace));
      if (preview) return {preview: true, code, xml: normalized, revision};
      if (!panel.blockEditorActive) panel.setMode(panel.modeEnum.BLOCKS);
      editor.setCode(code, normalized);
      committed = true;
      return readBlocks(dev);
    } finally {
      try {
        if (!committed) {
          workspace.clear();
          B.Xml.domToWorkspace(saved, workspace);
        }
      } finally { B.Events.enable(); }
    }
  }

  const router = window.matasRouting;
  delete window.matasRouting;

  function wirePoints(w) {
    const points = [];
    for (let i = 0; i < (w.objects?.size?.() || 0); i++) {
      const p = w.objects.get(i).endpoint();
      points.push({x:p.x, y:p.y});
    }
    return points;
  }

  function writePath(w, points) {
    if (!Array.isArray(points) || points.length > 256 ||
        points.some(p => !Number.isFinite(p?.x) || !Number.isFinite(p?.y))) throw Error('Invalid bends');
    const path = w.objects;
    const Point = path.get(0).endpoint().constructor;
    for (let i = path.size()-2; i > 0; i--) path.remove(i);
    points.forEach(({x,y}, i) => w.addPoint(new Point(x,y), i+1));
  }

  function layout({wireId, bends, color, recolor=false, preview=false, spacing=5, organize=false} = {}) {
    const circuit = requireCircuit();
    if (!preview && getSimulationState()) throw Error('Stop simulation before routing');
    const native = toArray(circuit.wires);
    const devices = toArray(circuit.devices);
    const snapshot = () => ({
      devices:devices.map(d => serializeDevice(d)),
      wires:native.map(w => serializeWire(circuit,w))
    });
    const model = snapshot();
    const target = model.wires.find(w => w.id === wireId);
    if (wireId != null && (!target || target.fixed)) throw Error('Unknown or fixed wire');
    const moves = organize ? router.organize(model, spacing) : [];
    if (!preview) for (const {id,x,y} of moves) {
      if (!setDevicePosition(findDevice(circuit,id),x,y)) throw Error('Cannot move '+id);
    }
    if (recolor) router.recolor(model);
    const changed = [];
    router.route(model, spacing, wireId, bends);
    for (const w of model.wires) {
      if (w.fixed || (wireId != null && w !== target)) continue;
      const old = native.find(n => objectId(n) === w.id);
      const next = color || w.color;
      if (JSON.stringify(w.points) === JSON.stringify(wirePoints(old)) && next === callOrVal(old,'color')) continue;
      changed.push(w.id);
      if (!preview) {
        writePath(old,w.points.slice(1,-1));
        if (next !== callOrVal(old,'color')) old.color(next);
      }
      w.color = next;
    }
    return {preview,changed,moves, ...router.validate(model, spacing)};
  }

  // ---- Command handlers ----

  const handlers = {
    get_blocks({device}) { return readBlocks(board(device)); },
    edit_blocks: editBlocks,
    block_catalog({device, query = ''}) {
      const panel = editorFor(board(device));
      const toolbox = parseXml(panel.blockEditor.toolbox(panel.textEditor.isActiveDeviceMicrobit()), 'xml');
      return Array.from(toolbox.querySelectorAll('category > block')).map(el => ({
        category: el.parentElement.getAttribute('name'), type: el.getAttribute('type'), xml: serializeXml(el),
      })).filter(item => (item.category + ' ' + item.type).toLowerCase().includes(query.toLowerCase()));
    },

    status() {
      const circuit = getCircuit();
      const devices = circuit ? toArray(circuit.devices) : [];
      const wires = circuit ? toArray(circuit.wires) : [];
      return {
        ready: Boolean(circuit),
        boards: boards().map(d => ({id: objectId(d), name: callOrVal(d, 'name'),
          type: d.getDescription()?.device?.name, blocks: !!d.getCode()?.includes(marker)})),
        url: typeof location !== 'undefined' ? location.href : null,
        title: typeof document !== 'undefined' ? document.title : null,
        simulating: getSimulationState(),
        deviceCount: devices.length,
        wireCount: wires.length,
        hasCircuitsGlobal: Boolean(typeof window !== 'undefined' && window.Circuits),
        hasSimulationButton: Boolean(typeof document !== 'undefined' && document.querySelector('#SIMULATION_ID, .js-toggleSimulation')),
      };
    },

    get_summary() {
      const circuit = requireCircuit();
      const devices = toArray(circuit.devices).map((d) => serializeDevice(d, false));
      const wires = toArray(circuit.wires).map((w) => serializeWire(circuit, w));
      return {
        simulating: getSimulationState(),
        deviceCount: devices.length,
        wireCount: wires.length,
        devices,
        wires,
      };
    },

    get_device({ device }) {
      const circuit = requireCircuit();
      const found = findDevice(circuit, device);
      if (!found) throw new Error(`Device not found: ${device}`);
      return serializeDevice(found, true);
    },

    list_catalog({ query = '', limit = 40 } = {}) {
      const root = getRoot();
      const palette = typeof document !== 'undefined'
        ? document.querySelectorAll?.('.editor__component_picker__groups__item[data-did]') : null;
      if (palette?.length) {
        const items = [];
        const seen = new Set();
        for (const el of palette) {
          const id = el.dataset.did;
          const name = el.querySelector('[class$="__grid__title"]')?.textContent?.trim();
          const slug = el.querySelector('img')?.src?.split('/').pop()?.split('.')[0] || '';
          if (!id || !name || seen.has(id) || ![id, name, slug].join(' ').toLowerCase().includes(String(query).trim().toLowerCase())) continue;
          items.push({id, name});
          seen.add(id);
          if (items.length >= Math.min(200, Math.max(1, Number(limit) || 40))) break;
        }
        if (items.length) return {source: 'palette', count: items.length, items};
      }
      const deviceLib = root?.deviceLib;
      const cache = deviceLib?.deviceCache || deviceLib?.deviceCash;
      const localized = typeof window !== 'undefined' ? window.Circuits?.localText?._components : null;
      const q = String(query || '').trim().toLowerCase();
      const max = Math.min(Math.max(Number(limit) || 40, 1), 200);
      const items = [];
      if (cache && Object.keys(cache).length) {
        for (const [id, entry] of Object.entries(cache)) {
          const dev = entry?.device || entry;
          if (!dev || typeof dev !== 'object') continue;
          const name = String(dev.name || '');
          const base = String(dev.base || '');
          const desc = String(dev.description || '');
          const locName = localized?.[entry.device_id ?? dev.id]?.name || localized?.[id]?.name || '';
          const haystack = `${id} ${name} ${base} ${desc} ${locName}`.toLowerCase();
          if (q && !haystack.includes(q)) continue;
          items.push({
            id: String(id),
            name: locName || name,
            englishName: name,
            base: base || undefined,
            description: desc || undefined,
          });
          if (items.length >= max) break;
        }
        return { source: 'deviceLib', count: items.length, items };
      }
      if (localized && typeof localized === 'object') {
        for (const [id, info] of Object.entries(localized)) {
          if (!info || typeof info !== 'object') continue;
          const name = String(info.name || '');
          const desc = String(info.description || '');
          if (q && !id.toLowerCase().includes(q) && !name.toLowerCase().includes(q) && !desc.toLowerCase().includes(q)) {
            continue;
          }
          items.push({ id, name, description: desc || undefined });
          if (items.length >= max) break;
        }
      }
      return { source: 'localText', count: items.length, items };
    },

    add_component({ deviceId, x, y, rotation, name, properties }) {
      const circuit = requireCircuit();
      const root = getRoot();
      if (typeof circuit.addDevice !== 'function') {
        throw new Error('CircuitData.addDevice is not available');
      }
      const desc = root?.deviceLib?.getPackagedDeviceDescription?.(/^\d+$/.test(deviceId) ? Number(deviceId) : deviceId);
      if (!desc) {
        throw new Error(`Device definition not found in deviceLib for id: ${deviceId}`);
      }
      const created = circuit.addDevice(desc);
      if (!created) throw new Error(`Failed to add component: ${deviceId}`);
      try {
        if (properties) applyProperties(created, properties);
      } catch (error) {
        circuit.removeDevice(created);
        throw error;
      }
      if (name && typeof created.setName === 'function') created.setName(String(name));
      setDevicePosition(created, x, y, rotation);
      return serializeDevice(created, true);
    },

    update_component({ device, x, y, rotation, name, properties, code }) {
      const circuit = requireCircuit();
      const found = findDevice(circuit, device);
      if (!found) throw new Error(`Device not found: ${device}`);
      if (typeof name === 'string' && typeof found.setName === 'function') found.setName(name);
      if (typeof x === 'number' || typeof y === 'number' || typeof rotation === 'number') {
        setDevicePosition(found, x, y, rotation);
      }
      if (properties && typeof properties === 'object') applyProperties(found, properties);
      if (typeof code === 'string') setBoardCode(found, code);
      return serializeDevice(found, true);
    },

    remove_component({ device }) {
      const circuit = requireCircuit();
      const found = findDevice(circuit, device);
      if (!found) throw new Error(`Device not found: ${device}`);
      const id = objectId(found);
      const name = callOrVal(found, 'name');
      if (typeof circuit.removeDevice === 'function') circuit.removeDevice(found);
      else if (typeof found.remove === 'function') found.remove();
      else throw new Error('No removeDevice/remove method available');
      return { removed: true, id, name };
    },

    validate_layout({spacing=5}) { return router.validate(handlers.get_summary(),spacing); },
    autoroute({preview,spacing,recolor}) { return layout({preview,spacing,recolor}); },
    organize_layout({preview,spacing,recolor=true}) { return layout({preview,spacing,recolor,organize:true}); },
    route_wire({wireId,bends,color,spacing,preview}) {
      if (!wireId) throw Error('wireId required');
      return layout({wireId,bends,color,spacing,preview});
    },
    add_wire({ from, to, color, route=true }) {
      const circuit = requireCircuit();
      const WireCtor = typeof window !== 'undefined' ? window.Circuits?.BendableWireData : null;
      if (typeof WireCtor !== 'function') {
        throw new Error('Circuits.BendableWireData constructor is not available');
      }
      const fromDev = findDevice(circuit, from?.device);
      if (!fromDev) throw new Error(`Source device not found: ${from?.device}`);
      const toDev = findDevice(circuit, to?.device);
      if (!toDev) throw new Error(`Target device not found: ${to?.device}`);
      const fromTerm = findTerminal(fromDev, from?.terminal);
      if (!fromTerm) throw new Error(`Source terminal not found: ${from?.terminal}`);
      const toTerm = findTerminal(toDev, to?.terminal);
      if (!toTerm) throw new Error(`Target terminal not found: ${to?.terminal}`);
      if (route && getSimulationState()) throw Error('Stop simulation before routing');
      color ||= router.color(findTerminalOwner(circuit,fromTerm),findTerminalOwner(circuit,toTerm));
      const wire = new WireCtor(getRoot(), fromTerm, toTerm, { color });
      if (circuit.wires && typeof circuit.wires.add === 'function') {
        circuit.wires.add(wire);
      }
      if (typeof wire.updateNets === 'function') wire.updateNets();
      if (route && !serializeWire(circuit,wire).fixed) {
        try {
          layout({wireId:objectId(wire)});
        } catch (error) {
          if (typeof wire.remove === 'function') wire.remove();
          if (circuit.wires && typeof circuit.wires.remove === 'function') circuit.wires.remove(wire);
          throw error;
        }
      }
      return serializeWire(circuit, wire);
    },

    remove_wire({ wireId }) {
      const circuit = requireCircuit();
      const wires = toArray(circuit.wires);
      const wire = wires.find((w) => String(objectId(w)) === String(wireId));
      if (!wire) throw new Error(`Wire not found: ${wireId}`);
      const id = objectId(wire);
      if (typeof wire.remove === 'function') wire.remove();
      if (circuit.wires && typeof circuit.wires.remove === 'function') circuit.wires.remove(wire);
      return { removed: true, id };
    },

    simulation({ action = 'status' } = {}) {
      const current = getSimulationState();
      if (action === 'status') {
        return { action, simulating: current };
      }
      const sm = state.app?.stateMachine || state.stateMachine;
      const events = typeof window !== 'undefined' ? window.Circuits?.GuiEvents : null;
      const shouldStart = action === 'start' || (action === 'toggle' && current !== true);
      const shouldStop = action === 'stop' || (action === 'toggle' && current === true);

      if (sm && typeof sm.handle === 'function' && events) {
        if (shouldStart && events.SIMULATOR_START !== undefined) {
          sm.handle(events.SIMULATOR_START);
          state.simRunning = true;
          return { action, method: 'stateMachine', simulating: getSimulationState() };
        }
        if (shouldStop && events.SIMULATOR_STOP !== undefined) {
          sm.handle(events.SIMULATOR_STOP);
          state.simRunning = false;
          return { action, method: 'stateMachine', simulating: getSimulationState() };
        }
      }

      if (typeof document !== 'undefined') {
        const btn = document.querySelector('#SIMULATION_ID, .js-toggleSimulation');
        if (btn) {
          const needsClick = action === 'toggle'
            || (action === 'start' && current !== true)
            || (action === 'stop' && current !== false);
          if (needsClick && typeof btn.click === 'function') btn.click();
          return { action, method: 'dom', simulating: getSimulationState() };
        }
      }

      throw new Error('Simulation controller and #SIMULATION_ID button are unavailable');
    },

    export_json() {
      const circuit = requireCircuit();
      if (typeof circuit.jsonify === 'function') return { json: JSON.stringify(circuit.jsonify()) };
      if (typeof circuit.getJSON === 'function') {
        return { json: circuit.getJSON() };
      }
      return { json: JSON.stringify(circuit) };
    },
  };

  const edits = new Set(['add_component', 'update_component', 'remove_component', 'add_wire', 'remove_wire', 'route_wire', 'autoroute', 'organize_layout']);

  function execute(command, handler, params) {
    const root = getRoot();
    if (!edits.has(command) || params?.preview === true || !root?.rec || !root.stopRec || !root.cancelRec) return handler(params);
    if (root.recordDepth) throw new Error('Finish the current edit before running an MCP command.');
    // Tinkercad publishes the recorded changes to the shared project only on stopRec.
    root.rec();
    let result;
    try {
      result = handler(params);
    } catch (error) {
      root.cancelRec();
      throw error;
    }
    root.stopRec();
    return result;
  }

  function handleMessage(event) {
    if (typeof window === 'undefined' || event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.source !== REQ_SOURCE || !msg.id) return;

    if (msg.command?.startsWith?.("design_")) return;
    const handler = Object.hasOwn(handlers, msg.command) ? handlers[msg.command] : null;
    if (!handler) {
      window.postMessage({
        source: RES_SOURCE,
        id: msg.id,
        ok: false,
        error: `Unknown bridge command: ${msg.command}`,
      }, '*');
      return;
    }

    try {
      const result = execute(msg.command, handler, msg.params || {});
      window.postMessage({
        source: RES_SOURCE,
        id: msg.id,
        ok: true,
        result,
      }, '*');
    } catch (err) {
      window.postMessage({
        source: RES_SOURCE,
        id: msg.id,
        ok: false,
        error: err?.message || String(err),
      }, '*');
    }
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('message', handleMessage);
  }
})();
