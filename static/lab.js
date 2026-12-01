// Dither lab: experimental, branch-only. Every effect is a toggle in the
// panel at the bottom left, persisted in localStorage under "lab".
(function () {
  var root = document.documentElement;
  var defaults = {
    scene: 'hamburg',
    time: 'auto',
    season: 'auto',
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
      return Object.assign({}, defaults, JSON.parse(localStorage.getItem('lab')));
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
  function paint(canvas, bits, w, h, on, off) {
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext('2d'), img = ctx.createImageData(w, h), d = img.data;
    for (var i = 0; i < bits.length; i++) {
      var c = bits[i] ? on : off;
      if (!c) continue;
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

  // ---- Hamburg: a scene per section ----
  // Drawn in greys with canvas paths in u (100 u = banner height), mirrored
  // into the water, then read back and dithered like everything else.

  var HAMBURG = { '': 'speicherstadt', work: 'harbour', text: 'alster', food: 'fischmarkt' };
  var VIEWS = ['speicherstadt', 'harbour', 'alster', 'fischmarkt', 'mandel'];

  // Today's season unless the panel overrides it. Advent gets its own check,
  // because the Alstertanne arrives in late November, before winter proper.
  function season() {
    if (state.season !== 'auto') return state.season;
    var m = new Date().getMonth();
    return m === 11 || m < 2 ? 'winter' : m < 5 ? 'spring' : m < 8 ? 'summer' : 'autumn';
  }

  function advent() {
    if (state.season !== 'auto') return state.season === 'winter';
    var now = new Date();
    return now.getMonth() === 11 || (now.getMonth() === 10 && now.getDate() >= 25);
  }

  function fountainSeason() {
    if (state.season !== 'auto') return state.season !== 'winter';
    var m = new Date().getMonth();
    return m >= 3 && m <= 9;
  }

  function hamburgView() {
    if (state.scene !== 'hamburg') return state.scene;
    return HAMBURG[location.pathname.split('/')[1] || ''] || 'speicherstadt';
  }

  var stage = null, maskStage = null, sceneMask = null, local = null, ripples = [], lastRipple = 0, lastLocal = null;
  var gulls = [], swans = [], cranes = [], flakes = [], litWindows = {}, lastFrame = 0;

  function rgb(v) {
    var c = Math.round(Math.max(0, Math.min(1, v)) * 255);
    return 'rgb(' + c + ',' + c + ',' + c + ')';
  }

  // ---- Almond Blossom (Van Gogh, 1890), grown in 3D ----
  // Units are u like the Hamburg views; z runs away from the viewer.

  function vadd(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function vmul(a, k) { return [a[0] * k, a[1] * k, a[2] * k]; }
  function vdot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function vcross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function vnorm(a) { var l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }

  var almond = null, almondSky = null, petals = [], wind = 0, lastWind = null;

  // Gnarled branches from the edges, side shoots, twigs, blossoms on spurs and tips.
  function growAlmond(W) {
    var segs = [], blooms = [], seed = 7;
    function rnd() {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    }
    function turn(d, a) {
      var c = Math.cos(a), s = Math.sin(a);
      return [d[0] * c - d[1] * s, d[0] * s + d[1] * c, d[2]];
    }
    function bloom(at, reach, trunk) {
      blooms.push({
        c: vadd(at, [(rnd() - 0.5) * 5, (rnd() - 0.5) * 5, (rnd() - 0.5) * 6]),
        n: vnorm([(rnd() - 0.5) * 2, (rnd() - 0.5) * 2, -0.5 - rnd()]),
        r: 5 + rnd() * 3,
        bud: rnd() < 0.18,
        spin: rnd() * 6.28,
        reach: reach,
        trunk: trunk
      });
    }
    function grow(p, dir, len, thick, level, reach, trunk) {
      var steps = [7, 5, 3][level];
      for (var k = 0; k < steps; k++) {
        dir = vnorm(vadd(dir, [(rnd() - 0.5) * 0.55, (rnd() - 0.5) * 0.55, (rnd() - 0.5) * 0.3]));
        var q = vadd(p, vmul(dir, len * (0.8 + rnd() * 0.4))), next = thick * 0.88;
        segs.push({ a: p, b: q, w: (thick + next) / 2, reach: reach, reach2: reach + len, trunk: trunk });
        reach += len;
        if (level < 2 && rnd() < 0.55) {
          var side = rnd() < 0.5 ? -1 : 1;
          var child = vnorm(vadd(turn(dir, side * (0.5 + rnd() * 0.5)), [0, 0, (rnd() - 0.5) * 0.8]));
          grow(q, child, len * 0.7, next * 0.6, level + 1, reach, trunk);
        }
        if (level >= 1) for (var b = Math.floor(rnd() * 3); b > 0; b--) bloom(q, reach, trunk);
        p = q;
        thick = next;
      }
      for (var tip = 2 + Math.floor(rnd() * 3); tip > 0; tip--) bloom(p, reach, trunk);
    }
    grow([-12, 112, 10], vnorm([0.75, -0.65, 0.05]), 16, 5, 0, 0, 0);
    grow([W + 12, 70, -15], vnorm([-0.85, -0.45, 0.1]), 15, 4.5, 0, 0, 1);
    grow([W * 0.45, -14, 30], vnorm([0.35, 1, 0]), 13, 3.8, 0, 0, 9);
    var rising = Math.max(1, Math.round(W / 220));
    for (var i = 0; i < rising; i++) {
      var x0 = (W * (i + 0.5)) / rising + (rnd() - 0.5) * 40;
      grow([x0, 116, 15 + rnd() * 40], vnorm([(i % 2 ? 0.45 : -0.45), -1, 0]), 14, 4.2, 0, 0, 2 + i);
    }
    return { W: W, segs: segs, blooms: blooms.slice(0, 420) };
  }

  // The sky is his brushwork: thousands of short dabs along a noise flow field.
  // Static, so it is painted once per size and copied in every frame.
  function paintAlmondSky(w, h, s) {
    var c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    var g = c.getContext('2d');
    g.fillStyle = rgb(0.62);
    g.fillRect(0, 0, w, h);
    g.lineCap = 'round';
    g.lineWidth = Math.max(1, 1.3 * s);
    for (var i = 0, n = (w * h) / 22; i < n; i++) {
      var x = hash(i, 1) * w, y = hash(i, 2) * h;
      var a = (fbm(x / 60, y / 60) - 0.5) * 2.4 + 0.25, len = (3 + hash(i, 3) * 4) * s;
      g.strokeStyle = rgb(hash(i, 4) < 0.5 ? 0.5 : 0.74);
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
      g.stroke();
    }
    return c;
  }

  function hamburgScene(view, w, h, t, ox, oy) {
    if (!stage) stage = document.createElement('canvas');
    if (stage.width !== w || stage.height !== h) {
      stage.width = w;
      stage.height = h;
    }
    var ctx = stage.getContext('2d', { willReadFrequently: true });
    if (!maskStage) maskStage = document.createElement('canvas');
    if (maskStage.width !== w || maskStage.height !== h) {
      maskStage.width = w;
      maskStage.height = h;
    }
    var mctx = maskStage.getContext('2d', { willReadFrequently: true });
    mctx.setTransform(1, 0, 0, 1, 0, 0);
    mctx.fillStyle = 'rgb(8,8,8)';
    mctx.fillRect(0, 0, w, h);

    // Every shape also lands on the mask, coloured with an id into `pins`: the
    // offset that pins the dither pattern to it, and whether it is an object of
    // interest. Ids sit 16 levels apart, because antialiased blending drifts a
    // colour by a level or two and an exact offset would not survive it.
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
    var cel = celestial(hour());
    var light = 0.25 + 0.75 * cel.day, night = cel.day < 0.5;
    // Obra Dinn's trick: dark fields, bright edges. Every shape gets a rim.
    var edge = night ? 0.55 : 0.95;
    var s = h / 100, W = w / s, WL = view === 'alster' ? 62 : view === 'mandel' ? 100 : 72, wl = Math.round(WL * s);
    var now = performance.now(), dt = lastFrame ? Math.min(0.1, (now - lastFrame) / 1000) : 0;
    lastFrame = now;
    var react = state.parallax && !still;
    var dim = 1, shift = 0, afloat = [];
    var r = h * 0.06, bx = w * cel.x - ox * w * 0.02, by = wl - r - cel.elev * (wl - r * 2.5);

    // Sky, per pixel, down to the waterline. The almond tree paints its own.
    var img = ctx.createImageData(w, h), px = img.data;
    for (var y = 0; y < h && view !== 'mandel'; y++) {
      for (var x = 0; x < w; x++) {
        var v = 0;
        if (y < wl) {
          var k = y / wl;
          v = 0.01 + 0.04 * cel.day + 0.07 * k * k * k;
          v += (0.1 + 0.35 * cel.twilight) * Math.exp(-(wl - y) / (h * 0.04));
          var d = Math.hypot(x - bx, y - by);
          if (d < r) v = cel.sun ? 1 : 0.85;
          else v += 0.45 * Math.exp(-(d - r) / (r * (cel.sun ? 1.4 : 0.8)));
          if (night && k < 0.7 && hash(x - Math.round(ox * w * 0.01), y) > 0.995) v = 1;
        }
        var i = (y * w + x) * 4, c = Math.round(Math.min(1, v) * 255);
        px[i] = px[i + 1] = px[i + 2] = c;
        px[i + 3] = 255;
      }
    }
    if (view !== 'mandel') ctx.putImageData(img, 0, 0);

    // ---- drawing kit, in u ----

    function X(u) { return u * s + shift; }
    function Y(u) { return u * s; }
    function tone(v) { return rgb(v * dim); }

    function rect(x, y, rw, rh, v, rim) {
      pen.fillStyle = tone(v);
      pen.fillRect(X(x), Y(y), rw * s, rh * s);
      if (rim && rw * s > 2 && rh * s > 2) {
        pen.strokeStyle = tone(rim);
        pen.lineWidth = 1;
        pen.strokeRect(X(x) + 0.5, Y(y) + 0.5, rw * s - 1, rh * s - 1);
      }
    }

    function path(pts) {
      pen.beginPath();
      pen.moveTo(X(pts[0][0]), Y(pts[0][1]));
      for (var i = 1; i < pts.length; i++) pen.lineTo(X(pts[i][0]), Y(pts[i][1]));
      pen.closePath();
    }

    function poly(pts, v, rim) {
      path(pts);
      pen.fillStyle = tone(v);
      pen.fill();
      if (rim) {
        pen.strokeStyle = tone(rim);
        pen.lineWidth = 1;
        pen.stroke();
      }
    }

    function line(x1, y1, x2, y2, width, v) {
      pen.strokeStyle = tone(v);
      pen.lineWidth = Math.max(0.8, width * s);
      pen.beginPath();
      pen.moveTo(X(x1), Y(y1));
      pen.lineTo(X(x2), Y(y2));
      pen.stroke();
    }

    // Anything under a pixel becomes one crisp pixel; antialiased specks dither away.
    function dot(x, y, radius, v) {
      pen.fillStyle = tone(v);
      if (radius * s < 0.9) {
        pen.fillRect(Math.round(X(x)), Math.round(Y(y)), 1, 1);
        return;
      }
      pen.beginPath();
      pen.arc(X(x), Y(y), radius * s, 0, Math.PI * 2);
      pen.fill();
    }

    function spire(x, base, half, height, v) {
      poly([[x - half, base], [x + half, base], [x, base - height]], v, edge);
    }

    // Layers and moving things snap to whole pixels, so the pinned dither moves
    // exactly with them instead of re-rolling every antialiased edge.
    function snap(u) { return Math.round(u * s) / s; }

    function layer(depth, draw) {
      shift = Math.round(-ox * w * 0.08 * depth);
      pin.x = shift;
      draw();
      shift = 0;
      pin.x = 0;
    }

    // Boats and buoys sit below the waterline, so they carry their own reflection.
    // Anything afloat is an object of interest: Bayer, its pattern riding along
    // with it when `at` gives its position.
    function floating(depth, base, draw, at) {
      afloat.push(function () {
        layer(depth, function () {
          pin.hot = true;
          if (at) {
            pin.x = shift + at[0] * s;
            pin.y = at[1] * s;
          }
          pen.save();
          pen.translate(0, 2 * Y(base));
          pen.scale(1, -1);
          dim = 0.4;
          draw();
          dim = 1;
          pen.restore();
          draw();
          pin.hot = false;
          pin.y = 0;
        });
      });
    }

    function pointerU() {
      return react && local ? { x: (local.x - shift) / s, y: local.y / s } : null;
    }

    function blink(rate, seed) { return Math.sin(t * rate + seed) > 0; }

    // Arched (or square) window; at night the pointer switches lights on for a while.
    function windowAt(x, y, ww, wh, id, warm, square) {
      var p = night ? pointerU() : null;
      if (p && Math.abs(p.x - x - ww / 2) < 6 && Math.abs(p.y - y - wh / 2) < 5) litWindows[id] = now + 8000;
      var lit = (night && hash(id, 77) > (warm ? 0.3 : 0.8)) || litWindows[id] > now;
      var v = lit ? 0.92 : night ? 0.03 : light * 0.1;
      if (square) return rect(x, y, ww, wh, v);
      rect(x, y + ww / 2, ww, wh - ww / 2, v);
      dot(x + ww / 2, y + ww / 2, ww / 2, v);
    }

    // ---- pieces ----

    function warehouse(x, base, bw, bh, seed) {
      var top = base - bh, brick = light * 0.3;
      poly([[x - 1, top], [x + bw + 1, top], [x + bw - 5, top - 6], [x + 5, top - 6]], light * 0.5, edge);
      rect(x, top, bw, bh, brick, edge);
      var bays = Math.max(3, Math.round(bw / 7)), bay = bw / bays, mid = Math.floor(bays / 2);
      for (var cy = top + 6; cy < base - 2; cy += 5.5) line(x, cy, x + bw, cy, 0.25, light * 0.42);
      for (var b = 0; b < bays; b++) {
        var x0 = x + b * bay;
        if (b > 0) rect(x0 - 0.4, top, 0.8, bh, light * 0.42);
        for (var wy = top + 7.2, row = 0; wy < base - 4; wy += 5.5, row++) {
          if (b === mid) {
            rect(x0 + bay * 0.28, wy, bay * 0.44, 3.4, light * 0.14, edge * 0.8);
          } else {
            windowAt(x0 + bay * 0.2, wy, bay * 0.2, 3.2, seed * 997 + b * 31 + row * 2);
            windowAt(x0 + bay * 0.6, wy, bay * 0.2, 3.2, seed * 997 + b * 31 + row * 2 + 1);
          }
        }
      }
      // Stepped gable over the hoist bay, and a turret on each corner.
      var gx = x + mid * bay;
      rect(gx, top - 4, bay, 4, brick, edge);
      rect(gx + bay * 0.2, top - 8, bay * 0.6, 4, brick, edge);
      rect(gx + bay * 0.38, top - 10.5, bay * 0.24, 2.5, brick, edge);
      spire(x + 1.2, top, 1.8, 8, light * 0.5);
      spire(x + bw - 1.2, top, 1.8, 8, light * 0.5);
    }

    function wasserschloss(c) {
      var brick = light * 0.45, copper = light * 0.62;
      poly([[c - 15, WL - 24], [c + 15, WL - 24], [c, WL - 33]], copper, edge);
      rect(c - 15, WL - 24, 30, 24, brick, edge);
      rect(c - 4.5, WL - 42, 9, 18, brick, edge);
      spire(c, WL - 42, 5.5, 14, copper);
      rect(c - 16, WL - 30, 4, 6, brick, edge);
      spire(c - 14, WL - 30, 2.6, 7, copper);
      rect(c + 12, WL - 30, 4, 6, brick, edge);
      spire(c + 14, WL - 30, 2.6, 7, copper);
      for (var row = 0; row < 3; row++) {
        for (var col = 0; col < 6; col++) windowAt(c - 13 + col * 4.6, WL - 21 + row * 6.5, 1.8, 3.6, 50000 + row * 10 + col, true);
      }
      windowAt(c - 1, WL - 39, 2, 4, 50100, true);
    }

    function barkasse(x, base) {
      poly([[x, base - 3], [x + 24, base - 3], [x + 28, base - 4.5], [x + 26, base], [x + 2, base]], light * 0.18, edge);
      rect(x + 6, base - 7, 13, 4, light * 0.6, edge);
      for (var k = 0; k < 4; k++) rect(x + 7.5 + k * 3, base - 6.2, 1.6, 1.8, night ? 0.9 : light * 0.15);
      line(x + 3, base - 3, x + 3, base - 9, 0.25, light * 0.5);
    }

    function ship(x0, x1, base, seed) {
      poly([[x0, base - 9], [x1, base - 9], [x1 + 9, base - 11], [x1 + 4, base], [x0 + 2, base]], light * 0.2, edge);
      rect(x0 + 1, base - 3, x1 - x0, 0.9, light * 0.5);
      var cols = Math.floor((x1 - x0 - 26) / 6.4);
      for (var c = 0; c < cols; c++) {
        var n = 2 + Math.floor(hash(seed, c) * 4);
        for (var k = 0; k < n; k++) {
          rect(x0 + 20 + c * 6.4, base - 9 - (k + 1) * 2.8, 6.2, 2.8, light * (0.2 + 0.55 * hash(seed + c, k)), edge * 0.6);
        }
      }
      rect(x0 + 5, base - 31, 11, 22, light * 0.75, edge);
      for (var deck = 0; deck < 5; deck++) {
        rect(x0 + 6, base - 29 + deck * 4, 9, 1, night ? (hash(seed, deck) > 0.4 ? 0.9 : 0.05) : light * 0.2);
      }
      rect(x0 + 3, base - 32, 15, 1.2, light * 0.75, edge);
      rect(x0 + 9, base - 37, 4, 6, light * 0.3, edge);
    }

    function craneFrame(xc, base) {
      var v = light * 0.55;
      line(xc - 6, base, xc - 6, base - 34, 1.1, v);
      line(xc + 6, base, xc + 6, base - 34, 1.1, v);
      line(xc - 6, base - 20, xc + 6, base - 20, 0.6, v);
      line(xc - 6, base - 34, xc + 6, base - 34, 0.9, v);
      line(xc - 6, base - 20, xc + 6, base - 34, 0.4, v);
      line(xc - 6, base - 34, xc - 5, base - 41, 0.9, v);
      line(xc + 6, base - 34, xc + 5, base - 41, 0.9, v);
      rect(xc - 7, base - 46, 14, 5, light * 0.6, edge);
      line(xc - 34, base - 41, xc + 16, base - 41, 1, v);
      line(xc + 3, base - 60, xc - 4, base - 46, 0.6, v);
      line(xc + 3, base - 60, xc + 9, base - 46, 0.6, v);
      line(xc + 3, base - 60, xc - 34, base - 41, 0.3, v);
      line(xc + 3, base - 60, xc + 16, base - 41, 0.3, v);
      if (night && blink(2, xc)) dot(xc + 3, base - 61, 0.7, 1);
      if (night) for (var f = 0; f < 3; f++) dot(xc - 28 + f * 14, base - 40, 0.5, 0.95);
    }

    // Trolley and spreader. Runs a loading cycle, unless the pointer takes over.
    function craneLoad(xc, base, i) {
      var crane = cranes[i] || (cranes[i] = { p: 0.5, drop: 10 });
      var tp = 0.5 + 0.5 * Math.sin(t * 0.35 + i * 2.1);
      var td = 6 + 22 * Math.pow(Math.max(0, Math.sin(t * 0.7 + i * 1.3)), 2);
      var carry = Math.cos(t * 0.35 + i * 2.1) > 0, top = base - 41, p = pointerU();
      if (p && Math.abs(p.x - (xc - 9)) < 26 && p.y > top - 10) {
        tp = Math.max(0, Math.min(1, (p.x - (xc - 32)) / 44));
        td = Math.max(4, Math.min(34, p.y - top));
        carry = true;
      }
      crane.p += (tp - crane.p) * 0.12;
      crane.drop += (td - crane.drop) * 0.12;
      var tx = snap(xc - 32 + crane.p * 44);
      pin.hot = true;
      pin.x = shift + tx * s;
      pin.y = Math.round(crane.drop * s);
      rect(tx - 2, top - 1, 4, 2, light * 0.7, edge);
      var drop = snap(crane.drop);
      line(tx - 1, top + 1, tx - 1, top + drop, 0.15, light * 0.6);
      line(tx + 1, top + 1, tx + 1, top + drop, 0.15, light * 0.6);
      rect(tx - 3.5, top + drop, 7, 0.8, light * 0.6);
      if (carry) rect(tx - 3.1, top + snap(crane.drop) + 0.8, 6.2, 2.8, light * (0.3 + 0.4 * hash(i, 5)), edge);
      pin.hot = false;
      pin.x = shift;
      pin.y = 0;
    }

    function hall(c) {
      var brick = light * 0.32, glass = night ? 0.75 : light * 0.18;
      rect(c - 42, WL - 22, 84, 20, brick, edge);
      poly([[c - 43, WL - 22], [c + 43, WL - 22], [c + 40, WL - 25], [c - 40, WL - 25]], light * 0.45, edge);
      for (var k = 0; k < 6; k++) {
        windowAt(c - 39 + k * 4.2, WL - 17, 2, 7, 60000 + k);
        windowAt(c + 17 + k * 4.2, WL - 17, 2, 7, 60010 + k);
      }
      rect(c - 16, WL - 36, 32, 34, brick, edge);
      rect(c - 10, WL - 26, 20, 16, glass);
      pen.fillStyle = tone(glass);
      pen.beginPath();
      pen.arc(X(c), Y(WL - 26), 10 * s, Math.PI, 0);
      pen.fill();
      for (var m = -5; m <= 5; m += 5) line(c + m, WL - 26 - (m ? 8.6 : 10), c + m, WL - 10, 0.3, brick);
      line(c - 10, WL - 18, c + 10, WL - 18, 0.3, brick);
      pen.fillStyle = tone(light * 0.55);
      pen.strokeStyle = tone(edge);
      pen.lineWidth = 1;
      pen.beginPath();
      pen.ellipse(X(c), Y(WL - 36), 12 * s, 9 * s, 0, Math.PI, 0);
      pen.fill();
      pen.stroke();
      rect(c - 1.5, WL - 48, 3, 3, light * 0.6, edge);
      spire(c, WL - 48, 1.8, 4, light * 0.55);
      rect(c - 46, WL - 27, 6, 25, brick, edge);
      spire(c - 43, WL - 27, 3.4, 5, light * 0.5);
      rect(c + 40, WL - 27, 6, 25, brick, edge);
      spire(c + 43, WL - 27, 3.4, 5, light * 0.5);
    }

    function stall(x, base) {
      line(x, base, x, base - 11, 0.4, light * 0.5);
      line(x + 15, base, x + 15, base - 11, 0.4, light * 0.5);
      rect(x, base - 5, 15, 5, light * 0.35, edge * 0.8);
      for (var k = 0; k < 6; k++) {
        poly([[x - 1 + k * 2.83, base - 11], [x - 1 + (k + 1) * 2.83, base - 11], [x + (k + 1) * 2.5, base - 15], [x + k * 2.5, base - 15]],
          k % 2 ? light * 0.95 : light * 0.15);
      }
      if (night) for (var b = 0; b < 5; b++) dot(x + 1.5 + b * 3, base - 10.4, 0.45, 1);
    }

    function cutter(x, base) {
      poly([[x, base - 4], [x + 20, base - 4], [x + 23, base - 6], [x + 21, base], [x + 2, base]], light * 0.22, edge);
      rect(x + 13, base - 9, 6, 5, light * 0.65, edge);
      rect(x + 14, base - 8, 1.6, 1.6, night ? 0.9 : light * 0.15);
      rect(x + 16.5, base - 8, 1.6, 1.6, night ? 0.9 : light * 0.15);
      line(x + 7, base - 4, x + 7, base - 18, 0.35, light * 0.55);
      line(x + 7, base - 16, x - 4, base - 8, 0.2, light * 0.5);
      line(x + 7, base - 16, x + 18, base - 10, 0.2, light * 0.5);
      if (night) dot(x + 7, base - 18.5, 0.5, 1);
    }

    function houses(seedBase, top, bottom) {
      for (var hx = -30, i = 0; hx < W + 30; i++) {
        var hw = 8 + hash(seedBase + i, 4) * 9, hh = top + hash(seedBase + i, 6) * (bottom - top);
        rect(hx, WL - 3 - hh, hw, hh, light * 0.2, edge * 0.4);
        poly([[hx, WL - 3 - hh], [hx + hw, WL - 3 - hh], [hx + hw / 2, WL - 7 - hh]], light * 0.26, edge * 0.4);
        if (night && hash(seedBase + i, 8) > 0.5) dot(hx + hw / 2, WL - 3 - hh / 2, 0.45, 0.9);
        hx += hw + 1;
      }
    }

    // ---- the four views ----

    function speicherstadt() {
      layer(0.12, function () {
        rect(W * 0.2 - 3, WL - 30, 6, 24, light * 0.14, edge * 0.5);
        spire(W * 0.2, WL - 30, 3, 42, light * 0.16);
        rect(W * 0.76 - 2.6, WL - 26, 5.2, 20, light * 0.14, edge * 0.5);
        spire(W * 0.76, WL - 26, 2.6, 28, light * 0.16);
      });
      layer(0.45, function () {
        // The Wasserschloss stands where two canals fork, so the row parts behind it.
        var front = -ox * w * 0.08 * 0.7, gap = W * 0.5 + (front - shift) / s;
        pen.save();
        pen.beginPath();
        pen.rect(0, 0, X(gap - 20), h);
        pen.rect(X(gap + 20), 0, w, h);
        pen.clip();
        for (var x = -40, i = 0; x < W + 40; i++) {
          var bw = 42 + hash(i, 1) * 26;
          warehouse(x, WL - 3, bw, 34 + hash(i, 2) * 10, i + 1);
          x += bw + 5;
        }
        pen.restore();
        warehouse(gap - 16, WL - 3, 32, 22, 99);
        rect(-60, WL - 3, W + 120, 3, light * 0.16, edge);
      });
      layer(0.7, function () {
        wasserschloss(W * 0.5);
        for (var lx = 12; lx < W; lx += 30) {
          line(lx, WL - 3, lx, WL - 9, 0.35, light * 0.3);
          dot(lx, WL - 9.5, 0.8, night ? 1 : light * 0.6);
        }
      });
      var tour = snap(((t * 6) % (W + 80)) - 40);
      floating(0.8, WL + 7, function () { barkasse(tour, WL + 7); }, [tour, 0]);
    }

    function harbour() {
      layer(0.12, function () {
        rect(-60, WL - 4, W + 120, 4, light * 0.12, edge * 0.5);
        for (var fx = 10, i = 0; fx < W; i++) {
          var v = light * 0.18;
          line(fx, WL - 4, fx, WL - 18, 0.5, v);
          line(fx + 5, WL - 4, fx + 5, WL - 18, 0.5, v);
          line(fx - 10, WL - 20, fx + 9, WL - 20, 0.5, v);
          line(fx + 2, WL - 26, fx - 10, WL - 20, 0.25, v);
          fx += 38 + hash(i, 3) * 30;
        }
      });
      var count = Math.max(2, Math.round(W / 120)), x0 = W * 0.1, x1 = W * 0.86;
      function at(i) { return x0 + 10 + ((i + 0.5) * (x1 - x0)) / count; }
      layer(0.35, function () { for (var i = 0; i < count; i++) craneFrame(at(i), WL - 1); });
      layer(0.45, function () { ship(x0, x1, WL + 1, 7); });
      layer(0.35, function () { for (var i = 0; i < count; i++) craneLoad(at(i), WL - 1, i); });
    }

    function frontage(x, base, bw, bh, seed) {
      var top = base - bh;
      poly([[x, top], [x + bw, top], [x + bw - 2, top - 5], [x + 2, top - 5]], light * 0.4, edge);
      for (var dx = x + 3; dx < x + bw - 4; dx += 5) rect(dx, top - 3.6, 1.6, 2, light * 0.55);
      rect(x, top, bw, bh, light * 0.62, edge);
      line(x, top + 0.6, x + bw, top + 0.6, 0.5, light * 0.85);
      for (var wy = top + 3, row = 0; wy < base - 7; wy += 4, row++) {
        for (var wx = x + 1.6, col = 0; wx < x + bw - 2; wx += 3.2, col++) {
          windowAt(wx, wy, 1.3, 2.2, seed * 997 + row * 40 + col, false, true);
        }
      }
      rect(x, base - 5, bw, 5, light * 0.3);
      for (var sx = x + 1.5; sx < x + bw - 3; sx += 4.5) rect(sx, base - 4, 3, 3.2, night ? 0.85 : light * 0.12);
    }

    function dampfer(x, base) {
      poly([[x, base - 3], [x + 30, base - 3], [x + 33, base - 4], [x + 31, base], [x + 1, base]], light * 0.85, edge);
      rect(x + 1.5, base - 1.4, 29, 0.6, light * 0.25);
      rect(x + 4, base - 7, 23, 4, light * 0.9, edge);
      for (var k = 0; k < 7; k++) rect(x + 5 + k * 3.1, base - 6.3, 2, 2, night ? 0.9 : light * 0.2);
      rect(x + 3, base - 7.8, 25, 0.8, light * 0.4);
      line(x + 16, base - 7.8, x + 16, base - 12, 0.3, light * 0.5);
      rect(x + 16, base - 12, 2, 1.2, light * 0.7);
    }

    function sailboat(x, base) {
      line(x - 2.5, base, x + 2.5, base, 0.5, light * 0.5);
      poly([[x - 0.3, base - 0.5], [x - 0.3, base - 7], [x + 2.6, base - 0.8]], light * 0.95, edge * 0.6);
    }

    function swan(x, base, dir) {
      var v = night ? 0.8 : 0.97;
      pen.fillStyle = tone(v);
      pen.beginPath();
      pen.ellipse(X(x), Y(base - 1.1), 2.6 * s, 1.15 * s, 0, 0, Math.PI * 2);
      pen.fill();
      line(x + dir * 1.8, base - 1.6, x + dir * 2.1, base - 5, 0.4, v);
      dot(x + dir * 2.7, base - 5.1, 0.55, v);
    }

    // The fountain plays April to October; in Advent the Alstertanne floats there instead.
    function fountain(c, base) {
      rect(c - 0.8, base - 28, 1.6, 28, light * 0.85);
      for (var k = 0; k < 260; k++) {
        var ph = (t * 0.55 + hash(k, 2)) % 1, rise = 4 * ph * (1 - ph);
        dot(c + (hash(k, 3) - 0.5) * 12 * ph, base - 34 * rise * (0.7 + 0.3 * hash(k, 1)), 0.35, night ? 0.75 : 1);
      }
    }

    function alstertanne(c, base) {
      rect(c - 9, base - 2, 18, 2, light * 0.3, edge);
      rect(c - 1, base - 5, 2, 3, light * 0.1);
      for (var tier = 0; tier < 3; tier++) {
        var tb = base - 5 - tier * 10, half = 13 - tier * 3.5;
        poly([[c - half, tb], [c + half, tb], [c, tb - 16]], light * 0.1, edge);
      }
      for (var b = 0; b < 60; b++) {
        var by2 = hash(b, 1), bxf = (hash(b, 2) - 0.5) * (1 - by2) * 22;
        if (Math.sin(t * 2 + b) > -0.6) dot(c + bxf, base - 6 - by2 * 32, 0.9, 1);
      }
      dot(c, base - 41, 1.5, 1);
    }

    function alster() {
      layer(0.1, function () {
        rect(W * 0.15 - 2, WL - 40, 4, 18, light * 0.16, edge * 0.5);
        spire(W * 0.15, WL - 40, 2.2, 30, light * 0.18);
        rect(W * 0.33 - 2.5, WL - 42, 5, 20, light * 0.2, edge * 0.6);
        spire(W * 0.33, WL - 42, 2.8, 24, light * 0.3);
        rect(W * 0.72 - 2.2, WL - 38, 4.4, 16, light * 0.2, edge * 0.6);
        spire(W * 0.72, WL - 38, 2.5, 18, light * 0.3);
        var rh = W * 0.52;
        rect(rh - 22, WL - 32, 44, 10, light * 0.32, edge * 0.7);
        rect(rh - 3.5, WL - 50, 7, 28, light * 0.4, edge);
        rect(rh - 2.6, WL - 56, 5.2, 6, light * 0.5, edge);
        spire(rh, WL - 56, 3, 11, light * 0.5);
        windowAt(rh - 1, WL - 46, 2, 4, 70000, true);
      });
      layer(0.4, function () {
        for (var x = -30, i = 0; x < W + 30; i++) {
          var bw = 20 + hash(i, 11) * 12;
          frontage(x, WL - 2, bw, 20 + hash(i, 12) * 5, 400 + i);
          x += bw;
        }
        rect(-60, WL - 2, W + 120, 2, light * 0.18, edge);
      });
      layer(0.55, function () {
        var pv = W * 0.4;
        rect(pv - 15, WL - 8.5, 30, 1.2, light * 0.75, edge);
        rect(pv - 14, WL - 7.3, 28, 5.3, light * 0.55, edge);
        for (var k = 0; k < 9; k++) rect(pv - 13 + k * 3, WL - 6.6, 2.2, 3.6, night ? 0.9 : light * 0.2);
      });
      var sail1 = snap(((t * 1.5) % (W + 40)) - 20), sail2 = snap(W + 20 - ((t * 1.1 + W * 0.4) % (W + 40)));
      floating(0.3, WL + 3, function () { sailboat(sail1, WL + 3); }, [sail1, 0]);
      floating(0.3, WL + 4, function () { sailboat(sail2, WL + 4); }, [sail2, 0]);
      if (advent()) floating(0.6, WL + 9, function () { alstertanne(W * 0.64, WL + 9); });
      else if (fountainSeason()) floating(0.6, WL + 9, function () { fountain(W * 0.64, WL + 9); });
      var steamer = snap(((t * 4) % (W + 90)) - 45);
      floating(0.7, WL + 16, function () { dampfer(steamer, WL + 16); }, [steamer, 0]);

      // The swans come over when the pointer is on the water, as if being fed.
      while (swans.length < 5) swans.push({ x: W * (0.15 + Math.random() * 0.7), y: WL + 10 + Math.random() * 18, dir: 1 });
      var p = pointerU(), wet = p && p.y > WL + 4;
      swans.forEach(function (sw, i) {
        var tx = wet ? p.x + (i - 2) * 6 : sw.x + Math.sin(t * 0.2 + i * 2) * 3;
        var ty = wet ? Math.max(WL + 8, Math.min(WL + 30, p.y + (i % 2) * 3)) : sw.y;
        var dx = tx - sw.x, dy = ty - sw.y, dd = Math.hypot(dx, dy);
        if (dd > 1.5) {
          var speed = Math.min(wet ? 6 : 1.2, dd);
          sw.x += (dx / dd) * speed * dt;
          sw.y += (dy / dd) * speed * dt * 0.6;
          if (Math.abs(dx) > 0.5) sw.dir = dx > 0 ? 1 : -1;
        }
        var bob = Math.sin(t * 1.4 + i) * 0.2;
        var sx = snap(sw.x), sy = snap(sw.y + bob);
        floating(0.8, sy, function () { swan(sx, sy, sw.dir); }, [sx, sy]);
      });
    }

    function fischmarkt() {
      layer(0.15, function () { houses(100, 10, 22); });
      layer(0.45, function () { hall(W * 0.5); });
      layer(0.65, function () {
        rect(-60, WL - 2, W + 120, 2, light * 0.16, edge);
        for (var sx = W * 0.5 - 95; sx < W * 0.5 + 95; sx += 19) stall(sx, WL - 2);
      });
      floating(0.8, WL + 7, function () { cutter(W * 0.18, WL + 7 + Math.sin(t * 1.2) * 0.4); });
    }

    function mandel() {
      if (!almond || almond.W !== Math.round(W)) almond = growAlmond(Math.round(W));
      if (!almondSky || almondSky.width !== w || almondSky.height !== h) almondSky = paintAlmondSky(w, h, s);
      ctx.drawImage(almondSky, 0, 0);

      // The pointer is the wind: moving over the banner gusts, stillness calms.
      if (react && local) {
        if (lastWind) wind = Math.min(3, wind + Math.hypot(local.x - lastWind.x, local.y - lastWind.y) * 0.01);
        lastWind = { x: local.x, y: local.y };
      } else {
        lastWind = null;
      }
      wind *= Math.pow(0.4, dt);

      var SKY = 0.62, F = 220, CX = W / 2, CY = 50, CZ = 20;
      var LIGHT = vnorm([-0.5, -0.7, -0.5]);
      var yawMax = 0.5 * Math.min(1, 320 / W);
      var yaw = (react ? ox * yawMax * 2 : 0) + Math.sin(t * 0.07) * 0.04, pitch = react ? oy * 0.3 : 0;
      var cyw = Math.cos(yaw), syw = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);

      function project(p) {
        var x = p[0] - CX, y = p[1] - CY, z = p[2] - CZ;
        var x1 = x * cyw + z * syw, z1 = -x * syw + z * cyw;
        var y1 = y * cp - z1 * sp, z2 = y * sp + z1 * cp + CZ, k = F / (F + z2);
        return [CX + x1 * k, CY + y1 * k, z2, k];
      }
      function rest(p) {
        var k = F / (F + p[2]);
        return [CX + (p[0] - CX) * k, CY + (p[1] - CY) * k];
      }
      function fog(z) { return Math.max(0, Math.min(0.55, (z - 10) / 160)); }
      function mix(v, f) { return v + (SKY - v) * f; }
      function pinTo(screen, home, hot) {
        pin.hot = hot;
        pin.x = Math.round((screen[0] - home[0]) * s);
        pin.y = Math.round((screen[1] - home[1]) * s);
      }

      var gust = 1 + wind * 1.5;
      function sway(reach, trunk) {
        var amp = Math.pow(reach / 100, 1.5) * 1.2 * gust, ph = trunk * 1.7;
        return [Math.sin(t * 0.9 + ph + reach * 0.04) * amp, Math.cos(t * 0.7 + ph + reach * 0.03) * amp * 0.4, 0];
      }

      // Petals shaken loose: more in a gust. They tumble down in depth.
      if (petals.length < 40 && Math.random() < dt * (0.4 + wind * 5)) {
        var src = almond.blooms[Math.floor(Math.random() * almond.blooms.length)];
        if (!src.bud) {
          petals.push({
            p: vadd(src.c, sway(src.reach, src.trunk)),
            v: [1 + wind * 6, 4 + Math.random() * 3, (Math.random() - 0.5) * 4],
            spin: Math.random() * 6.28, spinV: 2 + Math.random() * 3, r: src.r * 0.5
          });
        }
      }
      petals = petals.filter(function (pt) {
        pt.v[0] += (wind * 4 - pt.v[0] * 0.3) * dt;
        pt.p = vadd(pt.p, vmul([pt.v[0] + Math.sin(t * 2 + pt.spin) * 2, pt.v[1], pt.v[2]], dt));
        pt.spin += pt.spinV * dt;
        return pt.p[1] < 112;
      });

      var items = [];
      almond.segs.forEach(function (sg) {
        var a = project(vadd(sg.a, sway(sg.reach, sg.trunk))), b = project(vadd(sg.b, sway(sg.reach2, sg.trunk)));
        items.push({ z: (a[2] + b[2]) / 2, seg: sg, a: a, b: b });
      });
      almond.blooms.forEach(function (bl) {
        var c = vadd(bl.c, sway(bl.reach, bl.trunk));
        items.push({ z: project(c)[2], bloom: bl, c: c });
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
          pinTo(mid, rest(vmul(vadd(sg.a, sg.b), 0.5)), false);
          line(a[0], a[1], b[0], b[1], (sg.w + 1.2) * k, mix(0.02, f));
          line(a[0], a[1], b[0], b[1], sg.w * k, mix(0.16, f));
          line(a[0] - 0.4 * k, a[1] - 0.4 * k, b[0] - 0.4 * k, b[1] - 0.4 * k, sg.w * 0.3 * k, mix(0.34, f));
        } else if (it.bloom) {
          var bl = it.bloom, pc = project(it.c);
          pinTo(pc, rest(bl.c), true);
          if (bl.bud) {
            dot(pc[0], pc[1], bl.r * 0.5 * pc[3] + 0.4, mix(0.12, f));
            dot(pc[0], pc[1], bl.r * 0.42 * pc[3], mix(0.95, f));
            dot(pc[0], pc[1] + bl.r * 0.3 * pc[3], bl.r * 0.2 * pc[3], mix(0.2, f));
          } else {
            for (var k2 = 0; k2 < 5; k2++) petal(it.c, bl.n, bl.spin + (k2 * Math.PI * 2) / 5, bl.r, f);
            dot(pc[0], pc[1], bl.r * 0.22 * pc[3], mix(0.15, f));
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
    }

    ({ speicherstadt: speicherstadt, harbour: harbour, alster: alster, fischmarkt: fischmarkt, mandel: mandel })[view]();

    // ---- water: the scene above, mirrored and wobbling; the pointer drops rings ----

    if (react && local && local.y > wl && now - lastRipple > 150 &&
        (!lastLocal || Math.hypot(local.x - lastLocal.x, local.y - lastLocal.y) > 2)) {
      lastRipple = now;
      lastLocal = { x: local.x, y: local.y };
      ripples.push({ x: local.x, y: local.y, t0: now });
    }
    ripples = ripples.filter(function (q) { return now - q.t0 < 3000; }).slice(-6);

    var frame = ctx.getImageData(0, 0, w, h), fd = frame.data;
    for (var wy = wl; wy < h; wy++) {
      var dy = wy - wl, depth = dy / Math.max(1, h - wl);
      for (var wx = 0; wx < w; wx++) {
        var off = Math.sin(dy * 0.8 + t * 2 + wx * 0.015) * (0.5 + depth * 3);
        for (var q = 0; q < ripples.length; q++) {
          var rp = ripples[q], age = (now - rp.t0) / 1000, dd = Math.hypot(wx - rp.x, (wy - rp.y) * 3);
          off += Math.sin(dd * 0.35 - age * 7) * Math.exp(-age * 1.2 - dd * 0.025) * 6;
        }
        var sy = Math.max(0, wl - 1 - dy), sx = Math.max(0, Math.min(w - 1, Math.round(wx + off)));
        var wv = (fd[(sy * w + sx) * 4] / 255) * (0.38 - 0.18 * depth) * (0.85 + 0.15 * Math.sin(dy * 1.3 + t * 3)) + 0.02;
        var spread = w * 0.015 + depth * w * 0.05, glint = Math.exp(-Math.pow((wx - bx) / spread, 2));
        if (glint > 0.05 && hash(wx + Math.floor(t * 5), wy) > 0.75) wv += glint * (cel.sun ? 0.7 : 0.5) * (1 - depth * 0.6);
        var wi = (wy * w + wx) * 4, wc = Math.round(Math.min(1, wv) * 255);
        fd[wi] = fd[wi + 1] = fd[wi + 2] = wc;
      }
    }
    ctx.putImageData(frame, 0, 0);
    mctx.fillStyle = 'rgb(8,8,8)';
    mctx.fillRect(0, wl, w, h - wl);
    afloat.forEach(function (draw) { draw(); });

    // ---- gulls (they scatter from the pointer) and winter snow ----

    var flockSize = view === 'fischmarkt' ? 12 : view === 'mandel' ? 0 : 4;
    while (gulls.length < flockSize) gulls.push({ x: Math.random() * W, y: 8 + Math.random() * 30, a: Math.random() * 6.28, sp: 10 + Math.random() * 6 });
    gulls.length = flockSize;
    var p = react && local ? { x: local.x / s, y: local.y / s } : null;
    gulls.forEach(function (g, i) {
      g.a += (hash(i, Math.floor(t * 2)) - 0.5) * 2 * dt;
      var vx = Math.cos(g.a) * g.sp, vy = Math.sin(g.a) * g.sp * 0.4;
      if (p) {
        var gx = g.x - p.x, gy = g.y - p.y, gd = Math.hypot(gx, gy);
        if (gd < 30 && gd > 0.01) {
          g.a = Math.atan2(gy, gx);
          vx += (gx / gd) * 70 * (1 - gd / 30);
          vy += (gy / gd) * 70 * (1 - gd / 30);
        }
      }
      if (g.y < 6) vy += 15;
      if (g.y > WL - 14) vy -= 15;
      g.x += vx * dt;
      g.y += vy * dt;
      if (g.x < -10) g.x = W + 10;
      if (g.x > W + 10) g.x = -10;
      var f = Math.sin(t * 9 + i * 1.7), gv = night ? 0.6 : 1;
      var gx = snap(g.x), gy = snap(g.y);
      pin.hot = true;
      pin.x = gx * s;
      pin.y = gy * s;
      line(gx - 3, gy - 1.2 * f, gx, gy, 0.35, gv);
      line(gx, gy, gx + 3, gy - 1.2 * f, 0.35, gv);
    });
    pin.hot = false;
    pin.x = pin.y = 0;

    // Weather by season: snow, blossom, nothing, falling leaves.
    var weather = { winter: [70, 8, 2, 1, 1], spring: [22, 3, 4, 1, 0.9], autumn: [28, 5, 6, 2, light * 0.7 + 0.1] }[season()];
    if (weather && view !== 'mandel') {
      flakes.length = Math.min(flakes.length, weather[0]);
      while (flakes.length < weather[0]) flakes.push({ x: Math.random() * W, y: Math.random() * 100 });
      pen.fillStyle = rgb(weather[4]);
      flakes.forEach(function (fl, i) {
        fl.y += weather[1] * dt;
        fl.x += Math.sin(t + i) * weather[2] * dt;
        if (fl.y > 100) {
          fl.y = 0;
          fl.x = Math.random() * W;
        }
        pen.fillRect(Math.round(X(fl.x) - ox * w * 0.1), Math.round(Y(fl.y)), weather[3], 1);
      });
    }

    // Read back; fade the bottom into the page colour so the banner has no edge.
    pin.hot = false;
    pin.x = pin.y = 0;
    sceneMask = { data: mctx.getImageData(0, 0, w, h).data, pins: pins };
    var data = ctx.getImageData(0, 0, w, h).data, lum = new Float32Array(w * h);
    var page = root.classList.contains('light') ? 1 : 0;
    for (var li = 0; li < lum.length; li++) {
      var fade = smooth(0.85, 1, Math.floor(li / w) / h), val = data[li * 4] / 255;
      lum[li] = val + (page - val) * fade;
    }
    return lum;
  }

  var banner = null, clock = 0, lastBanner = 0;

  function drawBanner() {
    if (!state.sky) {
      if (banner) banner.remove();
      banner = null;
      return;
    }
    if (!banner) {
      banner = document.createElement('canvas');
      banner.id = 'lab-sky';
      banner.setAttribute('aria-hidden', 'true');
      if (document.querySelector('.name')) banner.classList.add('home');
      document.body.insertBefore(banner, document.body.firstChild);
    }
    var view = hamburgView(), picture = VIEWS.indexOf(view) >= 0;
    banner.classList.toggle('picture', picture);
    var w = Math.ceil(banner.clientWidth / state.px);
    var h = Math.ceil(banner.clientHeight / state.px);
    var react = state.parallax && !still;
    var ox = react ? pointer.x - 0.5 : 0, oy = react ? pointer.y - 0.5 : 0;
    var lum = picture ? hamburgScene(view, w, h, clock, ox, oy)
      : state.scene === 'pond' ? pondScene(w, h)
      : state.scene === 'globe' ? globe(w, h, clock, ox, oy)
      : sky(w, h, clock / 40, ox, oy);
    var c = colours();
    // Hamburg views are pictures: bright stays light in both themes.
    if (picture) paint(banner, dither(lum, w, h, sceneMask), w, h, c.light, c.dark);
    else paint(banner, dither(lum, w, h), w, h, c.ink, c.bg);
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
    var busy = state.sky && !still && (timed || (state.parallax && settling));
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
    ['hamburg', 'Hamburg (by section)'],
    ['speicherstadt', 'Speicherstadt'],
    ['harbour', 'Harbour'],
    ['alster', 'Alster'],
    ['fischmarkt', 'Fischmarkt'],
    ['mandel', 'Almond Blossom (Van Gogh)'],
    ['sky', 'Sea and sky'],
    ['pond', 'Pond'],
    ['globe', 'Globe']
  ];
  var SEASON_OPTIONS = [
    ['auto', 'Today'],
    ['spring', 'Spring'],
    ['summer', 'Summer'],
    ['autumn', 'Autumn'],
    ['winter', 'Winter']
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
      select('season', 'Season', SEASON_OPTIONS),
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
