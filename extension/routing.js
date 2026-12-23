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
  function color(a, b) {
    const names = [a, b].map(p => String(p?.terminal ?? '').toLowerCase().trim());
    for (const [pattern, value] of [
      [/gnd|ground|земля|мінус|negative|^-$|^vss$/, 'black'],
      [/3[.,v]3/, 'orange'],
      [/5\s*[vв]|vcc|vdd|\bvin\b|\bvbus\b|живлення|плюс|positive|power|^\+$/, 'red'],
      [/\b(sda|scl|sdi|sdo|mosi|miso|sck|sclk|ss|cs|rx|tx|rxd|txd|spi|i2c)\d*\b/, 'blue'],
      [/^a\d+|analog|аналог/, 'yellow'],
    ]) if (names.some(n => pattern.test(n))) return value;
    return 'green';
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
        } else cost += (shared ? 3 : NEAR) * overlap;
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
    for (const { a, b } of used) {
      addPoint(a); addPoint(b);
      if (Math.abs(a.x - b.x) < EPS) { xs.add(a.x - s); xs.add(a.x + s); }
      if (Math.abs(a.y - b.y) < EPS) { ys.add(a.y - s); ys.add(a.y + s); }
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
              factor = Math.max(factor, line.shared ? 3 : NEAR);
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

  function route(model, s = 5, id, bends) {
    check(s);
    if (Array.isArray(bends) && !bends.length) bends = undefined;
    const { wires } = model;
    let best, bestScore = Infinity;
    // One construction pass in wire order is enough now that the rip-up pass below
    // cleans up the few wires that ended up crossing or hugging a neighbour.
    const orders = wires.length > 80 ? [1] : [0];
    for (const order of orders) {
      plot(model, s, id, bends, order);
      const cost = score(model, s, id);
      if (cost < bestScore) {
        bestScore = cost;
        best = wires.map(w => w.points.map(p => ({ x: p.x, y: p.y })));
      }
    }
    wires.forEach((w, i) => { w.points = best[i]; });
    if (id != null || bends !== undefined || wires.length > 60) return;
    // Rip-up pass: re-route only wires named in a current issue, one at a time against
    // the finished harness, and keep a new path only when the whole board improves.
    const span = w => Math.abs(first(w).x - last(w).x) + Math.abs(first(w).y - last(w).y);
    const tried = new Set();
    for (let round = 0; round < 2; round++) {
      const ids = new Set();
      for (const issue of validate(model, s).issues) {
        if (issue.type === 'componentOverlaps') continue;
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
        const before = score(model, s);
        try {
          plot(model, s, w.id, undefined, 0);
          if (score(model, s) < before - EPS) accepted++;
          else w.points = old;
        } catch {
          w.points = old;
        }
      }
      if (!accepted) break;
    }
  }

  function organize({ devices, wires }, s = 5) {
    check(s);
    if (wires.some(w => w.fixed) || devices.some(d => !d.box || !valid(d.position) || /breadboard/i.test(d.typeName))) {
      throw Error('Layout needs free-standing components with known dimensions');
    }
    const sorted = [...devices].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
    if (!sorted.length) return [];
    const count = Math.ceil(Math.sqrt(sorted.length));
    const left = Math.min(...devices.map(d => d.box.x));
    let top = Math.min(...devices.map(d => d.box.y));
    const moves = [];
    for (let i = 0; i < sorted.length; i += count) {
      const row = sorted.slice(i, i + count).sort((a, b) => a.position.x - b.position.x);
      let x = left;
      const h = Math.max(...row.map(d => d.box.height));
      for (const d of row) {
        const dx = Math.round(x - d.box.x), dy = Math.round(top + (h - d.box.height) / 2 - d.box.y);
        d.box.x += dx; d.box.y += dy;
        d.position.x += dx; d.position.y += dy;
        moves.push({ id: d.id, x: d.position.x, y: d.position.y });
        for (const w of wires) {
          for (const [pin, p] of [[w.from, first(w)], [w.to, last(w)]]) {
            if (pin.deviceId === d.id) { p.x += dx; p.y += dy; }
          }
        }
        x += d.box.width + s * 8;
      }
      top += h + s * 8;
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

  const api = { route, color, organize, validate };
  if (typeof window === 'undefined') module.exports = api;
  else window.matasRouting = api;
})();
