const test = require('node:test');
const assert = require('node:assert/strict');
const router = require('../extension/routing.js');

function dev(id, x, y, width = 20, height = 20, extra = {}) {
  return {
    id, name: id, typeName: 'Resistor', position: { x, y, rotation: 0 },
    box: { x, y, width, height }, properties: {}, ...extra,
  };
}

function pin(deviceId, terminal) {
  return { deviceId, deviceName: deviceId, terminal, terminalId: terminal };
}

function wire(id, from, a, to, b, opts = {}) {
  const pt = p => Array.isArray(p) ? { x: p[0], y: p[1] } : { ...p };
  return {
    id, fixed: false, color: 'green', insert: null,
    points: [pt(a), pt(b)],
    from: pin(from[0], from[1]), to: pin(to[0], to[1]),
    ...opts,
  };
}

const orthogonal = w => w.points.slice(1)
  .every((p, i) => Math.abs(p.x - w.points[i].x) < 1e-6 || Math.abs(p.y - w.points[i].y) < 1e-6);

test('wire colors follow the pin role convention', () => {
  const c = (a, b) => router.color({ terminal: a }, { terminal: b });
  assert.equal(c('5V', 'D13'), 'red');
  assert.equal(c('VIN', 'D13'), 'red');
  assert.equal(c('3.3V', 'D13'), 'orange');
  assert.equal(c('3V3', 'D13'), 'orange');
  assert.equal(c('GND', 'D13'), 'black');
  assert.equal(c('5V', 'GND'), 'black');
  assert.equal(c('D13', 'D12'), 'green');
  assert.equal(c('A0', 'D13'), 'yellow');
  assert.equal(c('SDA', 'D13'), 'blue');
  assert.equal(c('SCL', 'D13'), 'blue');
  assert.equal(c('Плюс', 'Контакт 1'), 'red');
  assert.equal(c('Мінус', 'Контакт 1'), 'black');
  assert.equal(c('Живлення', 'Контакт 1'), 'red');
  assert.equal(c('Поріг', 'Запуск'), 'green');
});

test('validate separates hard defects from advisory crossings', () => {
  const straight = () => wire('w1', ['d1', 'p1'], [0, 0], ['d2', 'p2'], [20, 0]);

  const crossing = { devices: [], wires: [straight(), wire('w2', ['d3', 'p3'], [10, -10], ['d4', 'p4'], [10, 10])] };
  const cv = router.validate(crossing, 5);
  assert.equal(cv.counts.crossings, 1);
  assert.equal(cv.ok, true);
  assert.equal(cv.clean, false);
  assert.ok(cv.issues.some(i => i.type === 'crossings' && i.at));

  const diagonal = wire('w1', ['d1', 'p1'], [0, 0], ['d2', 'p2'], [10, 10]);
  const dv = router.validate({ devices: [], wires: [diagonal] }, 5);
  assert.equal(dv.counts.diagonals, 1);
  assert.equal(dv.ok, false);

  const tight = { devices: [], wires: [straight(), wire('w2', ['d3', 'p3'], [0, 2], ['d4', 'p4'], [20, 2])] };
  const tv = router.validate(tight, 5);
  assert.equal(tv.counts.close, 1);
  assert.equal(tv.ok, false);

  const overlapping = { devices: [], wires: [straight(), wire('w2', ['d3', 'p3'], [5, 0], ['d4', 'p4'], [15, 0])] };
  const ov = router.validate(overlapping, 5);
  assert.equal(ov.counts.overlaps, 1);
  assert.equal(ov.ok, false);

  const blocked = {
    devices: [dev('d3', 5, -5, 10, 10)],
    wires: [straight()],
  };
  const bv = router.validate(blocked, 5);
  assert.equal(bv.counts.obstructions, 1);
  assert.equal(bv.ok, false);
});

test('route produces right-angle paths around obstacles and keeps pins exact', () => {
  const devices = [dev('d1', 0, 0), dev('d2', 80, 20), dev('blocker', 35, -10, 20, 40)];
  const model = {
    devices,
    wires: [wire('w1', ['d1', 'A'], [20, 10], ['d2', 'B'], [80, 30])],
  };
  router.route(model, 5);
  const w = model.wires[0];
  assert.deepEqual(w.points[0], { x: 20, y: 10 });
  assert.deepEqual(w.points.at(-1), { x: 80, y: 30 });
  assert.ok(w.points.length >= 4);
  assert.ok(orthogonal(w));
  const v = router.validate(model, 5);
  assert.equal(v.counts.diagonals, 0);
  assert.equal(v.counts.obstructions, 0);
  assert.equal(v.counts.overlaps, 0);
  assert.equal(v.ok, true);
  // The straight line is blocked, so the path must be longer than the Manhattan distance.
  let length = 0;
  for (let i = 1; i < w.points.length; i++) {
    length += Math.abs(w.points[i].x - w.points[i - 1].x) + Math.abs(w.points[i].y - w.points[i - 1].y);
  }
  assert.ok(length > 90);
});

