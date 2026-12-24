// Pure routing geometry in Tinkercad breadboard units. It never mutates the editor.
(() => {
  'use strict';
  const EPS = 1e-6;
  // Search weights are in wire-length units: a crossing costs about CROSS units of
  // extra copper, a bend less, while sharing a trunk with the same net is encouraged.
  const CROSS = 35;
  const BEND_FACTOR = 2.5;
  const OVERLAP = 600;
  const NEAR = 4;
  // Parallel wires closer than the validator's minimum gap are hard defects, so the
  // search must avoid them far more strongly than merely "near" lanes.
  const CLOSE_COST = 80;
  const OBSTACLE = 1e5;
  const PIN_PAD = 2;
  // Weighted A*: with a modestly inflated Manhattan heuristic the search stays in a
  // narrow corridor, which matters because this runs on Tinkercad's busy main thread.
  const A_WEIGHT = 1.4;
  const first = w => w.points[0];
  const last = w => w.points.at(-1);
  const same = (a, b) => Math.abs(a.x - b.x) < EPS && Math.abs(a.y - b.y) < EPS;
  const valid = p => Number.isFinite(p?.x) && Number.isFinite(p?.y);
  // Terminal keys are compared for every pair of segments, so memoise them per pin object.
  const pinKeys = new WeakMap();
  const key = p => {
    let k = pinKeys.get(p);
    if (k === undefined) {
      k = JSON.stringify([p.deviceId, p.terminalId ?? p.terminal]);
      pinKeys.set(p, k);
    }
    return k;
  };
  const common = (w, v) => [w.from, w.to].some(p => p.deviceId != null &&
    (key(p) === key(v.from) || key(p) === key(v.to)));
  const edges = w => w.points.slice(1).map((p, i) => [w.points[i], p]);
  const bounds = (d, s = 0) => {
    const { x, y, width, height } = d.box;
    return { l: x - s, r: x + width + s, t: y - s, b: y + height + s, id: d.id };
  };

  function check(s) {
    if (!Number.isFinite(s) || s < 3 || s > 30) throw Error('spacing must be 3..30');
  }

  // Wire colors follow the MATAS teaching convention: power, ground, buses, signals.
  function colorNames(names) {
    const lowered = (names || []).map(n => String(n ?? '').toLowerCase().trim());
    for (const [pattern, value] of [
      [/gnd|ground|земля|мінус|negative|^-$|^vss$/, 'black'],
      [/3[.,v]3/, 'orange'],
      [/5\s*[vв]|vcc|vdd|\bvin\b|\bvbus\b|живлення|плюс|positive|power|^\+$/, 'red'],
      [/\b(sda|scl|sdi|sdo|mosi|miso|sck|sclk|ss|cs|rx|tx|rxd|txd|spi|i2c)\d*\b/, 'blue'],
      [/^a\d+|analog|аналог/, 'yellow'],
    ]) if (lowered.some(n => pattern.test(n))) return value;
    return 'green';
  }
  function color(a, b) {
    return colorNames([a?.terminal, b?.terminal]);
  }

  // Recolor by electrical net, not just by pin names: a cathode chain wired to a board
  // GND pin is a ground bus (black), a reset chain wired to VCC is a power bus (red).
  function recolor(model) {
    const { wires } = model;
    const parent = new Map();
    const names = new Map();
    const find = k => {
      let r = k;
      while (parent.get(r) !== r) r = parent.get(r);
      while (parent.get(k) !== r) { const next = parent.get(k); parent.set(k, r); k = next; }
      return r;
    };
    const add = p => {
      if (!p || p.deviceId == null) return null;
      const k = key(p);
      if (!parent.has(k)) { parent.set(k, k); names.set(k, p.terminal); }
      return k;
    };
    for (const w of wires) {
      const a = add(w.from), b = add(w.to);
      if (!a || !b) continue;
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent.set(ra, rb);
    }
    const nets = new Map();
    for (const [k, name] of names) {
      const r = find(k);
      if (!nets.has(r)) nets.set(r, []);
      nets.get(r).push(name);
    }
    for (const w of wires) {
      if (w.fixed) continue;
      const a = w.from?.deviceId != null ? key(w.from) : null;
      const b = w.to?.deviceId != null ? key(w.to) : null;
      const r = a && parent.has(a) ? find(a) : b && parent.has(b) ? find(b) : null;
      w.color = colorNames([...(r ? nets.get(r) || [] : []), w.from?.terminal, w.to?.terminal]);
    }
    return wires;
  }

  function compact(points) {
    const out = [];
    for (const p of points) {
      if (out.length && same(out.at(-1), p)) continue;
      const a = out.at(-2), b = out.at(-1);
      if (a && ((Math.abs(a.x - b.x) < EPS && Math.abs(b.x - p.x) < EPS) ||
                (Math.abs(a.y - b.y) < EPS && Math.abs(b.y - p.y) < EPS))) out.pop();
      out.push(p);
    }
    return out;
  }

  const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  function intersects(a, b, c, d) {
    return cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0;
  }
  function hits(a, b, { l, r, t, b: bottom }) {
    const inside = p => p.x > l && p.x < r && p.y > t && p.y < bottom;
    const corners = [{ x: l, y: t }, { x: r, y: t }, { x: r, y: bottom }, { x: l, y: bottom }];
    return inside(a) || inside(b) || corners.some((p, i) => intersects(a, b, p, corners[(i + 1) % 4]));
  }
  // Orthogonal-safe test: catches a segment that starts on a box edge and crosses the interior.
  function entersBox(a, b, box) {
    const { l, r, t, b: bottom } = box;
    if (Math.abs(a.x - b.x) < EPS) {
      const lo = Math.min(a.y, b.y), hi = Math.max(a.y, b.y);
      return a.x > l + EPS && a.x < r - EPS && Math.min(hi, bottom) - Math.max(lo, t) > EPS;
    }
    if (Math.abs(a.y - b.y) < EPS) {
      const lo = Math.min(a.x, b.x), hi = Math.max(a.x, b.x);
      return a.y > t + EPS && a.y < bottom - EPS && Math.min(hi, r) - Math.max(lo, l) > EPS;
    }
    return hits(a, b, box);
  }
  const insideStrict = (p, { l, r, t, b }) =>
    p.x > l + EPS && p.x < r - EPS && p.y > t + EPS && p.y < b - EPS;

  // A terminal normally leaves its component straight out of the edge it sits on, so
  // wires never hug a body. Only when an overlapping neighbour blocks that stub do we
  // fall back to a sideways exit that clears the overlap.
  function ports(pin, owner, boxes, s) {
    if (!owner?.box) return [{ x: pin.x, y: pin.y, axis: null, len: 0 }];
    const { l, r, t, b: bottom } = bounds(owner);
    const ownBox = { l, r, t, b: bottom };
    const others = boxes.filter(b => b.id !== owner.id);
    const dist = [pin.y - t, bottom - pin.y, pin.x - l, r - pin.x];
    const minDist = Math.min(...dist);
    const strictlyInside = insideStrict(pin, ownBox);
    const nearestDir = dist.indexOf(minDist);
    const edgeDirs = dist.map((d, i) => (d <= minDist + 0.75 ? i : -1)).filter(i => i >= 0);
    const preferredDirs = minDist <= 0.75 || strictlyInside ? edgeDirs : [nearestDir];
    const make = (dir, clear) => {
      if (dir === 0) return { x: pin.x, y: Math.min(t, pin.y) - clear, axis: 1 };
      if (dir === 1) return { x: pin.x, y: Math.max(bottom, pin.y) + clear, axis: 1 };
      if (dir === 2) return { x: Math.min(l, pin.x) - clear, y: pin.y, axis: 0 };
      return { x: Math.max(r, pin.x) + clear, y: pin.y, axis: 0 };
    };
    const candidate = (dir, clear) => {
      const p = make(dir, clear);
      const len = Math.abs(p.x - pin.x) + Math.abs(p.y - pin.y);
      if (len < EPS) return null;
      if (!strictlyInside && entersBox(pin, p, ownBox)) return null;
      const blocked = others.some(box => !insideStrict(pin, box) && entersBox(pin, p, box));
      const insideOther = others.some(box => insideStrict(p, box));
      return { x: p.x, y: p.y, axis: dir < 2 ? 1 : 0, len, blocked, insideOther };
    };
    const clears = [s, Math.max(s / 2, 1), 1];
    for (const dir of preferredDirs) {
      for (const clear of clears) {
        const p = candidate(dir, clear);
        if (p && !p.blocked && !p.insideOther) return [p];
      }
    }
    // Fallback for pins that sit inside an overlapping component: pick the shortest
    // direction whose port is already outside every other outline.
    let best = null;
    for (const dir of [0, 1, 2, 3]) {
      for (const clear of clears) {
        const p = candidate(dir, clear);
        if (!p) continue;
        const score = p.len + (p.blocked && !p.insideOther ? 1e4 : 0) + (p.insideOther ? 1e3 : 0);
        if (!best || score < best.score) best = { ...p, score };
        break;
      }
    }
    return best ? [best] : [{ x: pin.x, y: pin.y, axis: null, len: 0 }];
  }

  // The stub from a pin to its exit port must also respect existing wires; otherwise two
  // neighbouring pins on the same edge would share a segment invisibly to the path search.
  function stubCost(pin, port, used, s) {
    let cost = port.len;
    if (!port.len) return cost;
    const vertical = Math.abs(pin.y - port.y) > EPS;
    const close = Math.max(2, s / 2);
    for (const { a: c, b: d, shared } of used) {
      const lineVertical = Math.abs(c.x - d.x) < EPS;
      if (vertical === lineVertical) {
        const axis = vertical ? 'x' : 'y', along = vertical ? 'y' : 'x';
        const gap = Math.abs(pin[axis] - c[axis]);
        if (gap >= s - 0.01) continue;
        const overlap = Math.min(Math.max(pin[along], port[along]), Math.max(c[along], d[along])) -
          Math.max(Math.min(pin[along], port[along]), Math.min(c[along], d[along]));
        if (overlap <= EPS) continue;
        if (gap < 0.01) {
          if (shared) cost = Math.min(cost, port.len * 0.05 + Math.max(0, port.len - overlap));
          else cost += OVERLAP * overlap;
        } else if (!shared && gap < close - 0.01) cost += CLOSE_COST * overlap;
        else cost += (shared ? 3 : NEAR) * overlap;
      } else if (!shared && intersects(c, d, pin, port)) {
        cost += CROSS;
      }
    }
    return cost;
  }

  // A* on compressed Cartesian tracks. Arrival direction is part of the state so
  // bends, crossings and parallel spacing are all charged in one pass.
  function path(starts, ends, boxes, used, s) {
    const bend = s * BEND_FACTOR;
    const xs = new Set(), ys = new Set();
    const addPoint = p => { xs.add(p.x); ys.add(p.y); };
    for (const p of starts) addPoint(p);
    for (const p of ends) addPoint(p);
    for (const box of boxes) {
      const { l, r, t, b } = box;
      xs.add(Math.floor(l - s));
      xs.add(Math.ceil(r + s));
      ys.add(Math.floor(t - s));
      ys.add(Math.ceil(b + s));
      if (box.center) addPoint(box.center);
    }
    const mid = Math.max(2, s / 2);
    for (const { a, b } of used) {
      addPoint(a); addPoint(b);
      if (Math.abs(a.x - b.x) < EPS) {
        xs.add(a.x - s); xs.add(a.x + s); xs.add(a.x - mid); xs.add(a.x + mid);
      }
      if (Math.abs(a.y - b.y) < EPS) {
        ys.add(a.y - s); ys.add(a.y + s); ys.add(a.y - mid); ys.add(a.y + mid);
      }
    }
    const X = [...xs].sort((a, b) => a - b), Y = [...ys].sort((a, b) => a - b);
    const width = X.length, height = Y.length, size = width * height;
    if (size > 400000) throw Error('Routing grid too large. Route a smaller circuit or increase spacing.');
    const xIndex = new Map(X.map((v, i) => [v, i]));
    const yIndex = new Map(Y.map((v, i) => [v, i]));

    // Split placed wires once, then price every grid edge up front: the search itself
    // only does typed-array lookups and heap operations, which keeps it fast in the page.
    const hLines = [], vLines = [];
    for (const { a, b, shared } of used) {
      if (Math.abs(a.y - b.y) < EPS) hLines.push({ y: a.y, lo: Math.min(a.x, b.x), hi: Math.max(a.x, b.x), shared });
      else if (Math.abs(a.x - b.x) < EPS) vLines.push({ x: a.x, lo: Math.min(a.y, b.y), hi: Math.max(a.y, b.y), shared });
    }
    // vertical=false prices horizontal moves along a row; vertical=true prices moves along a column.
    function edgeCosts(coords, tracks, vertical) {
      const n = coords.length - 1, out = new Float64Array(n * tracks.length);
      const parallel = vertical ? vLines : hLines;
      const crossing = vertical ? hLines : vLines;
      const close = Math.max(2, s / 2);
      for (let ti = 0; ti < tracks.length; ti++) {
        const k = tracks[ti];
        const spans = boxes.filter(d => vertical ? k > d.l + 0.01 && k < d.r - 0.01 : k > d.t + 0.01 && k < d.b - 0.01)
          .map(d => vertical ? [d.t, d.b] : [d.l, d.r]);
        const near = [];
        for (const line of parallel) {
          const gap = Math.abs(k - (vertical ? line.x : line.y));
          if (gap < s - 0.01) near.push({ lo: line.lo, hi: line.hi, gap, shared: line.shared });
        }
        const cross = crossing.filter(line => k >= line.lo - EPS && k <= line.hi + EPS);
        for (let ei = 0; ei < n; ei++) {
          const lo = coords[ei], hi = coords[ei + 1];
          let cost = 0, factor = 1;
          for (const [a, b] of spans) {
            if (hi > a && lo < b) cost += OBSTACLE * (Math.min(hi, b) - Math.max(lo, a));
          }
          for (const line of near) {
            if (hi <= line.lo + EPS || lo >= line.hi - EPS) continue;
            if (line.gap < 0.01) {
              if (line.shared) factor = Math.min(factor, 0.05);
              else factor = Math.max(factor, OVERLAP);
            } else {
              const cost = line.shared ? 3 : line.gap < close - 0.01 ? CLOSE_COST : NEAR;
              factor = Math.max(factor, cost);
            }
          }
          for (const line of cross) {
            if (line.shared) continue;
            const at = vertical ? line.y : line.x;
            if (Math.abs(lo - at) < EPS || Math.abs(hi - at) < EPS) cost += CROSS;
          }
          out[ti * n + ei] = cost + (hi - lo) * factor;
        }
      }
      return out;
    }
    const hN = width - 1, vN = height - 1;
    const hEdge = edgeCosts(X, Y, false);
    const vEdge = edgeCosts(Y, X, true);

    const costs = new Float64Array(size * 2).fill(Infinity);
    const prev = new Int32Array(size * 2).fill(-1);
    const startFor = new Map();
    let heapI = new Int32Array(1024), heapC = new Float64Array(1024), heapN = 0, heapCap = 1024;
    function push(i, c) {
      if (heapN === heapCap) {
        heapCap *= 2;
        const ni = new Int32Array(heapCap); ni.set(heapI); heapI = ni;
        const nc = new Float64Array(heapCap); nc.set(heapC); heapC = nc;
      }
      let k = heapN++;
      while (k && heapC[(k - 1) >> 1] > c) {
        heapI[k] = heapI[(k - 1) >> 1];
        heapC[k] = heapC[(k - 1) >> 1];
        k = (k - 1) >> 1;
      }
      heapI[k] = i;
      heapC[k] = c;
    }
    // Manhattan lower bound to the exit ports plus the turn cost when arriving on the
    // wrong axis. Weighted by A_WEIGHT, it keeps the search in a narrow corridor.
    const portBase = p => p.cost ?? p.len;
    const targets = [];
    const endsByNode = new Map();
    for (const p of ends) {
      const xi = xIndex.get(p.x), yi = yIndex.get(p.y);
      if (xi === undefined || yi === undefined) continue;
      const n = xi + width * yi;
      targets.push({ x: p.x, y: p.y, base: portBase(p), axis: p.axis });
      if (!endsByNode.has(n)) endsByNode.set(n, []);
      endsByNode.get(n).push(p);
    }
    const heuristic = (x, y, axis) => {
      let h = Infinity;
      for (const t of targets) {
        const d = Math.abs(x - t.x) + Math.abs(y - t.y) + t.base + (t.axis == null || t.axis === axis ? 0 : bend);
        if (d < h) h = d;
      }
      return h * A_WEIGHT;
    };
    if (!targets.length) throw Error('No route');
    for (const p of starts) {
      const xi = xIndex.get(p.x), yi = yIndex.get(p.y);
      if (xi === undefined || yi === undefined) continue;
      const n = xi + width * yi;
      const base = p.cost ?? p.len;
      for (const axis of p.axis == null ? [0, 1] : [p.axis]) {
        const state = n * 2 + axis;
        if (base < costs[state]) {
          costs[state] = base;
          prev[state] = -1;
          push(state, base + heuristic(p.x, p.y, axis));
          startFor.set(state, p);
        }
      }
    }
    let best = Infinity, bestState = -1;
    while (heapN) {
      const i = heapI[0], f = heapC[0];
      const last = --heapN;
      if (last) {
        const li = heapI[last], lc = heapC[last];
        let k = 0;
        while (2 * k + 1 < last) {
          let child = 2 * k + 1;
          if (child + 1 < last && heapC[child + 1] < heapC[child]) child++;
          if (heapC[child] >= lc) break;
          heapI[k] = heapI[child];
          heapC[k] = heapC[child];
          k = child;
        }
        heapI[k] = li;
        heapC[k] = lc;
      }
      if (f >= best) break;
      const n = i >> 1, x = n % width, y = (n - x) / width, axis = i & 1;
      const c = costs[i];
      const here = heuristic(X[x], Y[y], axis);
      if (f > c + here + 1e-7) continue;
      const targetsAt = endsByNode.get(n);
      if (targetsAt) {
        for (const p of targetsAt) {
          const total = c + portBase(p) + (p.axis == null || p.axis === axis ? 0 : bend);
          if (total < best) { best = total; bestState = i; }
        }
        // With a consistent heuristic the first goal popped is optimal; the weighted
        // variant accepts that first goal as its bounded-suboptimal answer.
        if (bestState >= 0) break;
      }
      const turnH = axis === 0 ? 0 : bend, turnV = axis === 1 ? 0 : bend;
      if (x) {
        const id = (n - 1) * 2, nc = c + turnH + hEdge[y * hN + x - 1];
        if (nc < costs[id]) { costs[id] = nc; prev[id] = i; push(id, nc + heuristic(X[x - 1], Y[y], 0)); }
      }
      if (x + 1 < width) {
        const id = (n + 1) * 2, nc = c + turnH + hEdge[y * hN + x];
        if (nc < costs[id]) { costs[id] = nc; prev[id] = i; push(id, nc + heuristic(X[x + 1], Y[y], 0)); }
      }
      if (y) {
        const id = (n - width) * 2 + 1, nc = c + turnV + vEdge[x * vN + y - 1];
        if (nc < costs[id]) { costs[id] = nc; prev[id] = i; push(id, nc + heuristic(X[x], Y[y - 1], 1)); }
      }
      if (y + 1 < height) {
        const id = (n + width) * 2 + 1, nc = c + turnV + vEdge[x * vN + y];
        if (nc < costs[id]) { costs[id] = nc; prev[id] = i; push(id, nc + heuristic(X[x], Y[y + 1], 1)); }
      }
    }
    if (bestState < 0) throw Error('No route');
    const nodes = [];
    let cur = bestState, startPort = starts[0];
    while (cur >= 0) {
      nodes.push(cur >> 1);
      const from = prev[cur];
      if (from < 0) {
        if (startFor.has(cur)) startPort = startFor.get(cur);
        break;
      }
      cur = from;
    }
    nodes.reverse();
    const result = nodes.map(n => ({ x: X[n % width], y: Y[(n / width) | 0] }));
    // The starting port itself is already in the path; make sure it is exact.
    result[0] = { x: startPort.x, y: startPort.y };
    return result;
  }

  function plot({ devices, wires }, s, id, bends, order) {
    check(s);
    const rawBoxes = devices.filter(d => d.box).map(d => bounds(d));
    const inflate = Math.min(s / 2, 1.5);
    const boxes = rawBoxes.map(b => ({
      ...b, l: b.l - inflate, r: b.r + inflate, t: b.t - inflate, b: b.b + inflate,
    }));
    const owner = p => devices.find(d => d.id === p.deviceId);
    const active = w => !w.fixed && (id == null || w.id === id);
    const done = wires.filter(w => !active(w));
    const length = w => Math.abs(first(w).x - last(w).x) + Math.abs(first(w).y - last(w).y);
    const jobs = wires.filter(active);
    // An empty bend list means "clear my manual bends and route automatically".
    if (Array.isArray(bends) && !bends.length) bends = undefined;
    if (bends !== undefined && (!Array.isArray(bends) || bends.length > 256 || !bends.every(valid))) {
      throw Error('Invalid bends');
    }
    // Every terminal already used by a wire becomes a small keep-out pad for other
    // nets, so a trace can never run across a pin it is not connected to.
    const allPins = new Map();
    for (const w of wires) {
      for (const [pin, p] of [[w.from, first(w)], [w.to, last(w)]]) {
        const k = key(pin);
        if (!allPins.has(k) && valid(p)) allPins.set(k, { k, x: p.x, y: p.y });
      }
    }
    const pad = PIN_PAD > 0 ? Math.min(PIN_PAD, s / 2) : 0;
    const pinObstacles = w => {
      if (!pad) return [];
      const skip = new Set([key(w.from), key(w.to)]);
      return [...allPins.values()].filter(p => !skip.has(p.k)).map(p => ({
        l: p.x - pad, r: p.x + pad, t: p.y - pad, b: p.y + pad, center: { x: p.x, y: p.y },
      }));
    };
    if (order) jobs.sort((a, b) => order * (length(a) - length(b)));
    for (const w of jobs) {
      const a = first(w), b = last(w);
      if (bends !== undefined) {
        w.points = [a, ...bends.map(p => ({ x: p.x, y: p.y })), b];
      } else {
        const used = done.flatMap(v => edges(v).map(([a, b]) => ({
          a, b, shared: common(w, v) && w.color === v.color,
        })));
        const withCost = (pin, dev) => ports(pin, dev, boxes, s)
          .map(p => ({ ...p, cost: stubCost(pin, p, used, s) }));
        const startPorts = withCost(a, owner(w.from));
        const endPorts = withCost(b, owner(w.to));
        const middle = path(startPorts, endPorts, [...boxes, ...pinObstacles(w)], used, s);
        w.points = compact([a, ...middle, b]);
        if (w.points.length < 2) w.points = [a, b];
      }
      done.push(w);
    }
  }

  function score(model, s, id) {
    const { wires } = model;
    const c = validate(model, s).counts;
    let length = 0, bends = 0;
    for (const w of wires) {
      if (id != null && w.id !== id) continue;
      for (const [a, b] of edges(w)) length += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
      bends += Math.max(0, w.points.length - 2);
    }
    return c.obstructions * 3000 + c.overlaps * 1000 + c.pinHits * 400 + c.close * 120 +
      c.crossings * 40 + c.diagonals * 5000 + length + bends * 6;
  }

  const HARD = new Set(['diagonals', 'overlaps', 'close', 'obstructions', 'pinHits']);
  const hardCount = v => v.counts.diagonals + v.counts.overlaps + v.counts.close +
    v.counts.obstructions + v.counts.pinHits;
  function rank(model, s, id) {
    const v = validate(model, s);
    const hard = hardCount(v);
    return { v, hard, key: [hard ? 1 : 0, hard, v.counts.crossings, score(model, s, id)] };
  }
  const better = (a, b) => {
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > EPS) return a[i] < b[i];
    return false;
  };

  function route(model, s = 5, id, bends) {
    check(s);
    if (Array.isArray(bends) && !bends.length) bends = undefined;
    const { wires } = model;
    const original = wires.map(w => w.points.map(p => ({ x: p.x, y: p.y })));
    const restore = () => wires.forEach((w, i) => { w.points = original[i].map(p => ({ ...p })); });
    let best = null;
    const consider = (pitch, order) => {
      restore();
      plot(model, pitch, id, bends, order);
      const r = rank(model, s, id);
      if (!best || better(r.key, best.rank.key)) {
        best = { pitch, rank: r, points: wires.map(w => w.points.map(p => ({ ...p }))) };
      }
      return r;
    };
    if (id != null || bends !== undefined) {
      // Single-wire/manual edits: one deterministic pass with the requested spacing.
      consider(s, 0);
    } else {
      const firstOrder = wires.length > 80 ? 1 : 0;
      const first = consider(s, firstOrder);
      if (first.hard > 0) {
        // Dense boards are sensitive to pitch and construction order: sample a few
        // pitches and keep the tidiest result, preferring the requested spacing on ties.
        for (const pitch of [4, 3, 5, 6]) {
          if (pitch !== s && pitch >= 3 && pitch <= 30 && best.rank.hard > 0) consider(pitch, firstOrder);
        }
        if (best.rank.hard > 0) consider(best.pitch, firstOrder === 0 ? 1 : 0);
      }
    }
    restore();
    wires.forEach((w, i) => { w.points = best.points[i].map(p => ({ ...p })); });
    if (id != null || bends !== undefined) return;
    // Rip-up pass: re-route only wires named in a hard issue, one at a time against the
    // finished harness, and keep a new path only when the whole board improves.
    const tried = new Set();
    for (let round = 0; round < 3; round++) {
      const issues = validate(model, s).issues.filter(i => HARD.has(i.type));
      if (!issues.length) break;
      const span = w => Math.abs(first(w).x - last(w).x) + Math.abs(first(w).y - last(w).y);
      const ids = new Set();
      for (const issue of issues) {
        ids.add(issue.id);
        if (issue.other) ids.add(issue.other);
      }
      const jobs = wires.filter(w => !w.fixed && ids.has(w.id) && !tried.has(w.id))
        .sort((a, b) => span(b) - span(a));
      if (!jobs.length) break;
      let accepted = 0;
      for (const w of jobs) {
        tried.add(w.id);
        const old = w.points;
        const before = rank(model, s, null);
        try {
          plot(model, best.pitch, w.id, undefined, 0);
          const after = rank(model, s, null);
          if (better(after.key, before.key)) accepted++;
          else w.points = old;
        } catch {
          w.points = old;
        }
      }
      if (!accepted) break;
    }
  }

  const isBoard = d => /arduino|uno|micro:bit|board|plc|mcu/i.test(String(d.typeName || ''));

  // Layout: keep a readable arrangement (clusters, shapes, signal flow) intact and only
  // separate overlapping bodies; a badly piled board falls back to a connectivity-driven
  // layered placement (BFS levels from the main hub, barycenter ordering inside rows).
  function organize({ devices, wires }, s = 5) {
    check(s);
    if (wires.some(w => w.fixed) || devices.some(d => !d.box || !valid(d.position) || /breadboard/i.test(d.typeName))) {
      throw Error('Layout needs free-standing components with known dimensions');
    }
    if (!devices.length) return [];
    const moves = [];
    const shift = (d, dx, dy) => {
      if (Math.abs(dx) < EPS && Math.abs(dy) < EPS) return;
      d.box.x += dx; d.box.y += dy;
      d.position.x += dx; d.position.y += dy;
      for (const w of wires) {
        for (const [pin, p] of [[w.from, first(w)], [w.to, last(w)]]) {
          if (pin.deviceId === d.id) { p.x += dx; p.y += dy; }
        }
      }
      const m = moves.find(x => x.id === d.id);
      if (m) { m.x = d.position.x; m.y = d.position.y; }
      else moves.push({ id: d.id, x: d.position.x, y: d.position.y });
    };
    const overlapOf = (a, b) => {
      const ox = Math.min(a.box.x + a.box.width, b.box.x + b.box.width) - Math.max(a.box.x, b.box.x);
      const oy = Math.min(a.box.y + a.box.height, b.box.y + b.box.height) - Math.max(a.box.y, b.box.y);
      return ox > 0.01 && oy > 0.01 ? [ox, oy] : null;
    };
    const degree = new Map(devices.map(d => [d.id, 0]));
    for (const w of wires) {
      if (w.from.deviceId !== w.to.deviceId) {
        degree.set(w.from.deviceId, (degree.get(w.from.deviceId) || 0) + 1);
        degree.set(w.to.deviceId, (degree.get(w.to.deviceId) || 0) + 1);
      }
    }

    const layered = () => {
      const ids = devices.map(d => d.id);
      const adj = new Map(ids.map(id => [id, new Map()]));
      for (const w of wires) {
        const u = w.from.deviceId, v = w.to.deviceId;
        if (u && v && u !== v && adj.has(u) && adj.has(v)) {
          adj.get(u).set(v, (adj.get(u).get(v) || 0) + 1);
          adj.get(v).set(u, (adj.get(v).get(u) || 0) + 1);
        }
      }
      const root = [...devices].sort((a, b) =>
        (isBoard(b) ? 1 : 0) - (isBoard(a) ? 1 : 0) ||
        degree.get(b.id) - degree.get(a.id) || ids.indexOf(a.id) - ids.indexOf(b.id))[0];
      const level = new Map([[root.id, 0]]);
      let frontier = [root.id];
      while (frontier.length) {
        const next = [];
        for (const id of frontier) {
          const nbrs = [...adj.get(id).keys()].sort((a, b) =>
            degree.get(b) - degree.get(a) || ids.indexOf(a) - ids.indexOf(b));
          for (const n of nbrs) if (!level.has(n)) { level.set(n, level.get(id) + 1); next.push(n); }
        }
        frontier = next;
      }
      const maxLevel = Math.max(0, ...level.values());
      for (const d of devices) if (!level.has(d.id)) level.set(d.id, maxLevel + 1);
      const rows = new Map();
      for (const d of devices) {
        const l = level.get(d.id);
        if (!rows.has(l)) rows.set(l, []);
        rows.get(l).push(d);
      }
      const levels = [...rows.keys()].sort((a, b) => a - b);
      const gap = Math.max(6, s * 3);
      const centerBase = devices.reduce((sum, d) => sum + d.box.x + d.box.width / 2, 0) / devices.length;
      const placed = new Map();
      const starts = new Map();
      // Order rows against already placed neighbours (barycenter), then place them.
      for (const l of levels) {
        const row = rows.get(l);
        const bary = d => {
          let sum = 0, n = 0;
          for (const [nid, wt] of adj.get(d.id)) {
            if (placed.has(nid)) { sum += placed.get(nid) * wt; n += wt; }
          }
          return n ? sum / n : d.box.x + d.box.width / 2;
        };
        row.sort((a, b) => (bary(a) - bary(b)) || (a.box.x - b.box.x) || (a.box.y - b.box.y));
        const total = row.reduce((sum, d) => sum + d.box.width, 0) + gap * (row.length - 1);
        let x = centerBase - total / 2;
        starts.set(l, x);
        for (const d of row) {
          placed.set(d.id, x + d.box.width / 2);
          x += d.box.width + gap;
        }
      }
      let top = Math.min(...devices.map(d => d.box.y));
      for (const l of levels) {
        const row = rows.get(l);
        const h = Math.max(...row.map(d => d.box.height));
        let x = starts.get(l);
        for (const d of row) {
          shift(d, Math.round(x - d.box.x), Math.round(top + (h - d.box.height) / 2 - d.box.y));
          x += d.box.width + gap;
        }
        top += h + Math.max(10, s * 5);
      }
    };

    let overlapping = 0;
    for (let i = 0; i < devices.length; i++) {
      for (let j = 0; j < i; j++) if (overlapOf(devices[i], devices[j])) overlapping++;
    }
    if (overlapping > Math.max(2, devices.length / 3)) {
      layered();
      return moves;
    }
    // Gentle separation: push the less connected (or right/lower) body just clear, so a
    // deliberate arrangement survives and only collisions are resolved.
    for (let iter = 0; iter < 80 && overlapping; iter++) {
      let movedAny = false;
      for (let i = 0; i < devices.length; i++) {
        for (let j = 0; j < i; j++) {
          const a = devices[i], b = devices[j];
          const ov = overlapOf(a, b);
          if (!ov) continue;
          const [ox, oy] = ov;
          const pad = 1;
          if (ox <= oy) {
            const ac = a.box.x + a.box.width / 2, bc = b.box.x + b.box.width / 2;
            const mover = Math.abs(ac - bc) > 0.01
              ? (ac > bc ? a : b)
              : ((degree.get(a.id) || 0) <= (degree.get(b.id) || 0) ? a : b);
            shift(mover, (mover === a ? (ac >= bc ? 1 : -1) : (bc >= ac ? 1 : -1)) * (ox + pad), 0);
          } else {
            const ac = a.box.y + a.box.height / 2, bc = b.box.y + b.box.height / 2;
            const mover = Math.abs(ac - bc) > 0.01
              ? (ac > bc ? a : b)
              : ((degree.get(a.id) || 0) <= (degree.get(b.id) || 0) ? a : b);
            shift(mover, 0, (mover === a ? (ac >= bc ? 1 : -1) : (bc >= ac ? 1 : -1)) * (oy + pad));
          }
          movedAny = true;
        }
      }
      overlapping = 0;
      for (let i = 0; i < devices.length; i++) {
        for (let j = 0; j < i; j++) if (overlapOf(devices[i], devices[j])) overlapping++;
      }
      if (!movedAny) break;
    }
    if (overlapping) {
      moves.length = 0;
      layered();
    }
    return moves;
  }

  const covers = (p, { l, r, t, b }) =>
    p.x >= l - EPS && p.x <= r + EPS && p.y >= t - EPS && p.y <= b + EPS;
  function segDistance(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    if (Math.abs(dx) < EPS) {
      const y = Math.max(Math.min(a.y, b.y), Math.min(Math.max(a.y, b.y), p.y));
      return Math.hypot(p.x - a.x, p.y - y);
    }
    if (Math.abs(dy) < EPS) {
      const x = Math.max(Math.min(a.x, b.x), Math.min(Math.max(a.x, b.x), p.x));
      return Math.hypot(p.x - x, p.y - a.y);
    }
    return Math.min(Math.hypot(p.x - a.x, p.y - a.y), Math.hypot(p.x - b.x, p.y - b.y));
  }

  function validate({ devices, wires }, s = 5) {
    check(s);
    const issues = [], boxes = devices.filter(d => d.box).map(d => bounds(d));
    const counts = {
      diagonals: 0, crossings: 0, overlaps: 0, close: 0, obstructions: 0, pinHits: 0, componentOverlaps: 0,
    };
    const seenIssues = new Set();
    function add(type, id, other, extra = '') {
      const pair = other != null
        ? [String(id), String(other)].sort().join('|')
        : `${id}`;
      const k = `${type}|${pair}|${extra}`;
      if (seenIssues.has(k)) return;
      seenIssues.add(k);
      counts[type]++;
      if (issues.length < 200) {
        const issue = other == null ? { type, id } : { type, id, other };
        if (extra && type === 'crossings') issue.at = extra;
        issues.push(issue);
      }
    }
    boxes.forEach((a, i) => {
      for (const b of boxes.slice(0, i)) {
        if (a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b) add('componentOverlaps', a.id, b.id);
      }
    });
    const pins = new Map();
    const wirePins = [], wireKeys = [];
    for (const w of wires) {
      const k0 = key(w.from), k1 = key(w.to);
      wireKeys.push([k0, k1]);
      wirePins.push(new Set([k0, k1]));
      for (const [pin, p] of [[w.from, first(w)], [w.to, last(w)]]) {
        const k = key(pin);
        if (!pins.has(k) && valid(p)) pins.set(k, { k, x: p.x, y: p.y });
      }
    }
    const pinList = [...pins.values()];
    const seen = [];
    const crossingAt = new Set();
    for (let wi = 0; wi < wires.length; wi++) {
      const w = wires[wi];
      const ownPins = wirePins[wi], [wk0, wk1] = wireKeys[wi];
      const p0 = first(w), p1 = last(w);
      const covered = boxes.map(box => covers(p0, box) || covers(p1, box));
      for (const [a, b] of edges(w)) {
        const horizontal = Math.abs(a.y - b.y) < EPS, vertical = Math.abs(a.x - b.x) < EPS;
        if (!horizontal && !vertical) add('diagonals', w.id);
        for (let bi = 0; bi < boxes.length; bi++) {
          if (covered[bi]) continue;
          const box = boxes[bi];
          if ((same(a, p0) && box.id === w.from.deviceId) ||
              (same(b, p1) && box.id === w.to.deviceId)) continue;
          if (entersBox(a, b, box)) add('obstructions', w.id, box.id);
        }
        const minX = Math.min(a.x, b.x) - 1, maxX = Math.max(a.x, b.x) + 1;
        const minY = Math.min(a.y, b.y) - 1, maxY = Math.max(a.y, b.y) + 1;
        for (const pin of pinList) {
          if (ownPins.has(pin.k)) continue;
          if (pin.x < minX || pin.x > maxX || pin.y < minY || pin.y > maxY) continue;
          if (segDistance(pin, a, b) < 1) add('pinHits', w.id, pin.k);
        }
        for (const [c, d, vi] of seen) {
          const vk = wireKeys[vi];
          if (wk0 === vk[0] || wk0 === vk[1] || wk1 === vk[0] || wk1 === vk[1]) continue;
          if (intersects(a, b, c, d)) {
            const denom = cross(c, d, a) - cross(c, d, b);
            const t = denom ? cross(c, d, a) / denom : 0;
            const x = a.x + t * (b.x - a.x), y = a.y + t * (b.y - a.y);
            // A bundle of wires on one trunk meets the same crossing point once; count
            // the visible crossing locations rather than every pair of wires.
            const loc = `${Math.round(x * 2) / 2},${Math.round(y * 2) / 2}`;
            if (!crossingAt.has(loc)) {
              crossingAt.add(loc);
              counts.crossings++;
              if (issues.length < 200) {
                issues.push({ type: 'crossings', id: w.id, other: wires[vi].id, at: [+x.toFixed(1), +y.toFixed(1)] });
              }
            }
          }
          if (horizontal && Math.abs(c.y - d.y) < EPS) {
            const gap = Math.abs(a.y - c.y);
            if (gap >= Math.max(2, s / 2) - 0.01) continue;
            const overlap = Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) -
              Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x));
            if (overlap > EPS) add(gap < 0.01 ? 'overlaps' : 'close', w.id, wires[vi].id);
          } else if (vertical && Math.abs(c.x - d.x) < EPS) {
            const gap = Math.abs(a.x - c.x);
            if (gap >= Math.max(2, s / 2) - 0.01) continue;
            const overlap = Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) -
              Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y));
            if (overlap > EPS) add(gap < 0.01 ? 'overlaps' : 'close', w.id, wires[vi].id);
          }
        }
        seen.push([a, b, wi]);
      }
    }
    // Crossings are a readability score, not a routing defect: a board can be tidy and
    // still need a few crossings. `ok` covers hard defects, `clean` also wants zero crossings.
    const hard = counts.diagonals + counts.overlaps + counts.close + counts.obstructions +
      counts.pinHits;
    return {
      ok: hard === 0,
      clean: hard === 0 && counts.crossings === 0,
      counts, issues, fixed: wires.filter(w => w.fixed).map(w => w.id),
    };
  }

  const api = { route, color, recolor, organize, validate };
  if (typeof window === 'undefined') module.exports = api;
  else window.matasRouting = api;
})();
