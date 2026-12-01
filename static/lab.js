// Dither lab: experimental, branch-only. Every effect is a toggle in the
// panel at the bottom left, persisted in localStorage under "lab".
(function () {
  var root = document.documentElement;
  var defaults = {
    scene: 'section',
    time: 'auto',
    algo: 'obra',
    px: 2,
    bits: false,
    sky: false,
    parallax: true,
    drift: false,
    trail: false,
    title: false,
    images: false,
    dissolve: false
  };
  var FLAGS = ['bits', 'sky', 'trail', 'title', 'images', 'dissolve'];
  var state = load();
  apply();

  function load() {
    try {
      var saved = Object.assign({}, defaults, JSON.parse(localStorage.getItem('lab')));
      if (['section', 'almond', 'coffee', 'pen', 'board', 'sky', 'pond', 'globe'].indexOf(saved.scene) < 0) saved.scene = defaults.scene;
      return saved;
    } catch (e) {
      return Object.assign({}, defaults);
    }
  }

  function save() {
    try { localStorage.setItem('lab', JSON.stringify(state)); } catch (e) {}
  }

  function apply() {
    FLAGS.forEach(function (flag) {
      root.classList.toggle('lab-' + flag, !!state[flag]);
    });
    root.style.setProperty('--px', state.px + 'px');
  }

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

  var MATRIX = { 4: bayer(4), 8: bayer(8) };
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
      if (document.readyState !== 'loading') redraw();
    };
    img.src = '/static/bluenoise.png';
  })();

  var KERNELS = {
    atkinson: [[1, 0, 1 / 8], [2, 0, 1 / 8], [-1, 1, 1 / 8], [0, 1, 1 / 8], [1, 1, 1 / 8], [0, 2, 1 / 8]],
    floyd: [[1, 0, 7 / 16], [-1, 1, 3 / 16], [0, 1, 5 / 16], [1, 1, 1 / 16]]
  };

  // Ordered methods threshold each pixel against a tiling map. A scene mask can
  // pin the map to what moves (green, blue: pattern offset) and, in Obra Dinn
  // mode, pick Bayer for objects of interest (red) and blue noise for the rest.
  function dither(lum, w, h, mask) {
    var out = new Uint8Array(w * h), x, y, i;
    var algo = state.algo;
    if (algo === 'bayer4' || algo === 'bayer8' || algo === 'blue' || algo === 'obra') {
      var n = algo === 'bayer4' ? 4 : 8, m = MATRIX[n];
      var blue = (algo === 'blue' || algo === 'obra') && BLUE;
      for (y = 0; y < h; y++) {
        for (x = 0; x < w; x++) {
          i = y * w + x;
          var mx = x, my = y, useBlue = blue;
          if (mask) {
            var pinned = mask.pins[(mask.data[i * 4 + 1] >> 4) | ((mask.data[i * 4 + 2] >> 4) << 4) | ((mask.data[i * 4] >> 4) << 8)] || mask.pins[0];
            mx = x - pinned.x;
            my = y - pinned.y;
            if (algo === 'obra' && pinned.hot) useBlue = false;
          }
          var limit = useBlue ? BLUE[(my & 127) * 128 + (mx & 127)] : m[(my & (n - 1)) * n + (mx & (n - 1))];
          out[i] = lum[i] > limit ? 1 : 0;
        }
      }
      return out;
    }
    if (algo === 'noise') {
      for (y = 0; y < h; y++) {
        for (x = 0; x < w; x++) {
          i = y * w + x;
          out[i] = lum[i] > hash(x, y + 7919) ? 1 : 0;
        }
      }
      return out;
    }
    var buf = Float32Array.from(lum), kernel = KERNELS[algo];
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        i = y * w + x;
        var bit = buf[i] > 0.5 ? 1 : 0, err = buf[i] - bit;
        out[i] = bit;
        for (var k = 0; k < kernel.length; k++) {
          var nx = x + kernel[k][0], ny = y + kernel[k][1];
          if (nx >= 0 && nx < w && ny < h) buf[ny * w + nx] += err * kernel[k][2];
        }
      }
    }
    return out;
  }

  // Paints bits onto a canvas: 1 -> on, 0 -> off (null means transparent).
  // Where `cover` is given, its 0s are transparent too.
  function paint(canvas, bits, w, h, on, off, cover) {
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext('2d'), img = ctx.createImageData(w, h), d = img.data;
    for (var i = 0; i < bits.length; i++) {
      var c = bits[i] ? on : off;
      if (!c || (cover && !cover[i])) continue;
      d[i * 4] = c[0];
      d[i * 4 + 1] = c[1];
      d[i * 4 + 2] = c[2];
      d[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }

  // ---- noise ----

  function hash(x, y) {
    var n = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  }

  function vnoise(x, y) {
    var xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    var u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    var a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }

  function fbm(x, y) {
    var sum = 0, amp = 0.5;
    for (var i = 0; i < 5; i++) {
      sum += amp * vnoise(x, y);
      x *= 2.03;
      y *= 2.03;
      amp *= 0.5;
    }
    return sum / 0.96875;
  }

  function smooth(a, b, v) {
    var t = Math.min(1, Math.max(0, (v - a) / (b - a)));
    return t * t * (3 - 2 * t);
  }

  function hash3(x, y, z) { return hash(x + Math.imul(z, 1013), y - Math.imul(z, 7919)); }

  function vnoise3(x, y, z) {
    var zi = Math.floor(z), zf = z - zi, w = zf * zf * (3 - 2 * zf);
    var xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    var u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    function layer(zz) {
      var a = hash3(xi, yi, zz), b = hash3(xi + 1, yi, zz), c = hash3(xi, yi + 1, zz), d = hash3(xi + 1, yi + 1, zz);
      return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
    }
    var lo = layer(zi);
    return lo + (layer(zi + 1) - lo) * w;
  }

  function fbm3(x, y, z) {
    var sum = 0, amp = 0.5;
    for (var i = 0; i < 4; i++) {
      sum += amp * vnoise3(x, y, z);
      x *= 2.03;
      y *= 2.03;
      z *= 2.03;
      amp *= 0.5;
    }
    return sum / 0.9375;
  }

  // ---- banner scenes: sky, pond, globe ----

  var still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var pointer = { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5 };
  var TIMES = { dawn: 6.6, noon: 12.5, dusk: 17.7, night: 0.5 };

  function hour() {
    if (TIMES[state.time] !== undefined) return TIMES[state.time];
    var now = new Date();
    return now.getHours() + now.getMinutes() / 60;
  }

  // Sun by day, moon by night; each crosses from left (rise) to right (set).
  function celestial(hr) {
    var e = Math.sin((Math.PI * (hr - 6)) / 12);
    var sun = e > -0.06;
    var arc = sun ? (hr - 6) / 12 : ((hr + 6) % 24) / 12;
    return {
      sun: sun,
      x: 0.12 + 0.76 * arc,
      elev: Math.max(0.05, sun ? e : Math.sin(Math.PI * arc)),
      day: smooth(-0.1, 0.35, e),
      twilight: Math.exp(-Math.pow(e / 0.18, 2))
    };
  }

  // ox, oy: pointer offset from the viewport centre, -0.5..0.5. Far layers
  // (body, stars) shift least, near layers (sea) most: that is the depth.
  function sky(w, h, t, ox, oy) {
    var lum = new Float32Array(w * h), cel = celestial(hour());
    var hy = Math.round(h * (0.66 - oy * 0.06));
    var r = h * (cel.sun ? 0.085 : 0.1);
    var mx = w * cel.x - ox * w * 0.02;
    var my = hy - r * 0.6 - cel.elev * (hy - r * 2.2);
    var base = 0.02 + 0.1 * cel.day, gain = 0.22 + 0.04 * cel.day;
    var glow = 0.45 + 0.4 * cel.twilight;
    var starShift = Math.round(ox * w * 0.01);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var v, dx = x - mx, dy = y - my, d = Math.sqrt(dx * dx + dy * dy);
        if (y < hy) {
          var k = y / hy;
          v = base + gain * k * k * k;
          if (cel.day < 0.5 && k < 0.85 && hash(x + starShift, y) > 0.994) v = 1;
          if (d < r) {
            var z = Math.sqrt(1 - (d * d) / (r * r));
            v = cel.sun ? 1 : 0.6 + 0.4 * z - 0.25 * Math.max(0, (dx + dy) / (r * 1.4));
          } else {
            v += (cel.sun ? 0.6 + 0.3 * cel.twilight : 0.5) * Math.exp(-(d - r) / (r * (cel.sun ? 1.2 : 0.7)));
          }
          var c = fbm(x / (w * 0.09) + t + ox * 0.6, y / (h * 0.07));
          var cloud = smooth(0.42, 0.68, c) * smooth(0.0, 0.3, k);
          var lit = 0.3 + 0.25 * cel.day + 0.75 * Math.exp(-d / (r * 4));
          var detail = fbm(x / (w * 0.02) + t * 2 + ox * 1.2, y / (h * 0.03));
          v = v * (1 - cloud) + cloud * lit * (0.35 + 0.8 * detail * detail);
          v += glow * Math.exp(-(hy - y) / (h * 0.03));
        } else {
          var s = (y - hy) / (h - hy);
          v = (0.2 + 0.15 * cel.day) * (1 - s) * (1 - s);
          var near = mx - ox * w * 0.08 * s;
          var spread = w * 0.025 + s * w * 0.1;
          var column = Math.exp(-Math.pow((x - near) / spread, 2));
          var ripple = fbm(x / (w * 0.035) + t * 0.6 + ox * 1.5 * (1 + s), (y - hy) / (1.1 + s * 3));
          v += column * smooth(0.48, 0.62, ripple) * (0.95 - 0.5 * s) * (0.7 + 0.5 * (1 - cel.elev));
          v *= 1 - smooth(0.6, 1, s);
        }
        lum[y * w + x] = v;
      }
    }
    return lum;
  }

  // A heightfield wave simulation; the pointer and the odd raindrop disturb it.
  var pond = null;

  function pondGrid(w, h) {
    if (!pond || pond.w !== w || pond.h !== h) {
      pond = { w: w, h: h, a: new Float32Array(w * h), b: new Float32Array(w * h) };
    }
    return pond;
  }

  function splash(gx, gy, r, amount) {
    if (!pond) return;
    for (var y = Math.max(1, Math.floor(gy - r)); y <= Math.min(pond.h - 2, gy + r); y++) {
      for (var x = Math.max(1, Math.floor(gx - r)); x <= Math.min(pond.w - 2, gx + r); x++) {
        var d = Math.hypot(x - gx, y - gy);
        if (d < r) pond.a[y * pond.w + x] += amount * (1 - d / r);
      }
    }
  }

  function pondStep() {
    var w = pond.w, h = pond.h, a = pond.a, b = pond.b;
    for (var y = 1; y < h - 1; y++) {
      for (var x = 1; x < w - 1; x++) {
        var i = y * w + x;
        b[i] = ((a[i - 1] + a[i + 1] + a[i - w] + a[i + w]) / 2 - b[i]) * 0.985;
      }
    }
    pond.a = b;
    pond.b = a;
  }

  function pondScene(w, h) {
    pondGrid(w, h);
    if (Math.random() < 0.06) splash(Math.random() * w, Math.random() * h * 0.8, 3, 6);
    pondStep();
    pondStep();
    var a = pond.a, lum = new Float32Array(w * h);
    for (var y = 1; y < h - 1; y++) {
      var s = y / h;
      for (var x = 1; x < w - 1; x++) {
        var i = y * w + x;
        var slope = a[i - 1] - a[i + 1] + a[i - w] - a[i + w];
        lum[i] = (0.03 + 0.08 * (1 - s) + Math.abs(slope) * 0.9) * (1 - smooth(0.7, 1, s));
      }
    }
    return lum;
  }

  // A turning globe: pointer x turns it, pointer y tilts it, and the light
  // comes from wherever the pointer is.
  function globe(w, h, t, ox, oy) {
    var lum = new Float32Array(w * h);
    var R = h * 0.4, cx = w / 2, cy = h * 0.5;
    var spin = t * 0.25 + ox * 2.5, tilt = 0.35 + oy * 1.2;
    var cs = Math.cos(spin), ss = Math.sin(spin), ct = Math.cos(tilt), st = Math.sin(tilt);
    var lx = ox * 3, ly = oy * 3, lz = 1, ln = Math.hypot(lx, ly, lz);
    lx /= ln; ly /= ln; lz /= ln;
    var GRID = Math.PI / 6;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var nx = (x - cx) / R, ny = (y - cy) / R, d2 = nx * nx + ny * ny, v;
        if (d2 < 1) {
          var nz = Math.sqrt(1 - d2);
          var py = ny * ct - nz * st, pz = ny * st + nz * ct;
          var px = nx * cs - pz * ss;
          pz = nx * ss + pz * cs;
          var land = fbm3(px * 1.6 + 9, py * 1.6, pz * 1.6) > 0.53;
          var shade = Math.max(0, nx * lx + ny * ly + nz * lz);
          var spec = land ? 0 : Math.pow(Math.max(0, 2 * shade * nz - lz), 24);
          v = (land ? 0.95 : 0.4) * shade + 0.7 * spec;
          var lat = Math.asin(Math.max(-1, Math.min(1, py))), lon = Math.atan2(px, pz);
          var gl = Math.abs(lat / GRID - Math.round(lat / GRID)), go = Math.abs(lon / GRID - Math.round(lon / GRID));
          if (Math.min(gl, go * Math.cos(lat)) < 0.03) v = Math.max(v, 0.35 + 0.4 * shade);
          v *= 1 - 0.5 * Math.pow(Math.sqrt(d2), 6);
        } else {
          v = 0.4 * Math.exp(-(Math.sqrt(d2) - 1) * 9);
          if (hash(x, y) > 0.996) v = 0.6 + 0.4 * Math.sin(t * 3 + x);
        }
        lum[y * w + x] = v;
      }
    }
    return lum;
  }

  // ---- pictures: one per section, standing on the page with no background ----
  // Each returns lum plus alpha; uncovered pixels stay transparent.

  var PICTURES = { '': 'almond', work: 'coffee', text: 'pen', food: 'board' };
  var SCENE_OF = { almond: almondScene, coffee: coffeeScene, pen: penScene, board: boardScene };

  function pictureView() {
    if (state.scene !== 'section') return state.scene;
    return PICTURES[location.pathname.split('/')[1] || ''] || null;
  }

  var stage = null, maskStage = null, local = null, lastFrame = 0;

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

  // As in the painting: long gnarled branches entering from the bottom corners
  // and spreading diagonally across, kinked at every node, side shoots
  // alternating, twigs ending in blossom. Every piece notes when it grows in.
  function growAlmond(W) {
    var segs = [], blooms = [], seed = 7, GROW = Math.max(45, W / 8);
    function rnd() {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    }
    function turn(d, a) {
      var c = Math.cos(a), s = Math.sin(a);
      return [d[0] * c - d[1] * s, d[0] * s + d[1] * c, d[2]];
    }
    function bloom(at, reach, trunk, delay) {
      blooms.push({
        c: vadd(at, [(rnd() - 0.5) * 5, (rnd() - 0.5) * 5, (rnd() - 0.5) * 6]),
        n: vnorm([(rnd() - 0.5) * 2, (rnd() - 0.5) * 2, -0.5 - rnd()]),
        r: 5 + rnd() * 3,
        bud: rnd() < 0.18,
        spin: rnd() * 6.28,
        reach: reach,
        trunk: trunk,
        born: delay + reach / GROW + 0.2 + rnd() * 0.9
      });
    }
    function grow(p, dir, len, thick, level, reach, trunk, delay) {
      var steps = [main, 5, 3][level], kink = rnd() < 0.5 ? -1 : 1, side = kink;
      for (var k = 0; k < steps; k++) {
        kink = -kink;
        dir = vnorm(vadd(turn(dir, kink * (0.12 + rnd() * 0.2)), [0, 0, (rnd() - 0.5) * 0.25]));
        // Stay inside the band: shy of the top edge, never back into the ground.
        if (p[1] < 32) dir = vnorm(vadd(dir, [0, 0.45, 0]));
        if (p[1] > 80 && dir[1] > -0.2) dir = vnorm(vadd(dir, [0, -0.3, 0]));
        var seg = len * (0.8 + rnd() * 0.4), q = vadd(p, vmul(dir, seg)), next = thick * (level ? 0.84 : 0.9);
        segs.push({ a: p, b: q, w: (thick + next) * 0.65, reach: reach, reach2: reach + seg, trunk: trunk, born: delay + reach / GROW, dur: seg / GROW });
        reach += seg;
        if (level < 2 && k > 0 && rnd() < (level ? 0.5 : 0.7)) {
          side = -side;
          var child = vnorm(vadd(turn(dir, side * (0.6 + rnd() * 0.5)), [0, 0, (rnd() - 0.5) * 0.8]));
          grow(q, child, len * 0.6, next * 0.6, level + 1, reach, trunk, delay);
        }
        if (level >= 1) for (var b = Math.floor(rnd() * 3); b > 0; b--) bloom(q, reach, trunk, delay);
        p = q;
        thick = next;
      }
      for (var tip = 2 + Math.floor(rnd() * 3); tip > 0; tip--) bloom(p, reach, trunk, delay);
    }
    // Main branches long enough that the two from each corner meet across their span.
    var pairs = Math.max(1, Math.round(W / 600)), main = Math.max(8, Math.round((W / pairs) * 0.045));
    for (var i = 0; i < pairs; i++) {
      var x0 = (W * i) / pairs, x1 = (W * (i + 1)) / pairs;
      grow([x0 - 8, 104, 8], vnorm([0.8, -0.6, 0]), 15, 5, 0, 0, i * 3, i * 0.3);
      grow([x1 + 8, 100, -12], vnorm([-0.85, -0.5, 0.05]), 14, 4.5, 0, 0, i * 3 + 1, 0.5 + i * 0.3);
      grow([x0 + (x1 - x0) * 0.35, 106, 45], vnorm([0.5, -0.85, 0]), 12, 3.5, 0, 0, i * 3 + 2, 1 + i * 0.3);
    }
    return { W: W, segs: segs, blooms: blooms };
  }

  // A shared kit for pictures drawn with canvas paths: every shape also lands on
  // a mask, coloured with an id into `pins` (the offset that pins the dither
  // pattern to it, and whether it is an object of interest). Ids sit 16 levels
  // apart, because antialiased blending drifts a colour by a level or two.
  function canvasKit(w, h) {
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
    // Drawing helpers, in u (100 u = canvas height).
    var s = h / 100;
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
    var s = h / 100, W = w / s, dt = frameTime(), react = state.parallax && !still;
    // Fog fades into the page; branches are dark on a light page, rimmed on a dark one.
    var PAGE = root.classList.contains('light') ? 1 : 0;
    var BR = PAGE ? [0.02, 0.16, 0.34] : [0.75, 0.3, 0.6];
    if (!almond || almond.W !== Math.round(W)) almond = growAlmond(Math.round(W));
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

    // Petals shaken loose, more in a stronger wind; they ride it, then tumble down.
    if (petals.length < 40 && Math.random() < dt * (0.3 + windLevel * 8)) {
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
    return kit.read();
  }

  // ---- fountain pen (Text): held by the pointer it writes where you move;
  // left alone it writes cursive of its own. The nib is cut at an angle, so
  // the line swells and thins with direction. Wet ink is Bayer, and as it
  // dries it turns to blue noise and fades back into the page. ----

  var quill = { x: 30, y: 60, lift: 1, lean: 0, ink: [], stroke: 0, idle: 0, auto: 0 };

  function penScene(w, h, t) {
    var kit = canvasKit(w, h), pen = kit.pen, pin = kit.pin, line = kit.line, dot = kit.dot, poly = kit.poly;
    var s = h / 100, W = w / s, dt = frameTime(), react = state.parallax && !still, now = performance.now() / 1000;
    var PAGE = root.classList.contains('light') ? 1 : 0, INK = PAGE ? 0.03 : 0.97, EDGE = PAGE ? 0.02 : 0.75;
    // A black pen on a light page, a silver one on a dark page.
    var BODY = PAGE ? 0.14 : 0.5, SHINE = PAGE ? 0.62 : 0.95;
    var q = quill, held = react && local, tx = q.x, ty = q.y, down = false;

    if (held) {
      q.idle = 0;
      tx = local.x / s;
      ty = local.y / s;
      down = true;
    } else if ((q.idle += dt) > 1.2 || !react) {
      // Cursive: a trochoid's loops along a line, the letters varying in height.
      q.auto += dt;
      var x0 = W * 0.2, span = W * 0.6, a = 1.7, speed = 16, period = span / speed + 1.4, k = q.auto % period;
      if (k < span / speed) {
        var phi = (k * speed) / a, row = Math.floor(q.auto / period);
        var tall = 5 + 9 * vnoise(phi * 0.35, row * 3.1);
        tx = x0 + a * phi - 3.4 * Math.sin(phi);
        ty = 66 - tall * 0.5 * (1 - Math.cos(phi));
        down = true;
      } else {
        tx = x0;
        ty = 66;
      }
    }
    var follow = down ? 1 : 1 - Math.pow(1e-3, dt);
    var nx = q.x + (tx - q.x) * follow, ny = q.y + (ty - q.y) * follow;
    var vx = dt ? (nx - q.x) / dt : 0;
    var wasDown = q.lift < 0.15;
    q.lift += ((down ? 0 : 1) - q.lift) * (1 - Math.pow(1e-4, dt));
    q.lean += (Math.max(-0.3, Math.min(0.3, vx * 0.004)) - q.lean) * (1 - Math.pow(0.01, dt));
    if (q.lift < 0.15) {
      if (!wasDown) q.stroke++;
      var last = q.ink[q.ink.length - 1];
      if (!last || last.stroke !== q.stroke || Math.hypot(nx - last.x, ny - last.y) > 0.3) {
        var dir = last && last.stroke === q.stroke ? Math.atan2(ny - last.y, nx - last.x) : 0;
        q.ink.push({ x: nx, y: ny, at: now, stroke: q.stroke, w: 0.45 + 1.4 * Math.abs(Math.sin(dir + 0.8)) });
      }
    }
    q.x = nx;
    q.y = ny;
    q.ink = q.ink.filter(function (p) { return now - p.at < 9; }).slice(-2500);

    // Ink: wet, drying, fading. Dry ink is ground; the wet line is the object of interest.
    pen.lineCap = 'round';
    for (var i = 1; i < q.ink.length; i++) {
      var p0 = q.ink[i - 1], p1 = q.ink[i];
      if (p0.stroke !== p1.stroke) continue;
      var age = now - p1.at, dry = smooth(1.2, 3, age), fade = smooth(5, 9, age);
      pin.hot = dry < 0.5;
      line(p0.x, p0.y, p1.x, p1.y, (p0.w + p1.w) / 2, INK + (PAGE - INK) * (0.4 * dry + 0.6 * fade));
    }
    pen.lineCap = 'butt';

    // The pen, leaning up and to the right, lifting off the page when it is not writing.
    var lift = q.lift * 5, ang = 0.55 + q.lean;
    var dx = Math.sin(ang), dy = -Math.cos(ang), px = Math.cos(ang), py = Math.sin(ang);
    var nib = [q.x, q.y - lift];
    function at(d, off) { return [nib[0] + dx * d + px * off, nib[1] + dy * d + py * off]; }
    function band(d0, d1, w0, w1, base, hi) {
      var pts = [at(d0, -w0 / 2), at(d1, -w1 / 2), at(d1, w1 / 2), at(d0, w0 / 2)], mid = (d0 + d1) / 2, wm = (w0 + w1) / 2;
      kit.shade(pts, at(mid, -wm / 2), at(mid, wm / 2), [[0, base * 0.3], [0.3, hi], [0.55, base], [1, base * 0.2]], EDGE);
    }
    // Its shadow, on a light page: joined to the nib while writing, apart when lifted.
    if (PAGE) {
      var sa = ang + 0.45, sdx = Math.sin(sa), sdy = -Math.cos(sa), spx = Math.cos(sa), spy = Math.sin(sa);
      var sb = [q.x + q.lift * 6, q.y + q.lift * 3];
      pin.hot = false;
      poly([
        [sb[0], sb[1]],
        [sb[0] + sdx * 60 - spx * 3.6, sb[1] + sdy * 60 - spy * 3.6],
        [sb[0] + sdx * 60 + spx * 3.6, sb[1] + sdy * 60 + spy * 3.6]
      ], 0.62);
    }
    pin.hot = true;
    pin.x = Math.round(nib[0] * s);
    pin.y = Math.round(nib[1] * s);
    band(23, 58, 6.4, 6.8, BODY, SHINE);
    band(58, 64, 6.8, 5.4, BODY, SHINE);
    dot(at(64, 0)[0], at(64, 0)[1], 2.6, BODY);
    band(21, 23, 6.2, 6.4, 0.85, 1);
    band(9, 21, 4.4, 5.8, BODY * 1.2, SHINE * 0.9);
    // Clip, on the side facing the light.
    var c0 = at(36, -2.4), c1 = at(60, -2.4);
    line(c0[0], c0[1], c1[0], c1[1], 1, 0.95);
    dot(c0[0], c0[1], 1, 0.95);
    // Nib: steel, a slit and a breather hole.
    kit.shade([nib, at(10, -2.4), at(11, 0), at(10, 2.4)], at(6, -2.4), at(6, 2.4), [[0, 0.55], [0.35, 1], [1, 0.45]], EDGE);
    var s0 = at(0.6, 0), s1 = at(6.5, 0);
    line(s0[0], s0[1], s1[0], s1[1], 0.35, 0.05);
    dot(s1[0], s1[1], 0.7, 0.05);
    pin.hot = false;
    pin.x = pin.y = 0;
    return kit.read();
  }

  // ---- cutting board (Food): a cucumber, and a knife held by the pointer.
  // Bring the knife down through the cucumber to cut it; thin slices tip
  // over. Left alone, it chops by itself, and when it is all sliced, the
  // board is swept and a new cucumber rolls on. The board is ground (blue
  // noise); cucumber and knife are objects of interest (Bayer). ----

  var CUKE = { start: -38, end: 10, r: 7 }, kitchen = null;

  function freshKitchen() {
    return { logs: [{ x0: CUKE.start, x1: CUKE.end, off: -150, to: 0 }], slices: [], kx: 40, ky: 26, idle: 0, auto: 0, sweep: 0 };
  }

  function hull(pts) {
    pts = pts.slice().sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    function cross(o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); }
    var lower = [], upper = [];
    pts.forEach(function (p) {
      while (lower.length > 1 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    });
    pts.slice().reverse().forEach(function (p) {
      while (upper.length > 1 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    });
    return lower.slice(0, -1).concat(upper.slice(0, -1));
  }

  function boardScene(w, h, t) {
    var kit = canvasKit(w, h), pen = kit.pen, pin = kit.pin, line = kit.line, dot = kit.dot, poly = kit.poly;
    var s = h / 100, W = w / s, dt = frameTime(), react = state.parallax && !still;
    var PAGE = root.classList.contains('light') ? 1 : 0, EDGE = PAGE ? 0.02 : 0.75, R = CUKE.r;
    if (!kitchen) kitchen = freshKitchen();
    var K = kitchen;

    // Orthographic, from the front right and above, so cut faces turn towards you.
    var SC = 1.3, CXU = W / 2, CYU = 63, yaw = -0.8, el = 0.45;
    var cyw = Math.cos(yaw), syw = Math.sin(yaw), ce = Math.cos(el), se = Math.sin(el);
    function P(p) {
      var x1 = p[0] * cyw + p[2] * syw, z1 = -p[0] * syw + p[2] * cyw;
      return [CXU + x1 * SC, CYU - (p[1] * ce - z1 * se) * SC, p[1] * se + z1 * ce];
    }
    function facing(n) { return P(n)[2] - P([0, 0, 0])[2] > 0; }
    function ring(c, u, v, r, n) {
      var pts = [];
      for (var i = 0; i < (n || 18); i++) {
        var th = (i / (n || 18)) * Math.PI * 2;
        pts.push(P(vadd(c, vadd(vmul(u, r * Math.cos(th)), vmul(v, r * Math.sin(th))))));
      }
      return pts;
    }
    function pinAt(dx, hot) {
      pin.hot = hot;
      pin.x = Math.round((P([dx, 0, 0])[0] - P([0, 0, 0])[0]) * s);
      pin.y = 0;
    }
    // A cut face: pale flesh, the seed bed, seeds, and the skin as a ring.
    function face(c, u, v) {
      poly(ring(c, u, v, R), 0.9, 0.12, 0.9);
      poly(ring(c, u, v, R * 0.55), 0.72);
      for (var i = 0; i < 6; i++) {
        var th = (i * Math.PI) / 3 + 0.5, sp = P(vadd(c, vadd(vmul(u, R * 0.36 * Math.cos(th)), vmul(v, R * 0.36 * Math.sin(th)))));
        dot(sp[0], sp[1], 0.55, 0.25);
      }
    }

    // ---- the knife: the pointer holds it; idle, it chops on its own ----
    var tx = K.kx, ty = K.ky, held = react && local && !K.sweep;
    if (held) {
      K.idle = 0;
      var mu = local.x / s, mv = local.y / s;
      tx = (mu - CXU) / (SC * cyw);
      ty = (CYU - mv) / (SC * ce);
    } else if ((K.idle += dt) > 1.2 || !react) {
      var target = null;
      K.logs.forEach(function (L) { if (L.x1 - L.x0 > 7 && (!target || L.x1 + L.to > target.x1 + target.to)) target = L; });
      K.auto += dt;
      if (target && !K.sweep) tx = target.x1 + target.to - 4.5;
      ty = 22 * (0.5 + 0.5 * Math.cos(K.auto * 4.5));
    }
    var grip = 1 - Math.pow(1e-6, dt);
    K.kx += (Math.max(-42, Math.min(40, tx)) - K.kx) * grip;
    K.ky += (Math.max(0, Math.min(22, ty)) - K.ky) * grip;

    // A cut: the edge was lifted clear of the cucumber, then came down to the board.
    if (K.ky >= 2 * R + 1) K.armed = true;
    if (K.armed && K.ky <= R * 0.6 && !K.sweep) {
      K.armed = false;
      var cut = null;
      K.logs.forEach(function (L) {
        if (K.kx > L.x0 + L.off + 1.2 && K.kx < L.x1 + L.off - 1.2) cut = L;
      });
      if (cut) {
        var c = K.kx - cut.off, right = { x0: c, x1: cut.x1, off: cut.off, to: cut.to + 2.5 };
        cut.x1 = c;
        K.logs.push(right);
      }
    }
    // Pieces thinner than a finger tip over, falling to the right.
    K.logs = K.logs.filter(function (L) {
      if (L.x1 - L.x0 >= 9 || L.x0 === CUKE.start) return true;
      K.slices.push({ x: L.x1 + L.off, th: L.x1 - L.x0, phi: 0, vphi: 1.5, off: 0 });
      return false;
    });
    K.logs.forEach(function (L) { L.off += (L.to - L.off) * (1 - Math.pow(0.02, dt)); });
    K.slices.forEach(function (sl) {
      if (sl.phi < Math.PI / 2 || sl.vphi > 0) {
        sl.vphi += 30 * Math.sin(sl.phi + 0.2) * dt;
        sl.phi += sl.vphi * dt;
        if (sl.phi > Math.PI / 2) {
          sl.phi = Math.PI / 2;
          sl.vphi = Math.abs(sl.vphi) > 1 ? -sl.vphi * 0.2 : 0;
        }
      }
    });

    // All sliced: sweep everything off to the right, then a new cucumber rolls on.
    var whole = K.logs.some(function (L) { return L.x1 - L.x0 > 12; });
    if (!whole || K.slices.length > 18) K.sweep += dt;
    if (K.sweep > 1.5) K = kitchen = freshKitchen();
    var swept = K.sweep > 0.4 ? Math.pow((K.sweep - 0.4) * 3, 2) * 30 : 0;

    // ---- the board ----
    pinAt(0, false);
    var BX = 46, BZ = 18, BT = 4;
    poly([P([BX, 0, BZ]), P([BX, 0, -BZ]), P([BX, -BT, -BZ]), P([BX, -BT, BZ])], 0.42, EDGE);
    poly([P([-BX, 0, BZ]), P([BX, 0, BZ]), P([BX, -BT, BZ]), P([-BX, -BT, BZ])], 0.3, EDGE);
    poly([P([-BX, 0, -BZ]), P([BX, 0, -BZ]), P([BX, 0, BZ]), P([-BX, 0, BZ])], 0.84, EDGE);
    for (var g = 0; g < 7; g++) {
      var gz = -BZ + 3 + g * 5 + Math.sin(g * 2.3) * 1.5, prev = null;
      for (var gx = -BX + 3; gx <= BX - 3; gx += 6) {
        var gp = P([gx, 0, gz + Math.sin(gx * 0.05 + g) * 1.2]);
        if (prev) line(prev[0], prev[1], gp[0], gp[1], 0.3, 0.56);
        prev = gp;
      }
    }

    // ---- slices, oldest first so each falls onto the last ----
    K.slices.forEach(function (sl) {
      var x = sl.x + swept, c = Math.cos(sl.phi), sn = Math.sin(sl.phi);
      var centre = [x - (sl.th / 2) * c + R * sn, (sl.th / 2) * sn + R * c, 0];
      var n = [-c, sn, 0], u = [sn, c, 0], v = [0, 0, 1];
      var fa = vadd(centre, vmul(n, sl.th / 2)), fb = vsub(centre, vmul(n, sl.th / 2));
      pinAt(x, true);
      poly(hull(ring(fa, u, v, R).concat(ring(fb, u, v, R))), 0.16, EDGE);
      if (facing(n)) face(fa, u, v);
      else if (facing(vmul(n, -1))) face(fb, u, v);
    });

    // ---- the cucumber, left to right; the knife slots in where it stands ----
    var knifeDrawn = false;
    function knife() {
      knifeDrawn = true;
      pinAt(0, true);
      var x = K.kx, y = K.ky;
      function k3(yy, zz) { return P([x, y + yy, zz]); }
      // A nakiri: a tall square blade that reads even at an angle, a dark wooden handle.
      kit.shade([k3(2, -20), k3(0, -17), k3(0, 10), k3(13, 10), k3(13, -20)],
        k3(13, 0), k3(0, 0), [[0, 0.55], [0.55, 0.85], [0.85, 0.6], [0.9, 1], [1, 1]], EDGE);
      line(k3(13, -20)[0], k3(13, -20)[1], k3(13, 10)[0], k3(13, 10)[1], 0.5, 0.95);
      kit.shade([k3(8.5, 10), k3(12.5, 10), k3(12, 30), k3(9, 30)], k3(12.5, 20), k3(8.5, 20), [[0, 0.4], [0.35, 0.14], [1, 0.03]], EDGE);
    }
    K.logs.slice().sort(function (a, b) { return a.x0 - b.x0; }).forEach(function (L) {
      var xs = L.x0 + L.off + swept, xe = L.x1 + L.off + swept;
      if (!knifeDrawn && xs > K.kx) knife();
      pinAt(L.off + swept, true);
      var u = [0, 1, 0], v = [0, 0, 1], body = hull(ring([xs, R, 0], u, v, R).concat(ring([xe, R, 0], u, v, R)));
      var top = P([0, 2 * R, 0]), bottom = P([0, 0, R]);
      kit.shade(body, [0, top[1]], [0, bottom[1]], [[0, 0.35], [0.25, 0.72], [0.55, 0.3], [1, 0.06]], EDGE);
      // Skin bumps where they face us, placed along the original cucumber so they stay put.
      for (var b = Math.ceil(L.x0 / 4); b * 4 < L.x1; b++) {
        var th = 0.5 + hash(b, 3) * 1.9, bx = b * 4 + hash(b, 5) * 2;
        if (bx < L.x0 + 0.8 || bx > L.x1 - 0.8) continue;
        var bp = P([bx + L.off + swept, R + R * Math.sin(th), R * Math.cos(th)]);
        dot(bp[0], bp[1], 0.45, 0.78);
      }
      if (L.x1 === CUKE.end) poly(ring([xe, R, 0], u, v, R * 0.92), 0.24, EDGE);
      else face([xe, R, 0], u, v);
    });
    if (!knifeDrawn) knife();
    pin.hot = false;
    pin.x = pin.y = 0;
    return kit.read();
  }

  // ---- coffee: a cup on its saucer, raymarched. It tilts towards the pointer;
  // the coffee stays level and sloshes a little behind. Steam rises in world
  // space and leans in the wind of the pointer. ----

  var cup = { roll: 0, pitch: 0, yaw: 0, vr: 0, vp: 0, vy: 0, sr: 0, sp: 0, vsr: 0, vsp: 0, steamWind: 0, lastX: null };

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

  function coffeeScene(w, h, t, ox, oy) {
    var dt = frameTime(), react = state.parallax && !still;
    var PAGE = root.classList.contains('light') ? 1 : 0;

    // The cup springs towards the pointer with a little overshoot.
    var tr = react ? -ox * 0.7 : 0, tp = react ? oy * 0.6 : 0, ty = react ? ox * 0.9 : 0;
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
    var px = local ? local.x : null;
    if (react && px !== null && cup.lastX !== null) cup.steamWind += (px - cup.lastX) * 0.02;
    cup.lastX = react ? px : null;
    cup.steamWind *= Math.pow(0.3, dt);

    var R = rotation(cup.roll, cup.pitch, cup.yaw);
    var level = toCup(R, vnorm([Math.sin(-cup.sr), Math.cos(cup.sr) * Math.cos(cup.sp), Math.sin(cup.sp)]));
    // The surface passes through the cup's axis at 1.12, wherever the cup leans.
    var surface = [level[0], level[1], level[2], 0];

    var target = [0, 0.6, 0], el = 0.62, dist = 6;
    var eye = [0, target[1] + dist * Math.sin(el), dist * Math.cos(el)];
    var fwd = vnorm(vsub(target, eye)), right = vnorm(vcross(fwd, [0, 1, 0])), up = vcross(right, fwd);
    // Steam top to saucer rim spans about 0.57 foc, plus room to tilt.
    var foc = h * 1.35, cx = w / 2, cy = h * 0.47;
    var LIGHT = vnorm([-0.6, 0.8, 0.45]), lightCup = toCup(R, LIGHT);
    var eyeCup = toCup(R, eye);

    var lum = new Float32Array(w * h), alpha = new Float32Array(w * h), part1 = new Uint8Array(w * h), depth = new Float32Array(w * h);
    function project(p) {
      var d = vsub(p, eye), z = vdot(d, fwd);
      return [cx + (foc * vdot(d, right)) / z, cy - (foc * vdot(d, up)) / z];
    }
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

    // Steam: wisps rising straight up in world space from the coffee, leaning in the wind.
    var top = toWorld(R, [0, 1.12, 0]), ink = PAGE ? 0 : 1;
    for (var wisp = 0; wisp < 3; wisp++) {
      for (var j = 0; j < 60; j++) {
        var hgt = j / 60, ph = wisp * 2.1;
        var life = Math.sin(Math.PI * hgt) * (0.6 + 0.4 * Math.sin(t * 0.8 + ph));
        var sx = top[0] + (wisp - 1) * 0.18 + Math.sin(hgt * 7 - t * 1.6 + ph) * 0.1 * (0.4 + hgt) + cup.steamWind * hgt * hgt;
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
    return { lum: lum, alpha: alpha, mask: { data: data, pins: [{ x: 0, y: 0, hot: false }, { x: 0, y: 0, hot: true }] } };
  }

  var banner = null, clock = 0, lastBanner = 0;

  function drawBanner() {
    var view = pictureView();
    var foot = view === 'almond';
    if (!state.sky || (state.scene === 'section' && !view)) {
      if (banner) banner.remove();
      banner = null;
      document.body.classList.remove('lab-foot');
      return;
    }
    // The almond tree grows at the foot of the page; everything else heads it.
    if (banner && banner.classList.contains('foot') !== foot) {
      banner.remove();
      banner = null;
    }
    if (!banner) {
      banner = document.createElement('canvas');
      banner.id = 'lab-sky';
      banner.setAttribute('aria-hidden', 'true');
      if (foot) {
        banner.classList.add('foot');
        document.body.append(banner);
      } else {
        if (document.querySelector('.name')) banner.classList.add('home');
        document.body.insertBefore(banner, document.body.firstChild);
      }
    }
    document.body.classList.toggle('lab-foot', foot);
    var picture = !!SCENE_OF[view];
    banner.classList.toggle('picture', picture);
    banner.classList.toggle('tall', view === 'coffee' || view === 'board');
    var w = Math.ceil(banner.clientWidth / state.px);
    var h = Math.ceil(banner.clientHeight / state.px);
    var react = state.parallax && !still;
    var ox = react ? pointer.x - 0.5 : 0, oy = react ? pointer.y - 0.5 : 0;
    var c = colours();
    if (picture) {
      // Pictures: bright stays light in both themes; the page shows through.
      var pic = SCENE_OF[view](w, h, clock, ox, oy);
      paint(banner, dither(pic.lum, w, h, pic.mask), w, h, c.light, c.dark, dither(pic.alpha, w, h));
      return;
    }
    var lum = state.scene === 'pond' ? pondScene(w, h)
      : state.scene === 'globe' ? globe(w, h, clock, ox, oy)
      : sky(w, h, clock / 40, ox, oy);
    paint(banner, dither(lum, w, h), w, h, c.ink, c.bg);
  }

  // ---- cursor trail: energy stamped by the pointer, decaying through the dither ----

  var trail = null, lastPoint = null;

  function trailGrid() {
    var w = Math.ceil(innerWidth / state.px), h = Math.ceil(innerHeight / state.px);
    if (trail && trail.w === w && trail.h === h) return trail;
    if (!trail) {
      var canvas = document.createElement('canvas');
      canvas.id = 'lab-trail';
      canvas.setAttribute('aria-hidden', 'true');
      document.body.insertBefore(canvas, document.body.firstChild);
      trail = { canvas: canvas };
    }
    trail.w = w;
    trail.h = h;
    trail.e = new Float32Array(w * h);
    return trail;
  }

  function stamp(x0, y0, x1, y1) {
    var g = trailGrid(), r = 7, steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 2));
    for (var s = 0; s <= steps; s++) {
      var gx = (x0 + ((x1 - x0) * s) / steps) / state.px, gy = (y0 + ((y1 - y0) * s) / steps) / state.px;
      for (var y = Math.max(0, Math.floor(gy - r)); y < Math.min(g.h, gy + r); y++) {
        for (var x = Math.max(0, Math.floor(gx - r)); x < Math.min(g.w, gx + r); x++) {
          var d = Math.hypot(x - gx, y - gy);
          if (d < r) g.e[y * g.w + x] = Math.min(0.6, g.e[y * g.w + x] + (0.3 * (1 - d / r)) / Math.sqrt(steps));
        }
      }
    }
  }

  function stepTrail() {
    if (!state.trail || still) {
      if (trail) trail.canvas.remove();
      trail = null;
      return false;
    }
    if (!trail) return false;
    var e = trail.e, live = false;
    for (var i = 0; i < e.length; i++) {
      if (e[i] === 0) continue;
      e[i] = e[i] < 0.01 ? 0 : e[i] * 0.94;
      live = true;
    }
    paint(trail.canvas, dither(e, trail.w, trail.h), trail.w, trail.h, colours().ink, null);
    return live;
  }

  // ---- one loop for everything that moves ----

  var looping = false;

  function loop(now) {
    pointer.x += (pointer.tx - pointer.x) * 0.08;
    pointer.y += (pointer.ty - pointer.y) * 0.08;
    var settling = Math.abs(pointer.tx - pointer.x) + Math.abs(pointer.ty - pointer.y) > 0.002;
    var timed = state.scene !== 'sky' || state.drift;
    var busy = state.sky && !still && !!pictureView() && (timed || (state.parallax && settling));
    if (busy && now - lastBanner > (state.scene === 'sky' ? 50 : 33)) {
      if (timed) clock = now / 1000;
      lastBanner = now;
      drawBanner();
    }
    var trailing = stepTrail();
    if (busy || trailing) requestAnimationFrame(loop);
    else looping = false;
  }

  function wake() {
    if (looping) return;
    looping = true;
    requestAnimationFrame(loop);
  }

  addEventListener('pointermove', function (event) {
    pointer.tx = event.clientX / innerWidth;
    pointer.ty = event.clientY / innerHeight;
    if (state.trail && !still) {
      var from = lastPoint || { x: event.clientX, y: event.clientY };
      stamp(from.x, from.y, event.clientX, event.clientY);
    }
    local = null;
    if (state.sky && banner) {
      var rect = banner.getBoundingClientRect();
      if (event.clientY >= rect.top && event.clientY < rect.bottom) {
        local = { x: (event.clientX - rect.left) / state.px, y: (event.clientY - rect.top) / state.px };
        if (state.scene === 'pond' && pond) splash(local.x, local.y, 4, 3);
      }
    }
    lastPoint = { x: event.clientX, y: event.clientY };
    wake();
  }, { passive: true });

  root.addEventListener('pointerleave', function () {
    lastPoint = null;
    local = null;
  });

  // ---- dithered title ----

  function drawTitle() {
    var el = document.querySelector('.name');
    if (!el) return;
    if (!state.title) {
      el.classList.remove('lab-dithered');
      el.style.backgroundImage = '';
      return;
    }
    var w = 64, h = Math.max(1, Math.ceil(el.offsetHeight / state.px));
    var lum = new Float32Array(w * h);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) lum[y * w + x] = 1 - 0.62 * (y / h);
    }
    var canvas = document.createElement('canvas');
    paint(canvas, dither(lum, w, h), w, h, colours().ink, null);
    el.style.backgroundImage = 'url(' + canvas.toDataURL() + ')';
    el.style.backgroundSize = w * state.px + 'px ' + h * state.px + 'px';
    el.classList.add('lab-dithered');
  }

  // ---- dithered images ----

  function drawImages() {
    document.querySelectorAll('canvas.lab-img').forEach(function (c) { c.remove(); });
    document.querySelectorAll('main img').forEach(function (img) {
      img.classList.remove('lab-hidden');
      if (!state.images) return;
      if (!img.complete) {
        img.addEventListener('load', drawImages, { once: true });
        return;
      }
      var cw = img.clientWidth, ch = img.clientHeight;
      var w = Math.max(1, Math.round(cw / state.px)), h = Math.max(1, Math.round(ch / state.px));
      var canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
      canvas.width = w;
      canvas.height = h;
      ctx.drawImage(img, 0, 0, w, h);
      var src = ctx.getImageData(0, 0, w, h).data, lum = new Float32Array(w * h);
      for (var i = 0; i < lum.length; i++) {
        var v = brightness([src[i * 4], src[i * 4 + 1], src[i * 4 + 2]]) / 255;
        lum[i] = Math.min(1, Math.max(0, (v - 0.5) * 1.15 + 0.5));
      }
      var c = colours();
      paint(canvas, dither(lum, w, h), w, h, c.light, c.dark);
      canvas.className = 'lab-img';
      canvas.title = 'Click to toggle the original';
      canvas.style.width = cw + 'px';
      canvas.style.height = ch + 'px';
      canvas.addEventListener('click', function () { flip(img, canvas); });
      img.addEventListener('click', function () { flip(img, canvas); }, { once: true });
      img.after(canvas);
      img.classList.add('lab-hidden');
    });
  }

  function flip(img, canvas) {
    var showOriginal = !img.classList.toggle('lab-hidden');
    canvas.classList.toggle('lab-hidden', showOriginal);
    if (showOriginal) img.addEventListener('click', function () { flip(img, canvas); }, { once: true });
  }

  function redraw() {
    drawBanner();
    drawTitle();
    drawImages();
    wake();
  }

  // ---- dissolve theme switch ----

  var passing = false;
  document.addEventListener('click', function (event) {
    if (passing || !state.dissolve || !document.startViewTransition) return;
    var button = event.target.closest('#theme');
    if (!button || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    event.stopPropagation();
    document.startViewTransition(function () {
      passing = true;
      button.click();
      passing = false;
    });
  }, true);

  // ---- panel ----

  var SCENES = [
    ['section', 'By section'],
    ['almond', 'Almond Blossom (Van Gogh)'],
    ['coffee', 'Coffee'],
    ['pen', 'Fountain pen'],
    ['board', 'Cutting board'],
    ['sky', 'Sea and sky'],
    ['pond', 'Pond'],
    ['globe', 'Globe']
  ];
  var TIME_OPTIONS = [
    ['auto', 'Your clock'],
    ['dawn', 'Dawn'],
    ['noon', 'Noon'],
    ['dusk', 'Dusk'],
    ['night', 'Night']
  ];
  var ALGOS = [
    ['obra', 'Obra Dinn (blue noise + Bayer)'],
    ['blue', 'Blue noise'],
    ['bayer8', 'Bayer 8×8'],
    ['bayer4', 'Bayer 4×4'],
    ['atkinson', 'Atkinson'],
    ['floyd', 'Floyd–Steinberg'],
    ['noise', 'White noise']
  ];
  var CHECKS = [
    ['bits', '1-bit details'],
    ['sky', 'Banner scene'],
    ['parallax', 'Mouse reaction'],
    ['drift', 'Drifting clouds'],
    ['trail', 'Cursor trail'],
    ['title', 'Dithered name'],
    ['images', 'Dither images'],
    ['dissolve', 'Dissolve theme switch']
  ];

  function select(key, label, options) {
    var wrap = document.createElement('label'), el = document.createElement('select');
    wrap.textContent = label;
    options.forEach(function (o) {
      var opt = new Option(o[1], o[0]);
      opt.selected = String(state[key]) === String(o[0]);
      el.add(opt);
    });
    el.addEventListener('change', function () {
      state[key] = key === 'px' ? Number(el.value) : el.value;
      save();
      apply();
      redraw();
    });
    wrap.append(el);
    return wrap;
  }

  function check(key, label) {
    var wrap = document.createElement('label'), el = document.createElement('input');
    el.type = 'checkbox';
    el.checked = !!state[key];
    el.addEventListener('change', function () {
      state[key] = el.checked;
      save();
      apply();
    });
    wrap.append(label, el);
    return wrap;
  }

  function panel() {
    var details = document.createElement('details'), summary = document.createElement('summary');
    var form = document.createElement('form'), reset = document.createElement('button');
    details.id = 'lab';
    summary.textContent = 'Dither lab';
    form.append(
      select('scene', 'Scene', SCENES),
      select('time', 'Time', TIME_OPTIONS),
      select('algo', 'Dither', ALGOS),
      select('px', 'Pixel', [[1, '1px'], [2, '2px'], [3, '3px'], [4, '4px']])
    );
    CHECKS.forEach(function (c) { form.append(check(c[0], c[1])); });
    reset.type = 'button';
    reset.textContent = 'Reset';
    reset.addEventListener('click', function () {
      state = Object.assign({}, defaults);
      save();
      apply();
      details.replaceWith(panel());
      document.getElementById('lab').open = true;
    });
    form.append(reset);
    form.addEventListener('submit', function (e) { e.preventDefault(); });
    details.append(summary, form);
    // nav.js listens on document; keep panel keystrokes from navigating away.
    details.addEventListener('keydown', function (e) { e.stopPropagation(); });
    return details;
  }

  document.addEventListener('DOMContentLoaded', function () {
    document.body.append(panel());
    redraw();
    // Theme, flags and pixel size all live on <html>; any change redraws.
    new MutationObserver(redraw).observe(root, {
      attributes: true,
      attributeFilter: ['class', 'style']
    });
    var resized;
    addEventListener('resize', function () {
      clearTimeout(resized);
      resized = setTimeout(redraw, 150);
    });
  });
})();