test('route is deterministic, single-wire edits leave other wires alone and fixed wires stay fixed', () => {
  const make = () => ({
    devices: [dev('d1', 0, 0), dev('d2', 80, 20)],
    wires: [wire('w1', ['d1', 'A'], [20, 10], ['d2', 'B'], [80, 30])],
  });
  const auto = make();
  router.route(auto, 5, 'w1');
  const full = make();
  router.route(full, 5);
  assert.deepEqual(full.wires[0].points, auto.wires[0].points);
  assert.ok(orthogonal(auto.wires[0]));
  assert.equal(router.validate(auto, 5).ok, true);

  const pair = {
    devices: [dev('d1', 0, 0), dev('d2', 80, 20), dev('d3', 0, 70), dev('d4', 60, 70)],
    wires: [
      wire('w1', ['d1', 'A'], [20, 10], ['d2', 'B'], [80, 30]),
      wire('w2', ['d3', 'A'], [20, 80], ['d4', 'B'], [60, 80], { fixed: true }),
    ],
  };
  const fixedBefore = JSON.stringify(pair.wires[1].points);
  const firstBefore = JSON.stringify(pair.wires[0].points);
  router.route(pair, 5, 'w2');
  assert.equal(JSON.stringify(pair.wires[0].points), firstBefore);
  router.route(pair, 5);
  assert.equal(JSON.stringify(pair.wires[1].points), fixedBefore);
  // w2 runs straight from (20,80) to (60,80); w1 must not be changed twice differently.
  assert.equal(JSON.stringify(pair.wires[0].points), JSON.stringify(auto.wires[0].points));
  assert.deepEqual(router.validate(pair, 5).fixed, ['w2']);
});

test('manual bends, empty bends and validation errors', () => {
  const make = () => ({
    devices: [dev('d1', 0, 0), dev('d2', 80, 20)],
    wires: [wire('w1', ['d1', 'A'], [20, 10], ['d2', 'B'], [80, 35])],
  });

  const custom = make();
  router.route(custom, 5, 'w1', [{ x: 20, y: 30 }, { x: 80, y: 30 }]);
  assert.deepEqual(custom.wires[0].points, [
    { x: 20, y: 10 }, { x: 20, y: 30 }, { x: 80, y: 30 }, { x: 80, y: 35 },
  ]);
  assert.equal(router.validate(custom, 5).ok, true);

  const cleared = make();
  router.route(cleared, 5, 'w1', []);
  const auto = make();
  router.route(auto, 5, 'w1');
  assert.deepEqual(cleared.wires[0].points, auto.wires[0].points);
  assert.ok(cleared.wires[0].points.length >= 3);
  assert.ok(orthogonal(cleared.wires[0]));
  assert.notDeepEqual(cleared.wires[0].points, [{ x: 20, y: 10 }, { x: 80, y: 35 }]);

  assert.throws(() => router.route(make(), 2), /spacing must be 3\.\.30/);
  assert.throws(() => router.route(make(), 31), /spacing must be 3\.\.30/);
  assert.throws(() => router.route(make(), 5, 'w1', { x: 1, y: 2 }), /Invalid bends/);
  assert.throws(() => router.route(make(), 5, 'w1', [{ x: NaN, y: 2 }]), /Invalid bends/);
  assert.throws(() => router.route(make(), 5, 'w1', Array.from({ length: 257 }, () => ({ x: 0, y: 0 }))), /Invalid bends/);
});

test('organize lays components out in a grid and moves their wire endpoints with them', () => {
  const model = {
    devices: [dev('d3', -20, 40, 10, 10), dev('d1', 0, 0), dev('d2', 30, 10)],
    wires: [wire('w1', ['d1', 'A'], [20, 10], ['d2', 'B'], [30, 20]),
      wire('w2', ['d3', 'A'], [-10, 45], ['d1', 'B'], [10, 20], { fixed: true })],
  };
  assert.throws(() => router.organize(model, 5), /free-standing/);
  model.wires[1].fixed = false;

  const before = model.devices.map(d => ({ x: d.box.x, y: d.box.y }));
  const moves = router.organize(model, 5);
  assert.equal(moves.length, 3);
  for (const move of moves) {
    const d = model.devices.find(x => x.id === move.id);
    assert.equal(d.position.x, move.x);
    assert.equal(d.position.y, move.y);
  }
  const boxes = model.devices.map(d => d.box);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = boxes[i], b = boxes[j];
      assert.ok(a.x + a.width < b.x || b.x + b.width < a.x || a.y + a.height < b.y || b.y + b.height < a.y,
        'organized boxes must not overlap');
    }
  }
  // The fixed wire was made editable above, and its pins moved with the components.
  for (const w of model.wires) {
    const from = model.devices.find(d => d.id === w.from.deviceId);
    const to = model.devices.find(d => d.id === w.to.deviceId);
    assert.ok(w.points[0].x >= from.box.x - 1 && w.points[0].x <= from.box.x + from.box.width + 1);
    assert.ok(w.points.at(-1).x >= to.box.x - 1 && w.points.at(-1).x <= to.box.x + to.box.width + 1);
  }
  assert.ok(before.some((b, i) => b.x !== model.devices[i].box.x || b.y !== model.devices[i].box.y));
  router.route(model, 5);
  const v = router.validate(model, 5);
  assert.equal(v.counts.componentOverlaps, 0);
  assert.equal(v.ok, true);

  assert.throws(() => router.organize({
    devices: [dev('bb', 0, 0, 100, 50, { typeName: 'Breadboard' })], wires: [],
  }, 5), /free-standing/);
  assert.throws(() => router.organize({ devices: [{ id: 'x', position: { x: 0, y: 0 } }], wires: [] }, 5), /free-standing/);
});
