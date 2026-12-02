// Dithered pictures, one per section: almond blossom on the home page, a
// coffee cup for Work, a fountain pen for Text, a chef's hat for Food. Each is
// drawn in greys, then dithered as Obra Dinn does: Bayer on what the eye
// should land on, blue noise on everything else.
(function () {
  var root = document.documentElement;
  var PX = 2;

  // ---- colour ----

  function hex(name) {
    var v = getComputedStyle(root).getPropertyValue(name).trim();
    return [1, 3, 5].map(function (i) { return parseInt(v.slice(i, i + 2), 16); });
  }

  function brightness(c) { return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }

  function colours() {
    var bg = hex('--bg'), ink = hex('--ink');
    var inkIsLight = brightness(ink) > brightness(bg);
    return { bg: bg, ink: ink, light: inkIsLight ? ink : bg, dark: inkIsLight ? bg : ink };
  }

  // ---- dithering ----

  function bayer(n) {
    var m = [0], size = 1;
    while (size < n) {
      var s = size * 2, next = new Array(s * s);
      for (var y = 0; y < size; y++) {
        for (var x = 0; x < size; x++) {
          var v = m[y * size + x] * 4;
          next[y * s + x] = v;
          next[y * s + x + size] = v + 2;
          next[(y + size) * s + x] = v + 3;
          next[(y + size) * s + x + size] = v + 1;
        }
      }
      m = next;
      size = s;
    }
    return m.map(function (v) { return (v + 0.5) / (n * n); });
  }

  var BAYER = bayer(8);
  // 128×128 void-and-cluster blue noise, the size Obra Dinn uses. Shipped as
  // an image because the CSP allows same-origin images but not fetch.
  var BLUE = null;
  (function () {
    var img = new Image();
    img.onload = function () {
      var c = document.createElement('canvas');
      c.width = c.height = 128;
      var g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      var d = g.getImageData(0, 0, 128, 128).data;
      BLUE = new Float32Array(128 * 128);
      for (var i = 0; i < BLUE.length; i++) BLUE[i] = (d[i * 4] + 0.5) / 256;
      if (document.readyState !== 'loading') refresh();
    };
    img.src = '/static/bluenoise.png';
  })();

  // Each pixel is thresholded against a tiling map. A scene mask pins the map
  // to what moves (its colour is an id into `pins`, holding the pattern
  // offset) and picks Bayer for objects of interest, blue noise for the rest.
  function dither(lum, w, h, mask) {
    var out = new Uint8Array(w * h);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var i = y * w + x, mx = x, my = y, useBlue = !!BLUE;
        if (mask) {
          var pinned = mask.pins[(mask.data[i * 4 + 1] >> 4) | ((mask.data[i * 4 + 2] >> 4) << 4) | ((mask.data[i * 4] >> 4) << 8)] || mask.pins[0];
          mx = x - pinned.x;
          my = y - pinned.y;
          if (pinned.hot) useBlue = false;
        }
        var limit = useBlue ? BLUE[(my & 127) * 128 + (mx & 127)] : BAYER[(my & 7) * 8 + (mx & 7)];
        out[i] = lum[i] > limit ? 1 : 0;
      }
    }
    return out;
  }

  // Paints bits onto a w×h canvas: 1 -> on, 0 -> off, and 0s in `cover` stay
  // transparent. The bits may cover only a strip `bw` wide starting at column
  // x0; the rest of the canvas is left empty.
  var paintedAt = -1;
  function paint(canvas, w, h, x0, bw, bits, on, off, cover) {
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      paintedAt = -1;
    }
    var ctx = canvas.getContext('2d'), img = ctx.createImageData(bw, h), d = img.data;
    for (var i = 0; i < bits.length; i++) {
      var c = bits[i] ? on : off;
      if (!c || (cover && !cover[i])) continue;
      d[i * 4] = c[0];
      d[i * 4 + 1] = c[1];
      d[i * 4 + 2] = c[2];
      d[i * 4 + 3] = 255;
    }
    if (paintedAt !== x0) ctx.clearRect(0, 0, w, h);
    paintedAt = x0;
    ctx.putImageData(img, x0, 0);
  }

  // ---- noise ----

  function hash(x, y) {
    var n = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  }

  function smooth(a, b, v) {
    var t = Math.min(1, Math.max(0, (v - a) / (b - a)));
    return t * t * (3 - 2 * t);
  }

  // ---- pictures: one per section, standing on the page with no background ----
  // Each returns lum plus alpha; uncovered pixels stay transparent.

  var PICTURES = { '': 'almond', work: 'coffee', text: 'pen', food: 'hat' };
  // The cup and the hat stand in the middle of the banner, so only a strip that
  // wide (in canvas heights) is drawn, dithered and painted. The tree reaches
  // in from the edges and the pen goes wherever the pointer does: full width.
  var STRIP = { coffee: 1.3, hat: 1.9 };
  var SCENE_OF = { almond: almondScene, coffee: coffeeScene, pen: penScene, hat: hatScene };

  function pictureView() {
    return PICTURES[location.pathname.split('/')[1] || ''] || null;
  }

  var still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var pointer = { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5 };
  var stage = null, maskStage = null, local = null, lastFrame = 0;

  // Canvas pixels per u for a picture drawn as if 100 u were `rem` tall. The
  // pen and the hat keep their size this way while their banners are cut down
  // to fit them, so the picture sits the same distance from the page on every
  // section.
  function unit(rem) {
    return (parseFloat(getComputedStyle(root).fontSize) * rem) / PX / 100;
  }

  function rgb(v) {
    var c = Math.round(Math.max(0, Math.min(1, v)) * 255);
    return 'rgb(' + c + ',' + c + ',' + c + ')';
  }

  function vadd(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function vsub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function vmul(a, k) { return [a[0] * k, a[1] * k, a[2] * k]; }
  function vdot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function vcross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function vnorm(a) { var l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }

  function frameTime() {
    var now = performance.now(), dt = lastFrame ? Math.min(0.1, (now - lastFrame) / 1000) : 0;
    lastFrame = now;
    return dt;
  }

  // ---- Almond Blossom (Van Gogh, 1890), grown in 3D at the foot of the page ----
  // Units are u (100 u = canvas height); z runs away from the viewer.

  var almond = null, almondBorn = 0, petals = [];
  var windLevel = 0, windDir = 1, windPhase = 0, lastPointer = null;

  // How often limbs (not twigs) of different trunks cross on screen.
  function crossings(segs, W) {
    var limbs = segs.filter(function (sg) { return sg.level < 2; }).map(function (sg) {
      return [sg.a, sg.b].map(function (p) { return [W / 2 + ((p[0] - W / 2) * 220) / (220 + p[2]), 60 + ((p[1] - 60) * 220) / (220 + p[2])]; }).concat(sg.trunk);
    });
    function side(a, b, c) { return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); }
    var count = 0;
    for (var i = 0; i < limbs.length; i++) {
      for (var j = i + 1; j < limbs.length; j++) {
        var u = limbs[i], v = limbs[j];
        if (u[2] !== v[2] && side(u[0], u[1], v[0]) * side(u[0], u[1], v[1]) < 0 && side(v[0], v[1], u[0]) * side(v[0], v[1], u[1]) < 0) count++;
      }
    }
    return count;
  }

  // One tree a day: the date seeds ten candidates and the best one wins, so
  // every visitor sees the same tree until midnight.
  // Blossoms are counted in eight columns across the page: an empty column, a
  // crowded one, or a tree too thin or too dense overall all cost; so does
  // every crossing of two trunks' limbs past the first few.
  function growAlmond(W, day) {
    var base = hash(day.getFullYear(), day.getMonth() * 32 + day.getDate()), best = null, bestCost = Infinity;
    // Fewest buds in early March, when almonds flower; most at the end of summer.
    var doy = (day - new Date(day.getFullYear(), 0, 1)) / 864e5;
    var budding = 0.2 - 0.1 * Math.cos(((doy - 60) / 365) * Math.PI * 2);
    for (var c = 0; c < 10; c++) {
      var tree = growTree(W, 1 + Math.floor(hash(Math.floor(base * 1e9), c) * 2147483645), budding);
      var cols = [0, 0, 0, 0, 0, 0, 0, 0], mean = tree.blooms.length / 8 || 1;
      tree.blooms.forEach(function (bl) {
        var x = W / 2 + ((bl.c[0] - W / 2) * 220) / (220 + bl.c[2]);
        cols[Math.max(0, Math.min(7, Math.floor((x / W) * 8)))]++;
      });
      var cost = Math.abs(tree.blooms.length / (W * 0.25) - 1) + Math.max(0, crossings(tree.segs, W) - 4) * 0.15;
      cols.forEach(function (n) { cost += Math.abs(n - mean) / mean / 4; });
      if (cost < bestCost) {
        best = tree;
        bestCost = cost;
      }
    }
    // Grown: the last branch is out and the last blossom open.
    var grown = 0;
    best.segs.forEach(function (sg) { grown = Math.max(grown, sg.born + sg.dur); });
    best.blooms.forEach(function (bl) { grown = Math.max(grown, bl.born + 0.8); });
    return { W: W, day: day.toDateString(), segs: best.segs, blooms: best.blooms, grown: grown };
  }

  // As in the painting: long gnarled branches entering from the bottom and
  // spreading diagonally across, kinked at every node, side shoots alternating,
  // twigs ending in blossom. Every piece notes when it grows in.
  function growTree(W, seed, budding) {
    var segs = [], blooms = [], GROW = Math.max(45, W / 8);
    function rnd() {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    }
    function turn(d, a) {
      var c = Math.cos(a), s = Math.sin(a);
      return [d[0] * c - d[1] * s, d[0] * s + d[1] * c, d[2]];
    }
    // Crowding is judged where things land on screen (almondScene's projection),
    // on a coarse grid: branches kink toward open space, shoots thin out where
    // it is busy, and blossoms keep their distance.
    var CELL = 6, SPACE = 6, crowd = {}, placed = {};
    function screen(p) {
      var k = 220 / (220 + p[2]);
      return [W / 2 + (p[0] - W / 2) * k, 60 + (p[1] - 60) * k];
    }
    function key(q, i, j) { return (Math.floor(q[0] / CELL) + i) + ',' + (Math.floor(q[1] / CELL) + j); }
    function mark(p, amount) {
      var c = key(screen(p), 0, 0);
      crowd[c] = (crowd[c] || 0) + amount;
    }
    function density(p) {
      var q = screen(p), sum = 0;
      for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) sum += crowd[key(q, i, j)] || 0;
      return sum;
    }
    function bloom(at, reach, trunk, delay) {
      var c = vadd(at, [(rnd() - 0.5) * 5, (rnd() - 0.5) * 5, (rnd() - 0.5) * 6]), q = screen(c);
      // Only where the whole flower fits on the canvas, with room to sway.
      var room = (8 * 220) / (220 + c[2]) + 5;
      if (q[0] < room || q[0] > W - room || q[1] < room || q[1] > 100 - room) return;
      for (var i = -1; i <= 1; i++) {
        for (var j = -1; j <= 1; j++) {
          var near = placed[key(q, i, j)] || [];
          for (var m = 0; m < near.length; m++) if (Math.hypot(near[m][0] - q[0], near[m][1] - q[1]) < SPACE) return;
        }
      }
      (placed[key(q, 0, 0)] = placed[key(q, 0, 0)] || []).push(q);
      mark(c, 2);
      blooms.push({
        c: c,
        n: vnorm([(rnd() - 0.5) * 2, (rnd() - 0.5) * 2, -0.5 - rnd()]),
        r: 5 + rnd() * 3,
        bud: rnd() < budding,
        spin: rnd() * 6.28,
        reach: reach,
        trunk: trunk,
        born: delay + reach / GROW + 0.2 + rnd() * 0.9
      });
    }
    // Every branch grows a step at a time, in the order they appear on screen,
    // so open space goes to whichever gets there first, not to the first trunk.
    var tips = [];
    function sprout(p, dir, len, thick, level, reach, trunk, delay, steps) {
      var kink = rnd() < 0.5 ? -1 : 1;
      tips.push({ p: p, dir: dir, len: len, thick: thick, level: level, reach: reach, trunk: trunk, delay: delay, k: 0, steps: steps || [0, 5, 3][level], kink: kink, side: kink });
    }
    function step(t) {
      var p = t.p, dir = t.dir, len = t.len, level = t.level, reach = t.reach;
      var kink = (t.kink = -t.kink);
      var bend = 0.12 + rnd() * 0.2, seg = len * (0.8 + rnd() * 0.4);
      if (density(vadd(p, vmul(turn(dir, -kink * bend), seg))) + 2 < density(vadd(p, vmul(turn(dir, kink * bend), seg)))) kink = t.kink = -kink;
      dir = vnorm(vadd(turn(dir, kink * bend), [0, 0, (rnd() - 0.5) * 0.25]));
      // Stay inside the band: shy of the top and side edges, never back into the ground.
      var seen = screen(p);
      if (p[1] < 32) dir = vnorm(vadd(dir, [0, seen[1] < 20 ? 1 : 0.45, 0]));
      if (seen[0] < 15 && dir[0] < 0.3) dir = vnorm(vadd(dir, [0.5, 0, 0]));
      if (seen[0] > W - 15 && dir[0] > -0.3) dir = vnorm(vadd(dir, [-0.5, 0, 0]));
      if (p[1] > 80 && dir[1] > -0.2) dir = vnorm(vadd(dir, [0, -0.3, 0]));
      var q = vadd(p, vmul(dir, seg)), next = t.thick * (level ? 0.84 : 0.9), end = screen(q);
      // A limb about to leave the canvas stops short and flowers where it is;
      // trunks only once they are in, since they rise from beyond the edge.
      if ((level || t.k > 2) && (end[0] < 2 || end[0] > W - 2 || end[1] < 2 || end[1] > 98)) {
        t.k = t.steps;
        flower(t.p, t);
        return;
      }
      segs.push({ a: p, b: q, w: (t.thick + next) * 0.65, level: level, reach: reach, reach2: reach + seg, trunk: t.trunk, born: t.delay + reach / GROW, dur: seg / GROW });
      mark(vmul(vadd(p, q), 0.5), 1);
      mark(q, 1);
      reach += seg;
      if (level < 2 && t.k > 0 && rnd() < (level ? 0.5 : 0.7) * Math.max(0, 1 - density(q) / 16)) {
        t.side = -t.side;
        var spread = t.side * (0.6 + rnd() * 0.5), tilt = [0, 0, (rnd() - 0.5) * 0.8];
        if (density(vadd(q, vmul(turn(dir, -spread), len))) + 2 < density(vadd(q, vmul(turn(dir, spread), len)))) spread = -spread;
        sprout(q, vnorm(vadd(turn(dir, spread), tilt)), len * 0.6, next * 0.6, level + 1, reach, t.trunk, t.delay);
      }
      if (level >= 1 && rnd() < 0.5) bloom(q, reach, t.trunk, t.delay);
      t.p = q;
      t.dir = dir;
      t.thick = next;
      t.reach = reach;
      if (++t.k === t.steps) flower(q, t);
    }
    function flower(at, t) {
      for (var tip = 1 + Math.floor(rnd() * 2); tip > 0; tip--) bloom(at, t.reach, t.trunk, t.delay);
    }
    // A few long trunks, at least one leaning each way. Each enters from a
    // bottom corner, rises from the ground, or reaches in low from the side
    // edge, as the painting's do; some cross half the page, some most of it.
    var n = 2 + Math.floor(rnd() * Math.min(2, W / 250)), lean = rnd() < 0.5 ? -1 : 1;
    for (var i = 0; i < n; i++) {
      if (i === 1) lean = -lean;
      else if (i) lean = rnd() < 0.5 ? -1 : 1;
      var from = rnd(), edge = lean > 0 ? -8 : W + 8, at, dir;
      if (from < 0.35) {
        at = [edge, 100 + rnd() * 6];
        dir = [lean * (0.6 + rnd() * 0.3), -0.4 - rnd() * 0.4];
      } else if (from < 0.6) {
        at = [edge, 50 + rnd() * 35];
        dir = [lean, -0.1 - rnd() * 0.35];
      } else {
        at = [W * (lean > 0 ? 0.05 : 0.45) + W * rnd() * 0.5, 104];
        dir = [lean * (0.2 + rnd() * 0.6), -0.6 - rnd() * 0.4];
      }
      var steps = Math.max(6, Math.round((W * (0.4 + rnd() * 0.4)) / 15));
      sprout([at[0], at[1], -12 + rnd() * 50], vnorm([dir[0], dir[1], 0]), 13 + rnd() * 3, 3.5 + rnd() * 1.5, 0, 0, i, rnd() * 1.2, steps);
    }
    while (tips.length) {
      var at = 0;
      for (var j = 1; j < tips.length; j++) if (tips[j].delay + tips[j].reach / GROW < tips[at].delay + tips[at].reach / GROW) at = j;
      step(tips[at]);
      if (tips[at].k === tips[at].steps) tips.splice(at, 1);
    }
    return { segs: segs, blooms: blooms };
  }

  // A shared kit for pictures drawn with canvas paths: every shape also lands on
  // a mask, coloured with an id into `pins` (the offset that pins the dither
  // pattern to it, and whether it is an object of interest). Ids sit 16 levels
  // apart, because antialiased blending drifts a colour by a level or two.
  function canvasKit(w, h, scale) {
    if (!stage) stage = document.createElement('canvas');
    if (!maskStage) maskStage = document.createElement('canvas');
    [stage, maskStage].forEach(function (c) {
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
    });
    var ctx = stage.getContext('2d', { willReadFrequently: true });
    var mctx = maskStage.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, w, h);
    mctx.fillStyle = 'rgb(8,8,8)';
    mctx.fillRect(0, 0, w, h);
    var pin = { x: 0, y: 0, hot: false }, pins = [{ x: 0, y: 0, hot: false }], pinIds = { '0,0,false': 0 };
    function pinColour() {
      var key = Math.round(pin.x) + ',' + Math.round(pin.y) + ',' + pin.hot;
      var id = pinIds[key];
      if (id === undefined && pins.length < 4096) {
        id = pinIds[key] = pins.length;
        pins.push({ x: Math.round(pin.x), y: Math.round(pin.y), hot: pin.hot });
      }
      id = id || 0;
      return 'rgb(' + ((id >> 8) * 16 + 8) + ',' + ((id & 15) * 16 + 8) + ',' + (((id >> 4) & 15) * 16 + 8) + ')';
    }
    var pen = new Proxy(ctx, {
      get: function (target, key) {
        var value = target[key];
        if (typeof value !== 'function') return value;
        return function () {
          value.apply(ctx, arguments);
          mctx[key].apply(mctx, arguments);
        };
      },
      set: function (target, key, value) {
        ctx[key] = value;
        mctx[key] = key === 'fillStyle' || key === 'strokeStyle' ? pinColour() : value;
        return true;
      }
    });
    // Drawing helpers, in u: 100 u = canvas height unless the scene sets its own scale.
    var s = scale || h / 100;
    function trace(pts) {
      pen.beginPath();
      pen.moveTo(pts[0][0] * s, pts[0][1] * s);
      for (var i = 1; i < pts.length; i++) pen.lineTo(pts[i][0] * s, pts[i][1] * s);
      pen.closePath();
    }
    function rim(v, width) {
      if (v === null || v === undefined) return;
      pen.strokeStyle = rgb(v);
      pen.lineWidth = Math.max(1, (width || 0) * s);
      pen.stroke();
    }
    return {
      pen: pen,
      pin: pin,
      ctx: ctx,
      line: function (x1, y1, x2, y2, width, v) {
        pen.strokeStyle = rgb(v);
        pen.lineWidth = Math.max(0.8, width * s);
        pen.beginPath();
        pen.moveTo(x1 * s, y1 * s);
        pen.lineTo(x2 * s, y2 * s);
        pen.stroke();
      },
      // Anything under a pixel becomes one crisp pixel; antialiased specks dither away.
      dot: function (x, y, radius, v) {
        pen.fillStyle = rgb(v);
        if (radius * s < 0.9) {
          pen.fillRect(Math.round(x * s), Math.round(y * s), 1, 1);
          return;
        }
        pen.beginPath();
        pen.arc(x * s, y * s, radius * s, 0, Math.PI * 2);
        pen.fill();
      },
      poly: function (pts, v, edge, width) {
        trace(pts);
        pen.fillStyle = rgb(v);
        pen.fill();
        rim(edge, width);
      },
      // A polygon shaded by a linear gradient from `a` to `b`: stops are [offset, lum].
      shade: function (pts, a, b, stops, edge, width) {
        var g = ctx.createLinearGradient(a[0] * s, a[1] * s, b[0] * s, b[1] * s);
        stops.forEach(function (st) { g.addColorStop(st[0], rgb(st[1])); });
        trace(pts);
        pen.fillStyle = g;
        pen.fill();
        rim(edge, width);
      },
      read: function () {
        var data = ctx.getImageData(0, 0, w, h).data, lum = new Float32Array(w * h), alpha = new Float32Array(w * h);
        for (var i = 0; i < lum.length; i++) {
          lum[i] = data[i * 4] / 255;
          alpha[i] = data[i * 4 + 3] / 255;
        }
        return { lum: lum, alpha: alpha, mask: { data: mctx.getImageData(0, 0, w, h).data, pins: pins } };
      }
    };
  }

  function almondScene(w, h, t, ox, oy) {
    var kit = canvasKit(w, h), pen = kit.pen, pin = kit.pin;
    var s = h / 100, W = w / s, dt = frameTime(), react = !still;
    // Fog fades into the page; branches are dark on a light page, rimmed on a dark one.
    var PAGE = root.classList.contains('light') ? 1 : 0;
    var BR = PAGE ? [0.02, 0.16, 0.34] : [0.75, 0.3, 0.6];
    // A resize reshapes the tree in place; a new day grows it in from the ground.
    var day = new Date().toDateString();
    if (!almond || almond.W !== Math.round(W) || almond.day !== day) {
      if (almond && almond.day !== day) {
        almondBorn = 0;
        petals = [];
      }
      almond = growAlmond(Math.round(W), new Date());
    }
    if (!almondBorn) almondBorn = performance.now();
    var age = still ? Infinity : (performance.now() - almondBorn) / 1000;

    var line = kit.line, dot = kit.dot, poly = kit.poly;

    // The pointer is the wind: how fast it moves sets how hard it blows, the way
    // it moves sets the lean. The whole tree answers together, eased, no springs.
    var speed = 0, vx = 0;
    if (react && lastPointer && dt > 0) {
      vx = ((pointer.tx - lastPointer.x) * innerWidth) / dt;
      speed = Math.hypot(vx, ((pointer.ty - lastPointer.y) * innerHeight) / dt);
    }
    lastPointer = { x: pointer.tx, y: pointer.ty };
    var level = Math.min(1, speed / 2500);
    windLevel += (level - windLevel) * (1 - Math.pow(level > windLevel ? 0.03 : 0.5, dt));
    if (speed > 60) windDir += (vx / speed - windDir) * (1 - Math.pow(0.05, dt));
    windPhase += dt * (0.9 + windLevel * 4);

    var F = 220, CX = W / 2, CY = 60, CZ = 20;
    var LIGHT = vnorm([-0.5, -0.7, -0.5]);

    function project(p) {
      var k = F / (F + p[2]);
      return [CX + (p[0] - CX) * k, CY + (p[1] - CY) * k, p[2], k];
    }
    function fog(z) { return Math.max(0, Math.min(0.3, (z - 10) / 200)); }
    function mix(v, f) { return v + (PAGE - v) * f; }
    function pinTo(screen, home, hot) {
      pin.hot = hot;
      pin.x = Math.round((screen[0] - home[0]) * s);
      pin.y = Math.round((screen[1] - home[1]) * s);
    }
    // Every branch bends the same way, tips most, roots not at all; the flutter
    // quickens and widens as the wind picks up.
    function sway(reach, trunk) {
      var flex = Math.pow(reach / 100, 1.5), ph = trunk * 1.7 + reach * 0.04;
      return [
        flex * (Math.sin(windPhase + ph) * (1.2 + windLevel * 2) + windDir * windLevel * 7),
        flex * (Math.cos(windPhase * 0.8 + ph) * (0.5 + windLevel) + windLevel * 1.5),
        0
      ];
    }

    // Petals shaken loose by the wind, more the stronger it blows; they ride it,
    // then tumble down. In still air none fall, so the tree can come to rest.
    if (petals.length < 40 && windLevel > 0.05 && Math.random() < dt * (0.3 + windLevel * 8)) {
      var src = almond.blooms[Math.floor(Math.random() * almond.blooms.length)];
      if (!src.bud && age > src.born + 1) {
        petals.push({
          p: vadd(src.c, sway(src.reach, src.trunk)),
          v: [windDir * windLevel * 25, 4 + Math.random() * 3, (Math.random() - 0.5) * 4],
          spin: Math.random() * 6.28, spinV: 2 + Math.random() * 3, r: src.r * 0.5
        });
      }
    }
    petals = petals.filter(function (pt) {
      pt.v[0] += (windDir * windLevel * 25 - pt.v[0]) * 0.8 * dt;
      pt.p = vadd(pt.p, vmul([pt.v[0] + Math.sin(t * 2 + pt.spin) * 2, pt.v[1], pt.v[2]], dt));
      pt.spin += pt.spinV * dt * (1 + windLevel * 3);
      return pt.p[1] < 108 && pt.p[0] > -40 && pt.p[0] < W + 40;
    });

    // Growing in: each branch extends from its parent's tip, then its blossoms open.
    var items = [];
    almond.segs.forEach(function (sg) {
      var g = Math.min(1, (age - sg.born) / sg.dur);
      if (!(g > 0)) return;
      var end = vadd(sg.a, vmul(vsub(sg.b, sg.a), g));
      var a = project(vadd(sg.a, sway(sg.reach, sg.trunk))), b = project(vadd(end, sway(sg.reach + (sg.reach2 - sg.reach) * g, sg.trunk)));
      items.push({ z: (a[2] + b[2]) / 2, seg: sg, a: a, b: b, mid: vmul(vadd(sg.a, end), 0.5) });
    });
    almond.blooms.forEach(function (bl) {
      var o = Math.min(1, (age - bl.born) / 0.8);
      if (!(o > 0)) return;
      var c = vadd(bl.c, sway(bl.reach, bl.trunk));
      items.push({ z: project(c)[2], bloom: bl, c: c, open: 1 - Math.pow(1 - o, 3) });
    });
    petals.forEach(function (pt) { items.push({ z: project(pt.p)[2], petal: pt }); });
    items.sort(function (p, q) { return q.z - p.z; });

    // A petal: an ellipse in its own plane, projected point by point.
    function petal(c, n, angle, r, f) {
      var up = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      var u = vnorm(vcross(n, up)), v = vcross(n, u);
      var d = vadd(vmul(u, Math.cos(angle)), vmul(v, Math.sin(angle)));
      var e = vadd(vmul(u, -Math.sin(angle)), vmul(v, Math.cos(angle)));
      var pts = [];
      for (var j = 0; j < 10; j++) {
        var th = (j / 10) * Math.PI * 2;
        pts.push(project(vadd(c, vadd(vmul(d, r * 0.55 + r * 0.45 * Math.cos(th)), vmul(e, r * 0.32 * Math.sin(th))))));
      }
      var lit = 0.92 + 0.08 * Math.abs(vdot(n, LIGHT));
      poly(pts, mix(lit, f), mix(0.12, f));
    }

    pen.lineCap = 'round';
    items.forEach(function (it) {
      var f = fog(it.z);
      if (it.seg) {
        var sg = it.seg, k = (it.a[3] + it.b[3]) / 2, a = it.a, b = it.b;
        var mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        pinTo(mid, project(it.mid), false);
        line(a[0], a[1], b[0], b[1], (sg.w + 1.2) * k, mix(BR[0], f));
        line(a[0], a[1], b[0], b[1], sg.w * k, mix(BR[1], f));
        line(a[0] - 0.4 * k, a[1] - 0.4 * k, b[0] - 0.4 * k, b[1] - 0.4 * k, sg.w * 0.3 * k, mix(BR[2], f));
      } else if (it.bloom) {
        var bl = it.bloom, pc = project(it.c), r = bl.r * it.open;
        pinTo(pc, project(bl.c), true);
        if (bl.bud || it.open < 0.45) {
          var br = bl.bud ? r : bl.r * 0.45;
          dot(pc[0], pc[1], br * 0.5 * pc[3] + 0.4, mix(0.12, f));
          dot(pc[0], pc[1], br * 0.42 * pc[3], mix(0.95, f));
          dot(pc[0], pc[1] + br * 0.3 * pc[3], br * 0.2 * pc[3], mix(0.2, f));
        } else {
          for (var k2 = 0; k2 < 5; k2++) petal(it.c, bl.n, bl.spin + (k2 * Math.PI * 2) / 5, r, f);
          dot(pc[0], pc[1], r * 0.22 * pc[3], mix(0.15, f));
        }
      } else {
        var pt = it.petal, pp = project(pt.p);
        pin.hot = true;
        pin.x = Math.round(pp[0] * s);
        pin.y = Math.round(pp[1] * s);
        petal(pt.p, vnorm([Math.sin(pt.spin), Math.cos(pt.spin) * 0.6, -Math.cos(pt.spin)]), pt.spin, pt.r, f);
      }
    });
    pen.lineCap = 'butt';
    pin.hot = false;
    pin.x = pin.y = 0;
    var out = kit.read();
    out.busy = age < almond.grown || petals.length > 0 || windLevel > 0.02;
    return out;
  }

  // ---- fountain pen (Text): it writes a line of scribbled handwriting and
  // rests at its end. Pointed at, it lifts and writes where you move while
  // the line fades; left alone, it goes back and writes the line again. A
  // click lets a blot fall from the nib. Wet ink is Bayer; as it dries it
  // turns to blue noise and fades back into the page within a few seconds. ----

  var quill = { x: null, y: null, lift: 1, lean: 0, ink: [], blots: [], stroke: 0, s: 1, line: null, written: 0, phase: 'write', doneAt: 0 };
  var SCRIBBLE_SPEED = 90;

  // A line of illegible cursive: three short words of letters, each a turn of a
  // prolate cycloid. Tall letters loop at the top (an l, a b); short ones are
  // humps (an n, an m). Points carry their distance along the whole line, and
  // the word they belong to, so the pen lifts between words.
  function scribble(cx, base) {
    var pts = [], x = 0, at = 0, R = 1.3;
    [4, 2, 4].forEach(function (letters, word) {
      for (var li = 0; li < letters; li++) {
        var tall = hash(word * 13 + li, 7) < 0.35, H = tall ? 9 : 4.2, D = tall ? 3 : 1;
        for (var j = li ? 1 : 0; j <= 12; j++) {
          var th = Math.PI + (j / 12) * Math.PI * 2;
          // Slanted forward, as handwriting is.
          var up = (H * (1 + Math.cos(th))) / 2;
          var pt = { x: x + R * (th - Math.PI) - D * Math.sin(th) + up * 0.35, y: base - up, stroke: word, t: null };
          var prev = pts[pts.length - 1];
          if (prev) at += Math.hypot(pt.x - prev.x, pt.y - prev.y);
          pt.at = at;
          // A broad nib: heavier across its edge.
          pt.w = prev ? 0.9 + 0.8 * Math.abs(Math.sin(Math.atan2(pt.y - prev.y, pt.x - prev.x) + 0.8)) : 1;
          pts.push(pt);
        }
        x += R * Math.PI * 2;
      }
      x += 6;
    });
    // Centred on the handwriting itself: the pen overhangs to the right, the way
    // a signature sits over a printed name.
    var left = Infinity, right = -Infinity;
    pts.forEach(function (p) {
      left = Math.min(left, p.x);
      right = Math.max(right, p.x);
    });
    pts.forEach(function (p) { p.x += cx - (left + right) / 2; });
    return { pts: pts, total: at };
  }

  // Where the nib is `a` along the line, and whether it is in the air between words.
  function alongLine(line, a) {
    var pts = line.pts;
    for (var i = 1; i < pts.length; i++) {
      if (pts[i].at >= a) {
        var p = pts[i - 1], q = pts[i], f = (a - p.at) / (q.at - p.at || 1);
        return { x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f, air: p.stroke !== q.stroke };
      }
    }
    var end = pts[pts.length - 1];
    return { x: end.x, y: end.y, air: false };
  }

  // Wet, then drying, then gone: how far ink of this age has faded into the page.
  var INK_DRY = [0.5, 1.5], INK_GONE = [2, 3.5];
  function inkFade(age) { return 0.4 * smooth(INK_DRY[0], INK_DRY[1], age) + 0.6 * smooth(INK_GONE[0], INK_GONE[1], age); }

  function penScene(w, h, t) {
    var s = unit(15), kit = canvasKit(w, h, s), pen = kit.pen, pin = kit.pin, line = kit.line, dot = kit.dot, poly = kit.poly;
    var W = w / s, base = h / s - 8, dt = frameTime(), react = !still, now = performance.now() / 1000;
    var PAGE = root.classList.contains('light') ? 1 : 0, INK = PAGE ? 0.03 : 0.97, EDGE = PAGE ? 0.02 : 0.75;
    // A black pen on a light page, a silver one on a dark page.
    var BODY = PAGE ? 0.14 : 0.5, SHINE = PAGE ? 0.62 : 0.95;
    var q = quill, held = react && !!local;
    q.s = s;
    // The line sits low in the picture, just above the name below it.
    if (!q.line || q.line.W !== Math.round(W) || q.line.base !== base) {
      q.line = scribble(W / 2, base);
      q.line.W = Math.round(W);
      q.line.base = base;
      if (still) {
        q.written = q.line.total;
        q.phase = 'rest';
      }
    }
    var L = q.line, start = L.pts[0], end = L.pts[L.pts.length - 1];
    if (q.x === null) {
      q.x = still ? end.x : start.x;
      q.y = still ? end.y : start.y;
    }

    // Held, it writes at the pointer, and the line it wrote turns into ordinary
    // ink that dries and fades. Let go, it glides back lifted, writes the line
    // again, and rests with its nib at the end.
    var tx, ty, down, writing = false, follow = 1 - Math.pow(1e-3, dt);
    if (held) {
      if (q.phase !== 'held') {
        L.pts.forEach(function (p) {
          if (p.t !== null) q.ink.push({ x: p.x, y: p.y, at: Math.min(p.t, now - INK_DRY[1]), stroke: -1 - p.stroke, w: p.w });
          p.t = null;
        });
        q.written = 0;
        q.phase = 'held';
      }
      tx = local.x / s;
      ty = local.y / s;
      down = true;
      follow = 1;
    } else {
      if (q.phase === 'held') q.phase = 'home';
      if (q.phase === 'home') {
        tx = start.x;
        ty = start.y;
        down = false;
        if (Math.hypot(tx - q.x, ty - q.y) < 1) q.phase = 'write';
      }
      if (q.phase === 'write') {
        q.written = Math.min(L.total, q.written + SCRIBBLE_SPEED * dt);
        L.pts.forEach(function (p) { if (p.t === null && p.at <= q.written) p.t = now; });
        var nibAt = alongLine(L, q.written);
        tx = nibAt.x;
        ty = nibAt.y;
        down = !nibAt.air;
        writing = true;
        follow = 1;
        if (q.written >= L.total) {
          q.phase = 'rest';
          q.doneAt = now;
        }
      }
      if (q.phase === 'rest') {
        tx = end.x;
        ty = end.y;
        down = true;
      }
    }
    var nx = q.x + (tx - q.x) * follow, ny = q.y + (ty - q.y) * follow;
    var vx = dt ? (nx - q.x) / dt : 0;
    var wasDown = q.lift < 0.15;
    q.lift += ((down ? 0 : 1) - q.lift) * (1 - Math.pow(writing ? 1e-9 : 1e-4, dt));
    q.lean += (Math.max(-0.3, Math.min(0.3, vx * 0.004)) - q.lean) * (1 - Math.pow(0.01, dt));
    if (held && q.lift < 0.15) {
      if (!wasDown) q.stroke++;
      var last = q.ink[q.ink.length - 1];
      if (!last || last.stroke !== q.stroke || Math.hypot(nx - last.x, ny - last.y) > 0.3) {
        // A broad nib: heavier across its edge, and ink pools where it lingers.
        var dir = last && last.stroke === q.stroke ? Math.atan2(ny - last.y, nx - last.x) : 0;
        var pool = last && last.stroke === q.stroke ? Math.min(1.5, (now - last.at) * 3) : 0.5;
        q.ink.push({ x: nx, y: ny, at: now, stroke: q.stroke, w: 1 + 0.7 * Math.abs(Math.sin(dir + 0.8)) + pool });
      }
    }
    q.x = nx;
    q.y = ny;
    q.ink = q.ink.filter(function (p) { return now - p.at < INK_GONE[1]; }).slice(-2500);
    q.blots = q.blots.filter(function (b) { return now - b.at < INK_GONE[1] + 0.5; });

    // Ink: wet, drying, fading. Dry ink is ground; the wet line is the object of interest.
    pen.lineCap = 'round';
    for (var i = 1; i < q.ink.length; i++) {
      var p0 = q.ink[i - 1], p1 = q.ink[i], age = now - p1.at;
      if (p0.stroke !== p1.stroke) continue;
      pin.hot = age < 1;
      line(p0.x, p0.y, p1.x, p1.y, (p0.w + p1.w) / 2, INK + (PAGE - INK) * inkFade(age));
    }
    // The scribbled line: it dries like any ink, but stays.
    for (i = 1; i < L.pts.length; i++) {
      var a0 = L.pts[i - 1], a1 = L.pts[i];
      if (a1.t === null || a0.stroke !== a1.stroke) continue;
      var dried = now - a1.t;
      pin.hot = dried < 1;
      line(a0.x, a0.y, a1.x, a1.y, (a0.w + a1.w) / 2, INK + (PAGE - INK) * 0.25 * smooth(INK_DRY[0], INK_DRY[1], dried));
    }
    pen.lineCap = 'butt';
    // Blots: a drop lands and spreads into a ragged pool with a few splashes
    // thrown clear, then dries and fades like the rest of the ink.
    q.blots.forEach(function (b) {
      var age = now - b.at, grow = 1 - Math.pow(1 - Math.min(1, age / 0.35), 3), tone = INK + (PAGE - INK) * inkFade(age - 0.5);
      var edge = [];
      for (var k = 0; k < 16; k++) {
        var a = (k / 16) * Math.PI * 2, r = b.r * grow * (0.8 + 0.4 * hash(b.seed, k));
        edge.push([b.x + Math.cos(a) * r, b.y + Math.sin(a) * r * 0.8]);
      }
      pin.hot = age < 1.5;
      poly(edge, tone);
      for (var k2 = 0; k2 < 4; k2++) {
        var sa = hash(b.seed, 40 + k2) * Math.PI * 2, sd = b.r * (1.3 + 0.7 * hash(b.seed, 50 + k2)) * grow;
        dot(b.x + Math.cos(sa) * sd, b.y + Math.sin(sa) * sd * 0.8, b.r * 0.18 * grow * (0.6 + hash(b.seed, 60 + k2)), tone);
      }
    });

    // The pen, leaning up and to the right, lifting off the page when it is not
    // writing. Drawn in its own units, scaled by PS.
    var PS = 0.7, lift = q.lift * 5 * PS, ang = 0.55 + q.lean;
    var dx = Math.sin(ang) * PS, dy = -Math.cos(ang) * PS, px = Math.cos(ang) * PS, py = Math.sin(ang) * PS;
    var nib = [q.x, q.y - lift];
    function at(d, off) { return [nib[0] + dx * d + px * off, nib[1] + dy * d + py * off]; }
    function band(d0, d1, w0, w1, base, hi) {
      var pts = [at(d0, -w0 / 2), at(d1, -w1 / 2), at(d1, w1 / 2), at(d0, w0 / 2)], mid = (d0 + d1) / 2, wm = (w0 + w1) / 2;
      kit.shade(pts, at(mid, -wm / 2), at(mid, wm / 2), [[0, base * 0.3], [0.3, hi], [0.55, base], [1, base * 0.2]], EDGE);
    }
    // Its shadow, on a light page: joined to the nib while writing, apart when lifted.
    if (PAGE) {
      var sa = ang + 0.45, sdx = Math.sin(sa), sdy = -Math.cos(sa), spx = Math.cos(sa), spy = Math.sin(sa);
      var sb = [q.x + lift * 1.2, q.y + lift * 0.6];
      pin.hot = false;
      poly([
        [sb[0], sb[1]],
        [sb[0] + (sdx * 60 - spx * 3.6) * PS, sb[1] + (sdy * 60 - spy * 3.6) * PS],
        [sb[0] + (sdx * 60 + spx * 3.6) * PS, sb[1] + (sdy * 60 + spy * 3.6) * PS]
      ], 0.62);
    }
    pin.hot = true;
    pin.x = Math.round(nib[0] * s);
    pin.y = Math.round(nib[1] * s);
    band(23, 58, 6.4, 6.8, BODY, SHINE);
    band(58, 64, 6.8, 5.4, BODY, SHINE);
    dot(at(64, 0)[0], at(64, 0)[1], 2.6 * PS, BODY);
    band(21, 23, 6.2, 6.4, 0.85, 1);
    band(9, 21, 4.4, 5.8, BODY * 1.2, SHINE * 0.9);
    // Clip, on the side facing the light.
    var c0 = at(36, -2.4), c1 = at(60, -2.4);
    line(c0[0], c0[1], c1[0], c1[1], PS, 0.95);
    dot(c0[0], c0[1], PS, 0.95);
    // Nib: steel, a slit and a breather hole.
    kit.shade([nib, at(10, -2.4), at(11, 0), at(10, 2.4)], at(6, -2.4), at(6, 2.4), [[0, 0.55], [0.35, 1], [1, 0.45]], EDGE);
    var s0 = at(0.6, 0), s1 = at(6.5, 0);
    line(s0[0], s0[1], s1[0], s1[1], 0.35 * PS, 0.05);
    dot(s1[0], s1[1], 0.7 * PS, 0.05);
    pin.hot = false;
    pin.x = pin.y = 0;
    var out = kit.read();
    out.busy = q.phase === 'write' || q.phase === 'home' || now - q.doneAt < INK_DRY[1] || q.ink.length > 0 || q.blots.length > 0 ||
      Math.abs(tx - q.x) + Math.abs(ty - q.y) > 0.05 || Math.abs((down ? 0 : 1) - q.lift) > 0.01 || Math.abs(q.lean) > 0.002;
    return out;
  }

  // ---- chef's hat (Food): a toque on the counter with a rat under it. The
  // pointer is a lamp: over the hat, the cloth glows and the rat's shadow
  // shows through, standing up and sniffing at the light. A click lifts the
  // hat up and aside; another puts it back. While the page is awake, the hat
  // now and then hops on its own. ----

  var toque = { lift: 0, vl: 0, tilt: 0, vt: 0, lit: 0, open: false, hover: false, face: 1, hop: -1, light: null, cx: 0, floor: 0, s: 1 };
  var HAT_LIFT = 15, HAT_ASIDE = 32, HAT_TOP = 57;
  var CROWN = 15, BAND = 12.5, PLEATS = 9;
  var PUFFS = [[-14, -35, 8], [14, -35, 8], [-8, -43, 9.5], [8, -43, 9.5], [0, -47, 9], [0, -36, 9.5]];
  // Fold creases on the puff: from, control, to.
  var FOLDS = [[-3, -29, -5, -38, -10, -48], [3, -29, 5, -38, 10, -48], [-8, -30, -13, -34, -18, -40],
    [8, -30, 13, -34, 18, -40], [0, -30, 0.5, -40, -1, -50]];

  function overHat(x, y) {
    var top = toque.floor - HAT_TOP - toque.lift * HAT_LIFT;
    return x > toque.cx - 23 && x < toque.cx + 23 + toque.lift * HAT_ASIDE && y > top && y < toque.floor + 1;
  }

  // The toque's outline in its own units (the band's foot at 0, y up negative):
  // pleated crown, band, and the puffs gathered on top, all wound one way so
  // they fill and clip as one shape.
  function hatPath(g) {
    g.beginPath();
    g.moveTo(-CROWN, -30);
    g.lineTo(CROWN, -30);
    g.lineTo(BAND, 0);
    g.lineTo(-BAND, 0);
    g.closePath();
    PUFFS.forEach(function (c) {
      g.moveTo(c[0] + c[2], c[1]);
      g.arc(c[0], c[1], c[2], 0, Math.PI * 2);
    });
  }

  // A rat standing on its hind legs, feet at (x, y), facing +x (o.face flips it).
  // With o.sil it is a single flat shadow; otherwise shaded, rimmed, and alive.
  function drawRat(g, x, y, k, o, EDGE) {
    var px1 = 1 / (k * o.sc);
    g.save();
    g.translate(x * k, y * k);
    g.scale(k * o.sc * o.face, k * o.sc);
    if (o.sil !== undefined) {
      g.fillStyle = rgb(o.sil);
      g.strokeStyle = rgb(o.sil);
    }
    function oval(cx, cy, rx, ry, rot, v, rim) {
      g.beginPath();
      g.ellipse(cx, cy, rx, ry, rot, 0, Math.PI * 2);
      if (o.sil !== undefined) return g.fill();
      g.fillStyle = rgb(v);
      g.fill();
      if (!rim) return;
      g.strokeStyle = rgb(EDGE);
      g.lineWidth = px1;
      g.stroke();
    }
    function stroke(width, v) {
      if (o.sil === undefined) g.strokeStyle = rgb(v);
      g.lineWidth = Math.max(px1, width);
      g.stroke();
    }
    // Tail first, curling away behind it on the counter.
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(-4, -2.5);
    g.bezierCurveTo(-11, 1, -17, 1, -19, -3 + o.tail);
    if (o.sil === undefined) stroke(1.9, EDGE);
    stroke(1.3, 0.72);
    oval(-3.5, -0.7, 3.4, 1.2, 0, 0.72, true);
    oval(4, -0.7, 3.4, 1.2, 0, 0.72, true);
    oval(-0.5, -6, 7.5, 6, 0, 0.4, true);
    oval(0.5, -14, 6.3, 10 * o.breath, 0, 0.45, true);
    if (o.sil === undefined) oval(2.4, -13, 3.5, 7 * o.breath, 0, 0.88, false);
    oval(3.2, -17.5, 1.3, 2.8, -0.3, 0.62, true);
    oval(5, -18, 1.3, 2.8, -0.6, 0.7, true);
    // The head turns to look; the snout twitches while it sniffs.
    g.save();
    g.translate(1.5, -24);
    g.rotate(o.look);
    var sn = o.sniff;
    oval(-2.5, -6, 2.8, 3.3, -0.35, 0.5, true);
    if (o.sil === undefined) oval(-2.4, -6, 1.6, 2.1, -0.35, 0.86, false);
    oval(4.2 + sn, -0.6, 4.2, 2.6, 0.12, 0.6, true);
    oval(0, -1.5, 4.8, 4.5, 0, 0.55, true);
    oval(1.2, -6.5, 2.6, 3.1, 0.25, 0.52, true);
    if (o.sil === undefined) oval(1.3, -6.4, 1.5, 2, 0.25, 0.88, false);
    oval(8.2 + sn, -0.3, 0.9, 0.8, 0, 0.12, false);
    if (o.sil === undefined) {
      oval(2.6, -2.6, 0.95, Math.max(0.12, 0.95 * (1 - o.blink)), 0, 0.04, false);
      if (o.blink < 0.5) oval(2.9, -2.9, 0.3, 0.3, 0, 1, false);
    }
    [[11, -1.6], [11.6, 0.3], [10.6, 2.3]].forEach(function (end) {
      g.beginPath();
      g.moveTo(6.6 + sn, 0);
      g.lineTo(end[0] + sn, end[1]);
      stroke(px1, o.whisker);
    });
    g.restore();
    g.restore();
  }

  function hatScene(w, h) {
    var s = unit(20), kit = canvasKit(w, h, s), pen = kit.pen, pin = kit.pin, ctx = kit.ctx;
    var W = w / s, dt = frameTime(), react = !still, now = performance.now() / 1000;
    var PAGE = root.classList.contains('light') ? 1 : 0, EDGE = PAGE ? 0.02 : 0.75;
    var T = toque, cx = W / 2, FLOOR = h / s - 6;
    T.floor = FLOOR;
    T.cx = cx;
    T.s = s;
    var p = react && local ? { x: local.x / s, y: local.y / s } : null;
    T.hover = !!p && overHat(p.x, p.y);
    banner.classList.toggle('link', T.hover);
    if (T.hover) T.light = p;

    // The hat on a spring: it lifts with a lean, lands with a bounce, and
    // hops now and then while the rat shifts under it.
    var target = T.open ? 1 : 0, lean = T.open ? 0.18 : 0;
    if (still) {
      T.lift = target;
      T.tilt = lean;
      T.vl = T.vt = T.lit = 0;
    } else {
      var hop = Math.floor(now / 2.7);
      if (hop !== T.hop) {
        if (T.hop >= 0 && !T.open && T.lift < 0.02 && hash(hop, 17) < 0.35) {
          T.vl += 0.35;
          T.vt += (hash(hop, 5) - 0.5) * 0.8;
        }
        T.hop = hop;
      }
      T.vl += (70 * (target - T.lift) - 10 * T.vl) * dt;
      T.lift += T.vl * dt;
      if (T.lift < 0 && T.vl < 0) {
        T.lift = 0;
        T.vl *= -0.3;
      }
      T.vt += (50 * (lean - T.tilt) - 6 * T.vt - 3 * T.vl) * dt;
      T.tilt += T.vt * dt;
      T.lit += ((T.hover && !T.open ? 1 : 0) - T.lit) * (1 - Math.pow(0.003, dt));
    }

    // The rat: shuffling under the hat, turned towards the light or the pointer.
    var ratX = cx + (T.open ? 0 : Math.sin(now * 0.5) * 1.5 * (1 - T.lift));
    var eye = p || T.light, headY = FLOOR - 27;
    if (eye && Math.abs(eye.x - ratX) > 2) T.face += ((eye.x < ratX ? -1 : 1) - T.face) * (1 - Math.pow(1e-4, dt));
    var look = eye ? Math.max(-0.5, Math.min(0.5, Math.atan2(eye.y - headY, Math.abs(eye.x - ratX)))) * 0.6 : 0;
    var curious = T.open || T.lit > 0.1;
    var rat = {
      sc: 0.95,
      face: Math.abs(T.face) < 0.08 ? 0.08 * Math.sign(T.face || 1) : T.face,
      look: look,
      breath: 1 + 0.015 * Math.sin(now * 3),
      sniff: curious ? Math.max(0, Math.sin(now * 19)) * 0.35 : 0,
      tail: Math.sin(now * 1.3) * 1.5,
      blink: (now % 3.7) < 0.14 ? 1 : 0,
      whisker: PAGE ? 0.25 : 0.85
    };

    // ---- counter, its shadow, and the lamp's spill on a dark page ----
    pin.hot = false;
    pin.x = pin.y = 0;
    kit.line(cx - Math.min(W * 0.4, 60), FLOOR + 0.3, cx + Math.min(W * 0.4, 60), FLOOR + 0.3, 0.5, EDGE);
    if (PAGE) {
      pen.fillStyle = rgb(0.62);
      pen.beginPath();
      pen.ellipse((cx + T.lift * HAT_ASIDE) * s, (FLOOR + 1.2) * s, 21 * (1 - T.lift * 0.35) * s, 1.6 * s, 0, 0, Math.PI * 2);
      pen.fill();
    }
    if (T.lit > 0.01 && T.light && !PAGE) {
      var spill = ctx.createRadialGradient(T.light.x * s, T.light.y * s, 0, T.light.x * s, T.light.y * s, 32 * s);
      spill.addColorStop(0, 'rgba(255,255,255,' + 0.3 * T.lit + ')');
      spill.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = spill;
      ctx.fillRect(0, 0, w, h);
    }

    // ---- the rat, drawn only once the hat is off the counter ----
    if (T.lift > 0.01) {
      pin.hot = true;
      pin.x = Math.round(ratX * s);
      pin.y = Math.round(FLOOR * s);
      drawRat(pen, ratX, FLOOR, s, rat, EDGE);
    }

    // ---- the toque. Dithered, an outline alone says little, so the cloth is
    // told by its shading: a fluted crown of lit and shaded pleats, a band
    // rounding at both edges, and a puff that overhangs it, gathered into
    // folds and casting a shadow on the pleats beneath. ----
    var hx = cx + T.lift * HAT_ASIDE, hy = FLOOR - T.lift * HAT_LIFT, lw = 1 / s;
    function place(g) {
      g.translate(hx * s, hy * s);
      g.rotate(T.tilt);
      g.scale(s, s);
    }
    pin.hot = true;
    pin.x = Math.round(hx * s);
    pin.y = Math.round(hy * s);
    pen.save();
    place(pen);
    function across(a, b, stops) {
      var g = ctx.createLinearGradient(a, 0, b, 0);
      stops.forEach(function (st) { g.addColorStop(st[0], rgb(st[1])); });
      return g;
    }
    function rimmed(width) {
      pen.strokeStyle = rgb(EDGE);
      pen.lineWidth = width || lw;
      pen.stroke();
    }
    // Crown: each pleat lit on its left and shaded on its right, and the whole
    // row lit from the upper left like a cylinder.
    pen.beginPath();
    pen.moveTo(-CROWN, -30);
    pen.lineTo(CROWN, -30);
    pen.lineTo(BAND, -8);
    pen.lineTo(-BAND, -8);
    pen.closePath();
    rimmed();
    for (var i = 0; i < PLEATS; i++) {
      var u0 = i / PLEATS, u1 = (i + 1) / PLEATS, mid = (u0 + u1) - 1;
      var f = Math.max(0.45, 1 - 0.6 * Math.pow(mid + 0.3, 2));
      var t0 = -CROWN + 2 * CROWN * u0, t1 = -CROWN + 2 * CROWN * u1, b0 = -BAND + 2 * BAND * u0, b1 = -BAND + 2 * BAND * u1;
      pen.beginPath();
      pen.moveTo(t0, -30);
      pen.lineTo(t1, -30);
      pen.lineTo(b1, -8);
      pen.lineTo(b0, -8);
      pen.closePath();
      pen.fillStyle = across((t0 + b0) / 2, (t1 + b1) / 2, [[0, 0.62 * f], [0.4, f], [0.75, 0.88 * f], [1, 0.5 * f]]);
      pen.fill();
    }
    // The puff's shadow on the top of the pleats.
    var under = ctx.createLinearGradient(0, -30, 0, -22);
    under.addColorStop(0, 'rgba(0,0,0,0.55)');
    under.addColorStop(1, 'rgba(0,0,0,0)');
    pen.beginPath();
    pen.moveTo(-CROWN, -30);
    pen.lineTo(CROWN, -30);
    pen.lineTo(CROWN - 0.9, -22);
    pen.lineTo(-CROWN + 0.9, -22);
    pen.closePath();
    pen.fillStyle = under;
    pen.fill();
    // Band: a darker strip, seamed top and bottom, curving round the head.
    pen.beginPath();
    pen.moveTo(-BAND, -8);
    pen.quadraticCurveTo(0, -6.4, BAND, -8);
    pen.lineTo(BAND, 0);
    pen.quadraticCurveTo(0, 1.6, -BAND, 0);
    pen.closePath();
    pen.fillStyle = across(-BAND, BAND, [[0, 0.42], [0.28, 0.86], [0.55, 0.78], [1, 0.36]]);
    pen.fill();
    rimmed();
    pen.strokeStyle = rgb(0.4);
    pen.lineWidth = 0.45;
    pen.beginPath();
    pen.moveTo(-BAND + 0.6, -6.4);
    pen.quadraticCurveTo(0, -4.8, BAND - 0.6, -6.4);
    pen.stroke();
    // Puff: its outline first, thick, then the lobes filled over it, so only
    // the outside edge of the cloud is rimmed and the lobes merge into one.
    PUFFS.forEach(function (c) {
      pen.beginPath();
      pen.arc(c[0], c[1], c[2], 0, Math.PI * 2);
      rimmed(lw * 2);
    });
    var dome = ctx.createRadialGradient(-7, -50, 0, -7, -50, 32);
    dome.addColorStop(0, rgb(1));
    dome.addColorStop(0.45, rgb(0.93));
    dome.addColorStop(0.8, rgb(0.66));
    dome.addColorStop(1, rgb(0.45));
    PUFFS.forEach(function (c) {
      pen.beginPath();
      pen.arc(c[0], c[1], c[2], 0, Math.PI * 2);
      pen.fillStyle = dome;
      pen.fill();
    });
    // Folds: the cloth gathered into the band, fanning up and out across the puff.
    pen.lineCap = 'round';
    FOLDS.forEach(function (fd) {
      pen.beginPath();
      pen.moveTo(fd[0], fd[1]);
      pen.quadraticCurveTo(fd[2], fd[3], fd[4], fd[5]);
      pen.strokeStyle = rgb(0.38);
      pen.lineWidth = 0.7;
      pen.stroke();
      pen.beginPath();
      pen.moveTo(fd[0] - 0.8, fd[1]);
      pen.quadraticCurveTo(fd[2] - 0.8, fd[3], fd[4] - 0.8, fd[5]);
      pen.strokeStyle = rgb(1);
      pen.lineWidth = 0.5;
      pen.stroke();
    });
    pen.lineCap = 'butt';
    pen.restore();

    // ---- lamplight: the cloth glows round the pointer and the rat's shadow
    // falls on it, away from the light and softened by a wider faint copy.
    // Painted only on the picture, so the hat keeps its dither pin. ----
    if (T.lit > 0.01 && T.light) {
      var dx = T.light.x - hx, dy = T.light.y - hy, ct = Math.cos(T.tilt), st = Math.sin(T.tilt);
      var lx = dx * ct + dy * st, ly = -dx * st + dy * ct;
      ctx.save();
      place(ctx);
      hatPath(ctx);
      ctx.clip();
      var glow = ctx.createRadialGradient(lx, ly, 0, lx, ly, 36);
      glow.addColorStop(0, rgb(1));
      glow.addColorStop(0.35, rgb(0.86));
      glow.addColorStop(1, rgb(0.5));
      ctx.globalAlpha = T.lit * 0.9;
      ctx.fillStyle = glow;
      ctx.fillRect(-30, -70, 60, 80);
      var rx = ratX - hx, ox = Math.max(-5, Math.min(5, (rx - lx) * 0.15)), oy = Math.max(-3, Math.min(3, (-14 - ly) * 0.08));
      [[1.12, 0.35], [1.04, 0.9]].forEach(function (pass) {
        ctx.globalAlpha = T.lit * pass[1];
        drawRat(ctx, rx + ox, oy, 1, Object.assign({}, rat, { sc: rat.sc * pass[0], sil: 0.06, whisker: 0.06 }), EDGE);
      });
      ctx.restore();
    }
    pin.hot = false;
    pin.x = pin.y = 0;
    var out = kit.read();
    out.busy = Math.abs(target - T.lift) + Math.abs(T.vl) > 0.001 || Math.abs(lean - T.tilt) + Math.abs(T.vt) > 0.001 ||
      Math.abs((T.hover && !T.open ? 1 : 0) - T.lit) > 0.01;
    return out;
  }

  // ---- coffee: a cup on its saucer, raymarched. It tilts towards a pointer over it;
  // the coffee stays level and sloshes a little behind. Steam rises in world
  // space, straight up from the coffee wherever the cup leans. ----

  var cup = { roll: 0, pitch: 0, yaw: 0, vr: 0, vp: 0, vy: 0, sr: 0, sp: 0, vsr: 0, vsp: 0 };

  // Signed distance to the cup's parts, in cup space (y up, saucer top at 0).
  // Returns the distance; the part it hit is left in `part`.
  var part = 0;
  function cupSDF(p, surface) {
    var x = p[0], y = p[1], z = p[2], r = Math.hypot(x, z);
    var outer = Math.max((r - (0.62 + 0.16 * y)) * 0.987, Math.abs(y - 0.66) - 0.62);
    var inner = Math.max((r - (0.55 + 0.16 * y)) * 0.987, 0.16 - y);
    var body = Math.max(outer, -inner) - 0.012;
    var hx = x - 0.98, hy = (y - 0.72) * 1.15;
    var handle = Math.max(Math.hypot(Math.hypot(hx, hy) - 0.29, z) - 0.075, -inner);
    var dish = -0.03 + 0.09 * (r * r) / 2.1;
    var saucer = Math.max(r - 1.45, Math.abs(y - dish) - 0.035) * 0.8 - 0.01;
    var coffee = Math.max(inner + 0.004, (x - surface[3]) * surface[0] + (y - 1.12) * surface[1] + z * surface[2]);
    var d = body;
    part = 1;
    if (handle < d) { d = handle; part = 1; }
    if (saucer < d) { d = saucer; part = 2; }
    if (coffee < d) { d = coffee; part = 3; }
    return d;
  }

  function rotation(roll, pitch, yaw) {
    var cr = Math.cos(roll), sr = Math.sin(roll), cp = Math.cos(pitch), sp = Math.sin(pitch), cy = Math.cos(yaw), sy = Math.sin(yaw);
    // Rz(roll) · Rx(pitch) · Ry(yaw), as rows.
    var a = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]];
    var b = [[1, 0, 0], [0, cp, -sp], [0, sp, cp]];
    var c = [[cr, -sr, 0], [sr, cr, 0], [0, 0, 1]];
    function mul(m, n) {
      return m.map(function (row) {
        return [0, 1, 2].map(function (j) { return row[0] * n[0][j] + row[1] * n[1][j] + row[2] * n[2][j]; });
      });
    }
    return mul(c, mul(b, a));
  }
  function toCup(m, v) { return [m[0][0] * v[0] + m[1][0] * v[1] + m[2][0] * v[2], m[0][1] * v[0] + m[1][1] * v[1] + m[2][1] * v[2], m[0][2] * v[0] + m[1][2] * v[1] + m[2][2] * v[2]]; }
  function toWorld(m, v) { return [vdot(m[0], v), vdot(m[1], v), vdot(m[2], v)]; }

  function coffeeScene(w, h, t) {
    var dt = frameTime(), react = !still;
    var PAGE = root.classList.contains('light') ? 1 : 0;

    // The cup springs towards the pointer with a little overshoot, but only a
    // pointer over the picture moves it: reading the page below leaves the cup
    // standing, and it rights itself when the pointer leaves.
    var ax = 0, ay = 0;
    if (react && local) {
      ax = Math.max(-0.5, Math.min(0.5, (local.x - w / 2) / (h * 2.5)));
      ay = Math.max(-0.5, Math.min(0.5, local.y / h - 0.5));
    }
    var tr = -ax * 0.7, tp = ay * 0.6, ty = ax * 0.9;
    var ar = 60 * (tr - cup.roll) - 9 * cup.vr, ap = 60 * (tp - cup.pitch) - 9 * cup.vp;
    cup.vr += ar * dt;
    cup.vp += ap * dt;
    cup.vy += (40 * (ty - cup.yaw) - 9 * cup.vy) * dt;
    cup.roll += cup.vr * dt;
    cup.pitch += cup.vp * dt;
    cup.yaw += cup.vy * dt;
    // The coffee lags behind the cup's angular acceleration, then rings down.
    cup.vsr += (-55 * cup.sr - 2.2 * cup.vsr - 0.5 * ar) * dt;
    cup.vsp += (-55 * cup.sp - 2.2 * cup.vsp - 0.5 * ap) * dt;
    cup.sr = Math.max(-0.35, Math.min(0.35, cup.sr + cup.vsr * dt));
    cup.sp = Math.max(-0.35, Math.min(0.35, cup.sp + cup.vsp * dt));

    var R = rotation(cup.roll, cup.pitch, cup.yaw);
    var level = toCup(R, vnorm([Math.sin(-cup.sr), Math.cos(cup.sr) * Math.cos(cup.sp), Math.sin(cup.sp)]));
    // The surface passes through the cup's axis at 1.12, wherever the cup leans.
    var surface = [level[0], level[1], level[2], 0];

    var target = [0, 0.6, 0], el = 0.62, dist = 6;
    var eye = [0, target[1] + dist * Math.sin(el), dist * Math.cos(el)];
    var fwd = vnorm(vsub(target, eye)), right = vnorm(vcross(fwd, [0, 1, 0])), up = vcross(right, fwd);
    // Steam top to saucer rim spans about 0.57 foc, plus room to tilt.
    var foc = h * 1.35, cx = w / 2, cy = h * 0.56;
    var LIGHT = vnorm([-0.6, 0.8, 0.45]), lightCup = toCup(R, LIGHT);
    var eyeCup = toCup(R, eye);

    var lum = new Float32Array(w * h), alpha = new Float32Array(w * h), part1 = new Uint8Array(w * h), depth = new Float32Array(w * h);
    function project(p) {
      var d = vsub(p, eye), z = vdot(d, fwd);
      return [cx + (foc * vdot(d, right)) / z, cy - (foc * vdot(d, up)) / z];
    }
    // The cup and saucer are only ray-traced again once the pose has moved;
    // a still cup reuses its last image and only the steam is redrawn over it.
    var pose = [cup.roll, cup.pitch, cup.yaw, cup.sr, cup.sp], cache = cup.cache;
    var kept = cache && cache.w === w && cache.h === h && cache.page === PAGE &&
      pose.every(function (v, k) { return Math.abs(v - cache.pose[k]) < 0.002; });
    if (kept) {
      lum = cache.lum.slice();
      alpha = cache.alpha.slice();
      part1 = cache.part1;
    } else {
      var c0 = project([0, 0.4, 0]), reach = foc * 2.6 / dist;
      var x0 = Math.max(0, Math.floor(c0[0] - reach)), x1 = Math.min(w, Math.ceil(c0[0] + reach));
      var y0 = Math.max(0, Math.floor(c0[1] - reach)), y1 = Math.min(h, Math.ceil(c0[1] + reach));

      for (var y = y0; y < y1; y++) {
        for (var x = x0; x < x1; x++) {
          var rdw = vnorm(vadd(fwd, vadd(vmul(right, (x + 0.5 - cx) / foc), vmul(up, -(y + 0.5 - cy) / foc))));
          var rd = toCup(R, rdw);
          // Bounding sphere around everything, radius 1.8.
          var b = vdot(eyeCup, rd), cc = vdot(eyeCup, eyeCup) - 3.24, disc = b * b - cc;
          if (disc < 0) continue;
          var tt = -b - Math.sqrt(disc), tmax = -b + Math.sqrt(disc), hit = false, p;
          for (var k = 0; k < 64 && tt < tmax; k++) {
            p = vadd(eyeCup, vmul(rd, tt));
            var d = cupSDF(p, surface);
            if (d < 0.002) { hit = true; break; }
            tt += d;
          }
          if (!hit) continue;
          var i = y * w + x, which = part, e = 0.002;
          var n = vnorm([
            cupSDF([p[0] + e, p[1], p[2]], surface) - cupSDF([p[0] - e, p[1], p[2]], surface),
            cupSDF([p[0], p[1] + e, p[2]], surface) - cupSDF([p[0], p[1] - e, p[2]], surface),
            cupSDF([p[0], p[1], p[2] + e], surface) - cupSDF([p[0], p[1], p[2] - e], surface)
          ]);
          var diff = Math.max(0, vdot(n, lightCup)), facing = Math.abs(vdot(n, rd));
          var refl = vsub(lightCup, vmul(n, 2 * vdot(lightCup, n))), spec = Math.pow(Math.max(0, vdot(refl, rd)), 40);
          var ao = Math.max(0, Math.min(1, 0.35 + 0.65 * cupSDF(vadd(p, vmul(n, 0.12)), surface) / 0.12));
          var v;
          if (which === 3) {
            // A flat white: dark coffee, a crema ring at the wall, a poured heart, a glint.
            var wall = -Math.max((Math.hypot(p[0], p[2]) - (0.55 + 0.16 * p[1])) * 0.987, 0.16 - p[1]);
            var hu = p[0] / 0.34, hv = 0.25 - p[2] / 0.34, hr = hu * hu + hv * hv - 1;
            var heart = hr * hr * hr - hu * hu * hv * hv * hv < 0;
            v = (heart ? 0.85 : 0.02) + 0.5 * Math.exp(-wall / 0.06) + spec;
          } else {
            var shadow = 1;
            if (which === 2) {
              // One soft shadow march towards the light, for the saucer only.
              for (var st = 0.05, sk = 0; sk < 16 && st < 2; sk++) {
                var sd = cupSDF(vadd(p, vmul(lightCup, st)), surface);
                if (part !== 2) shadow = Math.min(shadow, 6 * sd / st);
                st += Math.max(0.03, sd);
              }
              shadow = Math.max(0.15, shadow);
            }
            v = 0.16 + 0.78 * diff * shadow * ao + 0.5 * spec * shadow + (1 - PAGE) * 0.5 * Math.pow(1 - facing, 4);
          }
          lum[i] = Math.min(1, v);
          alpha[i] = 1;
          part1[i] = which;
          depth[i] = tt;
        }
      }

      // Contour lines where the part changes, the depth jumps, or the cup meets the page.
      var outline = lum.slice();
      for (y = y0; y < y1; y++) {
        for (x = x0; x < x1; x++) {
          i = y * w + x;
          if (!alpha[i]) continue;
          var edge = false;
          [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (o) {
            var nx = x + o[0], ny = y + o[1];
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) return;
            var j = ny * w + nx;
            if (!alpha[j]) { if (PAGE) edge = true; return; }
            if (part1[j] !== part1[i] && part1[i] !== 3 && part1[j] !== 3) edge = true;
            if (depth[j] - depth[i] > 0.15) edge = true;
          });
          if (edge) outline[i] = 0.04;
        }
      }
      lum = outline;
      cup.cache = { w: w, h: h, page: PAGE, pose: pose, lum: lum.slice(), alpha: alpha.slice(), part1: part1 };
    }

    // Steam: wisps rising straight up in world space from the coffee.
    var top = toWorld(R, [0, 1.12, 0]), ink = PAGE ? 0 : 1;
    for (var wisp = 0; wisp < 3; wisp++) {
      for (var j = 0; j < 60; j++) {
        var hgt = j / 60, ph = wisp * 2.1;
        var life = Math.sin(Math.PI * hgt) * (0.6 + 0.4 * Math.sin(t * 0.8 + ph));
        var sx = top[0] + (wisp - 1) * 0.18 + Math.sin(hgt * 7 - t * 1.6 + ph) * 0.1 * (0.4 + hgt);
        var sp = project([sx, top[1] + 0.1 + hgt * 1.3, top[2] + Math.cos(hgt * 5 + ph) * 0.1]);
        var rr = Math.max(1, (0.05 + hgt * 0.07) * foc / dist);
        for (var yy = Math.max(0, Math.floor(sp[1] - rr)); yy < Math.min(h, sp[1] + rr); yy++) {
          for (var xx = Math.max(0, Math.floor(sp[0] - rr)); xx < Math.min(w, sp[0] + rr); xx++) {
            var q = yy * w + xx;
            if (alpha[q] === 1 && part1[q]) continue;
            var fall = 1 - Math.hypot(xx - sp[0], yy - sp[1]) / rr;
            if (fall <= 0) continue;
            alpha[q] = Math.min(0.55, alpha[q] + fall * life * 0.06);
            lum[q] = ink;
          }
        }
      }
    }

    // Obra Dinn: the cup is the object of interest (Bayer), the saucer is ground (blue noise).
    var data = new Uint8ClampedArray(w * h * 4).fill(8);
    for (i = 0; i < part1.length; i++) if (part1[i] === 1 || part1[i] === 3) data[i * 4 + 1] = 24;
    // The steam never rests, so the cup keeps the loop running; once the cup
    // stands still, a frame costs only the steam and the dither over its kept
    // image, and the steam, drifting slowly, does with half the frames.
    var moving = Math.abs(cup.vr) + Math.abs(cup.vp) + Math.abs(cup.vy) + Math.abs(cup.vsr) + Math.abs(cup.vsp) +
      Math.abs(tr - cup.roll) + Math.abs(tp - cup.pitch) + Math.abs(ty - cup.yaw) + Math.abs(cup.sr) + Math.abs(cup.sp);
    return {
      lum: lum,
      alpha: alpha,
      mask: { data: data, pins: [{ x: 0, y: 0, hot: false }, { x: 0, y: 0, hot: true }] },
      busy: true,
      calm: moving < 0.002
    };
  }

  var banner = null, clock = 0, lastBanner = 0, busy = true, calm = false, onScreen = true, stripX = 0;

  function drawBanner() {
    var view = pictureView();
    if (!view) return;
    // The almond tree grows at the foot of the page; everything else heads it.
    if (!banner) {
      banner = document.createElement('canvas');
      banner.id = 'picture';
      banner.className = view;
      banner.setAttribute('aria-hidden', 'true');
      if (view === 'almond') {
        document.body.classList.add('picture-foot');
        document.body.append(banner);
      } else {
        document.body.insertBefore(banner, document.body.firstChild);
      }
      // Scrolled out of sight, the picture stops drawing until it is back.
      new IntersectionObserver(function (entries) {
        onScreen = entries[entries.length - 1].isIntersecting;
        wake();
      }).observe(banner);
    }
    var w = Math.ceil(banner.clientWidth / PX), h = Math.ceil(banner.clientHeight / PX);
    var bw = STRIP[view] ? Math.min(w, Math.ceil(STRIP[view] * h)) : w;
    stripX = Math.floor((w - bw) / 2);
    var ox = still ? 0 : pointer.x - 0.5, oy = still ? 0 : pointer.y - 0.5;
    var c = colours(), pic = SCENE_OF[view](bw, h, clock, ox, oy);
    // Bright stays light in both themes; the page shows through where nothing is drawn.
    paint(banner, w, h, stripX, bw, dither(pic.lum, bw, h, pic.mask), c.light, c.dark, dither(pic.alpha, bw, h));
    busy = !!pic.busy;
    calm = !!pic.calm;
  }

  // ---- one loop for everything that moves ----
  // It runs only while something is moving: a picture still growing, signing,
  // swinging or settling, or the pointer still easing in. Once all of that has
  // come to rest it stops, and the page costs nothing until the next input.

  var looping = false;

  function loop(now) {
    pointer.x += (pointer.tx - pointer.x) * 0.08;
    pointer.y += (pointer.ty - pointer.y) * 0.08;
    var settling = Math.abs(pointer.tx - pointer.x) + Math.abs(pointer.ty - pointer.y) > 0.002;
    // 30 frames a second, or 15 while all that moves is the coffee's steam.
    if (now - lastBanner > (calm ? 66 : 33)) {
      clock = now / 1000;
      lastBanner = now;
      drawBanner();
    }
    if (!onScreen || !(busy || settling)) {
      looping = false;
    } else if (calm && !settling) {
      // Between steam frames, sleep rather than wake on every display refresh.
      setTimeout(function () { requestAnimationFrame(loop); }, Math.max(0, lastBanner + 62 - now));
    } else {
      requestAnimationFrame(loop);
    }
  }

  function wake() {
    if (looping || still || !onScreen || !pictureView()) return;
    looping = true;
    busy = true;
    // The first frame back takes no time step, so nothing jumps after a rest.
    lastFrame = 0;
    requestAnimationFrame(loop);
  }

  // A repaint from outside the loop (theme, size, blue noise arriving), which
  // may also set things moving again.
  function refresh() {
    drawBanner();
    wake();
  }

  addEventListener('pointermove', function (event) {
    pointer.tx = event.clientX / innerWidth;
    pointer.ty = event.clientY / innerHeight;
    local = null;
    if (banner) {
      var rect = banner.getBoundingClientRect();
      if (event.clientY >= rect.top && event.clientY < rect.bottom) {
        local = { x: (event.clientX - rect.left) / PX - stripX, y: (event.clientY - rect.top) / PX };
      }
    }
    wake();
  }, { passive: true });

  // A click on the chef's hat lifts it or puts it back. Hit-tested here rather
  // than from the hover, so a tap works where there was no pointer before it.
  document.addEventListener('click', function (event) {
    if (event.target !== banner || pictureView() !== 'hat') return;
    var rect = banner.getBoundingClientRect(), u = toque.s * PX;
    if (!overHat(((event.clientX - rect.left) / PX - stripX) / toque.s, (event.clientY - rect.top) / u)) return;
    toque.open = !toque.open;
    if (still) drawBanner();
    wake();
  });

  // A click on the Text picture lets a blot of ink fall from the nib.
  document.addEventListener('click', function (event) {
    if (event.target !== banner || pictureView() !== 'pen' || still) return;
    var rect = banner.getBoundingClientRect(), u = quill.s * PX;
    quill.blots.push({
      x: (event.clientX - rect.left) / u,
      y: (event.clientY - rect.top) / u,
      r: 4.5 + Math.random() * 2,
      seed: Math.floor(Math.random() * 1e6),
      at: performance.now() / 1000
    });
    wake();
  });

  root.addEventListener('pointerleave', function () {
    local = null;
    wake();
  });

  document.addEventListener('DOMContentLoaded', function () {
    refresh();
    // The theme lives on <html>; a switch repaints in the other colours.
    new MutationObserver(refresh).observe(root, { attributes: true, attributeFilter: ['class'] });
    var resized;
    addEventListener('resize', function () {
      clearTimeout(resized);
      resized = setTimeout(refresh, 150);
    });
  });
})();
