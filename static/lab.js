// Dither lab: experimental, branch-only. Every effect is a toggle in the
// panel at the bottom left, persisted in localStorage under "lab".
(function () {
  var root = document.documentElement;
  var defaults = {
    scene: 'sky',
    time: 'auto',
    season: 'auto',
    algo: 'bayer8',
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
  var KERNELS = {
    atkinson: [[1, 0, 1 / 8], [2, 0, 1 / 8], [-1, 1, 1 / 8], [0, 1, 1 / 8], [1, 1, 1 / 8], [0, 2, 1 / 8]],
    floyd: [[1, 0, 7 / 16], [-1, 1, 3 / 16], [0, 1, 5 / 16], [1, 1, 1 / 16]]
  };

  function dither(lum, w, h) {
    var out = new Uint8Array(w * h), x, y, i;
    var algo = state.algo;
    if (algo === 'bayer4' || algo === 'bayer8') {
      var n = algo === 'bayer4' ? 4 : 8, m = MATRIX[n];
      for (y = 0; y < h; y++) {
        for (x = 0; x < w; x++) {
          i = y * w + x;
          out[i] = lum[i] > m[(y % n) * n + (x % n)] ? 1 : 0;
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

  // Feldstraßenbunker (Flakturm IV), Heiligengeistfeld: a 75 m concrete block
  // with round corner turrets, since 2024 crowned by five stepped, planted
  // storeys. Drawn in greys with canvas paths, read back, dithered like the rest.
  // Units below are metres; s converts them to banner pixels.

  var FOLIAGE = { spring: 0.65, summer: 1, autumn: 0.55, winter: 0 };
  // [startMonth, day, endMonth, day], months 0-based. Approximate Dom dates.
  var DOM = [[2, 21, 3, 20], [6, 25, 7, 24], [10, 7, 11, 7]];

  function season() {
    if (state.season !== 'auto') return state.season;
    var m = new Date().getMonth();
    return m < 2 || m === 11 ? 'winter' : m < 5 ? 'spring' : m < 8 ? 'summer' : 'autumn';
  }

  function domOn() {
    var now = new Date(), v = now.getMonth() * 100 + now.getDate();
    return DOM.some(function (d) { return v >= d[0] * 100 + d[1] && v <= d[2] * 100 + d[3]; });
  }

  // Ivy, as paths in face coordinates: [along the face, height].
  var VINES = (function () {
    var list = [];
    for (var i = 0; i < 14; i++) {
      var front = i < 9;
      var u = front ? 4 + i * 8.4 + hash(i, 1) * 3 : 6 + (i - 9) * 14 + hash(i, 2) * 4;
      var pts = [], y = 0, top = 16 + hash(i, 3) * 22;
      while (y < top) {
        pts.push([u, y]);
        y += 0.9;
        u += (hash(i, Math.round(y * 10)) - 0.5) * 1.4;
      }
      list.push({ front: front, pts: pts });
    }
    return list;
  })();

  var growth = loadGrowth();
  var stage = null, particles = [], lastGrow = 0, lastSave = 0, local = null;

  function loadGrowth() {
    try {
      var saved = JSON.parse(localStorage.getItem('lab-growth'));
      if (saved && typeof saved.g === 'number' && Array.isArray(saved.vines)) return saved;
    } catch (e) {}
    return { g: 0, vines: [] };
  }

  function saveGrowth() {
    try { localStorage.setItem('lab-growth', JSON.stringify(growth)); } catch (e) {}
  }

  function rgb(v) {
    var c = Math.round(Math.max(0, Math.min(1, v)) * 255);
    return 'rgb(' + c + ',' + c + ',' + c + ')';
  }

  function bunkerScene(w, h, t, ox, oy) {
    if (!stage) stage = document.createElement('canvas');
    if (stage.width !== w || stage.height !== h) {
      stage.width = w;
      stage.height = h;
    }
    var ctx = stage.getContext('2d', { willReadFrequently: true });
    var cel = celestial(hour()), when = season(), leaf = FOLIAGE[when];
    var light = 0.25 + 0.75 * cel.day, night = cel.day < 0.5;
    // Obra Dinn's trick: dark fields, bright edges. Every face gets a rim.
    var edge = night ? 0.6 : 0.95;
    var sunSide = Math.max(-1, Math.min(1, (cel.x - 0.5) * 2));
    var G = Math.round(h * 0.9);
    var now = performance.now(), dt = lastGrow ? Math.min(0.1, (now - lastGrow) / 1000) : 0;
    lastGrow = now;

    // Sky, per pixel.
    var img = ctx.createImageData(w, h), px = img.data;
    var r = h * 0.07, bx = w * cel.x - ox * w * 0.02, by = G - r - cel.elev * (G - r * 2.5);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var k = y / G, v = 0;
        if (y < G) {
          v = 0.01 + 0.04 * cel.day + 0.07 * k * k * k;
          v += (0.1 + 0.35 * cel.twilight) * Math.exp(-(G - y) / (h * 0.04));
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
    ctx.putImageData(img, 0, 0);

    function fill(v) { ctx.fillStyle = ctx.strokeStyle = rgb(v); }

    function poly(pts, v, rim) {
      fill(v);
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.closePath();
      ctx.fill();
      if (rim) {
        ctx.strokeStyle = rgb(rim);
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    function line(a, b, width, v) {
      fill(v);
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    }

    function dot(x, y, radius, v) {
      fill(v);
      ctx.beginPath();
      ctx.arc(x, y, Math.max(0.5, radius), 0, Math.PI * 2);
      ctx.fill();
    }

    // City silhouette, far back.
    var cityV = 0.05 + 0.1 * cel.day, shift = -ox * w * 0.03;
    for (var b = 0, bxp = -30; bxp < w + 30; b++) {
      var bw = h * (0.06 + 0.08 * hash(b, 3)), bh = h * (0.04 + 0.1 * hash(b, 5)), X = bxp + shift;
      fill(cityV);
      ctx.fillRect(X, G - bh, bw + 1, bh);
      if (hash(b, 7) > 0.6) poly([[X, G - bh], [X + bw / 2, G - bh - h * 0.04], [X + bw, G - bh]], cityV);
      if (night) {
        for (var wi = 0; wi < 4; wi++) {
          if (hash(b, 20 + wi) > 0.55) dot(X + bw * (0.2 + 0.2 * wi), G - bh * (0.3 + 0.4 * hash(b, 30 + wi)), 0.6, 0.9);
        }
      }
      bxp += bw;
    }

    var s = h * 0.0105;
    var zx = 0.15 + ox * 0.8, zy = 0.2 - oy * 0.3;
    var cx = w * 0.53 - ox * w * 0.04;

    function P(x, y, z) {
      return [cx + (x - 37.5) * s + (z - 37.5) * s * zx, G - y * s - z * s * zy];
    }

    // Heinrich-Hertz-Turm, right and behind; runs out of the top of the frame.
    var tx = cx + h * 0.9 - ox * w * 0.03, tw = h * 0.026, tv = 0.1 + 0.35 * cel.day;
    var ty = G - h * 0.6;
    poly([[tx - tw * 0.8, G], [tx + tw * 0.8, G], [tx + tw * 0.5, ty], [tx - tw * 0.5, ty]], tv);
    fill(tv);
    ctx.fillRect(tx - h * 0.07, ty - h * 0.05, h * 0.14, h * 0.05);
    ctx.fillRect(tx - h * 0.05, ty - h * 0.1, h * 0.1, h * 0.03);
    ctx.fillRect(tx - tw * 0.3, 0, tw * 0.6, ty - h * 0.1);
    fill(night ? 0.6 : tv * 0.5);
    ctx.fillRect(tx - h * 0.07, ty - h * 0.035, h * 0.14, h * 0.012);
    if (night && Math.sin(t * 3) > 0) {
      dot(tx - h * 0.07, ty - h * 0.05, 0.8, 1);
      dot(tx + h * 0.07, ty - h * 0.05, 0.8, 1);
      dot(tx, h * 0.04, 0.8, 1);
    }

    // Riesenrad on Heiligengeistfeld while the Dom is on.
    if (domOn()) {
      var wx = cx - h * 0.95 - ox * w * 0.05, wy = G - h * 0.42, R = h * 0.34;
      var wv = 0.15 + 0.4 * cel.day, lw = Math.max(1, h * 0.008);
      line([wx, wy], [wx - R * 0.55, G], lw * 1.5, wv);
      line([wx, wy], [wx + R * 0.55, G], lw * 1.5, wv);
      fill(wv);
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.arc(wx, wy, R, 0, Math.PI * 2);
      ctx.stroke();
      for (var sp = 0; sp < 16; sp++) {
        var ang = t * 0.15 + (sp * Math.PI) / 8, rx = wx + Math.cos(ang) * R, ry = wy + Math.sin(ang) * R;
        line([wx, wy], [rx, ry], Math.max(0.6, lw * 0.6), wv * 0.8);
        fill(wv + 0.15);
        ctx.fillRect(rx - h * 0.014, ry, h * 0.028, h * 0.03);
        if (night && (sp + Math.floor(t * 2)) % 2) dot(rx, ry, 0.8, 1);
      }
    }

    // Ground.
    fill(0.03 + 0.04 * cel.day);
    ctx.fillRect(0, G, w, h - G);

    var sideRight = zx > 0, facing = sideRight ? 1 : -1;
    var frontV = light * 0.5, sideV = light * Math.max(0.1, 0.3 + 0.4 * sunSide * facing);
    var topV = when === 'winter' ? 0.1 + 0.85 * light : light * 0.85;

    function box(x0, x1, y0, y1, z0, z1, fv, sv, tv2) {
      var sx = sideRight ? x1 : x0;
      poly([P(sx, y0, z0), P(sx, y0, z1), P(sx, y1, z1), P(sx, y1, z0)], sv, edge);
      poly([P(x0, y0, z0), P(x1, y0, z0), P(x1, y1, z0), P(x0, y1, z0)], fv, edge);
      poly([P(x0, y1, z0), P(x1, y1, z0), P(x1, y1, z1), P(x0, y1, z1)], tv2, edge);
    }

    function turret(xc, zc) {
      var a = P(xc, 30, zc), top = P(xc, 45, zc), rx = 5.5 * s, ry = Math.max(0.5, 5.5 * s * zy);
      var grad = ctx.createLinearGradient(a[0] - rx, 0, a[0] + rx, 0);
      grad.addColorStop(0, rgb(light * (0.45 - 0.25 * sunSide)));
      grad.addColorStop(1, rgb(light * (0.45 + 0.25 * sunSide)));
      ctx.fillStyle = grad;
      ctx.fillRect(a[0] - rx, top[1], rx * 2, a[1] - top[1]);
      ctx.beginPath();
      ctx.ellipse(a[0], a[1], rx, ry, 0, 0, Math.PI);
      ctx.fill();
      fill(topV);
      ctx.beginPath();
      ctx.ellipse(top[0], top[1], rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = rgb(edge);
      ctx.lineWidth = 1;
      ctx.stroke();
      line([a[0] - rx, a[1]], [top[0] - rx, top[1]], 1, edge);
      line([a[0] + rx, a[1]], [top[0] + rx, top[1]], 1, edge);
    }

    function tree(x, y, z, size, seed) {
      var base = P(x, y, z), tall = size * (0.4 + 0.6 * growth.g) * s, top = [base[0], base[1] - tall];
      line(base, top, Math.max(0.7, s * 0.35), 0.06 + 0.1 * light);
      if (leaf === 0) {
        line(top, [top[0] - tall * 0.3, top[1] - tall * 0.3], 0.6, 0.08 + 0.1 * light);
        line(top, [top[0] + tall * 0.25, top[1] - tall * 0.35], 0.6, 0.08 + 0.1 * light);
        return;
      }
      var crown = size * 0.42 * s * (0.6 + 0.4 * leaf) * (0.3 + 0.7 * growth.g);
      dot(top[0], top[1], crown, light * 0.4);
      dot(top[0] + crown * 0.35 * sunSide, top[1] - crown * 0.3, crown * 0.6, light * (0.7 + 0.2 * hash(seed, 9)));
      if (when === 'spring' && hash(seed, 11) > 0.5) dot(top[0] - crown * 0.3, top[1], 0.5, 1);
    }

    var TIERS = [];
    for (var k = 0; k < 5; k++) TIERS.push({ a: 9 + 4.5 * k, y0: 39 + 4.2 * k, y1: 43.2 + 4.2 * k });

    function terraceTrees(k) {
      var a = k < 0 ? 0 : TIERS[k].a, y = k < 0 ? 39 : TIERS[k].y1, next = k + 1 < 5 ? TIERS[k + 1].a : 37.5;
      var z = (a + next) / 2;
      for (var x = a + 3; x < 75 - a - 3; x += 6) {
        var seed = k * 100 + x;
        tree(x + hash(seed, 1) * 2, y, z + hash(seed, 2), 4 + hash(seed, 3) * 4, seed);
      }
      var sx = sideRight ? 75 - z : z;
      for (var zz = next + 2; zz < 75 - a - 2; zz += 7) tree(sx, y, zz, 3.5 + hash(k, zz) * 3, k * 50 + zz);
    }

    turret(76, 76);
    turret(-1, 76);
    box(0, 75, 0, 39, 0, 75, frontV, sideV, topV);

    // Small windows punched into the concrete.
    for (var row = 6; row < 36; row += 6) {
      for (var col = 5; col < 72; col += 6) {
        var lit = night && hash(row, col) > 0.85, p = P(col, row + 1.6, 0);
        fill(lit ? 0.9 : light * 0.12);
        ctx.fillRect(p[0], p[1], Math.max(1, 1.2 * s), Math.max(1, 1.6 * s));
      }
    }

    // Ivy on the front and the visible side.
    VINES.forEach(function (vine, i) {
      var progress = growth.vines[i] || 0, n = Math.floor(progress * vine.pts.length);
      if (n < 2) return;
      var pts = vine.pts.slice(0, n).map(function (q) {
        return vine.front ? P(q[0], q[1], 0) : P(sideRight ? 75 : 0, q[1], q[0]);
      });
      fill(0.05 + 0.06 * light);
      ctx.lineWidth = Math.max(0.7, 0.35 * s);
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (var j = 1; j < pts.length; j++) ctx.lineTo(pts[j][0], pts[j][1]);
      ctx.stroke();
      for (var j2 = 1; j2 < pts.length; j2++) {
        var side = j2 % 2 ? 1 : -1;
        dot(pts[j2][0] + side * 0.7 * s, pts[j2][1], 0.75 * s, light * (0.62 + 0.3 * hash(i, j2)));
      }
      vine.tip = pts[pts.length - 1];
    });

    terraceTrees(-1);
    TIERS.forEach(function (tier, k) {
      box(tier.a, 75 - tier.a, tier.y0, tier.y1, tier.a, 75 - tier.a, frontV * 0.95, sideV * 0.95, topV);
      for (var x = tier.a + 1.5; x < 75 - tier.a - 2; x += 3) {
        var p = P(x, tier.y0 + 3.2, tier.a), on = night && hash(k, x) > 0.4;
        fill(on ? 0.95 : light * 0.25);
        ctx.fillRect(p[0], p[1], Math.max(1, 1.8 * s), Math.max(1, 1.9 * s));
      }
      // The Bergpfad: a ramp zig-zagging up the outside, railing bright.
      var lo = k % 2 ? 75 - tier.a - 2 : tier.a + 2, hi = k % 2 ? tier.a + 2 : 75 - tier.a - 2;
      line(P(lo, tier.y0, tier.a - 0.1), P(hi, tier.y1, tier.a - 0.1), Math.max(0.7, 0.5 * s), 0.15 + 0.7 * light);
      if (k > 0) terraceTrees(k - 1);
    });
    for (var rz = 75 - TIERS[4].a - 3; rz > TIERS[4].a; rz -= 7) {
      for (var rx2 = TIERS[4].a + 3; rx2 < 75 - TIERS[4].a; rx2 += 6) {
        tree(rx2 + hash(rz, rx2) * 2, TIERS[4].y1, rz, 5 + hash(rx2, rz) * 4, rz * 7 + rx2);
      }
    }
    turret(-1, -1);
    turret(76, -1);

    // Growth: slow by itself, fast where the pointer hovers ("watering").
    var near = local && local.x > cx - h * 0.6 && local.x < cx + h * 0.6 && local.y < G;
    growth.g = Math.min(1, growth.g + dt * (0.002 + (near ? 0.03 : 0)));
    VINES.forEach(function (vine, i) {
      var tip = vine.tip || (vine.front ? P(vine.pts[0][0], 0, 0) : P(sideRight ? 75 : 0, 0, vine.pts[0][0]));
      var close = local && Math.hypot(local.x - tip[0], local.y - tip[1]) < h * 0.18;
      growth.vines[i] = Math.min(1, (growth.vines[i] || 0) + dt * (close ? 0.12 : 0.0015));
    });
    if (now - lastSave > 2000) {
      lastSave = now;
      saveGrowth();
    }

    // Weather and water: snow, falling leaves, blossom, drops from the "can".
    var kind = { winter: 'snow', autumn: 'leaf', spring: 'petal' }[when];
    var want = kind === 'snow' ? 90 : kind ? 25 : 0;
    while (particles.filter(function (q) { return q.kind !== 'drop'; }).length < want) {
      particles.push({ kind: kind, x: Math.random() * w, y: Math.random() * h - h, vx: 0, vy: 0 });
    }
    if (near && Math.random() < 0.5) particles.push({ kind: 'drop', x: local.x, y: local.y, vx: 0, vy: h * 0.4 });
    particles = particles.filter(function (q) {
      if (q.kind !== 'drop' && q.kind !== kind) return false;
      var fall = q.kind === 'snow' ? h * 0.12 : q.kind === 'drop' ? q.vy : h * 0.08;
      q.y += fall * dt;
      q.x += (q.kind === 'drop' ? 0 : Math.sin(t * 1.3 + q.y * 0.05) * h * 0.04) * dt;
      if (q.kind === 'drop') q.vy += h * 2 * dt;
      fill(q.kind === 'leaf' ? light * 0.7 : 1);
      ctx.fillRect(Math.round(q.x - ox * w * 0.06), Math.round(q.y), q.kind === 'leaf' ? 2 : 1, 1);
      if (q.y > G + 2) {
        if (q.kind === 'drop') return false;
        q.y = -2;
        q.x = Math.random() * w;
      }
      return true;
    });

    // Read back; fade the bottom into the page colour so the banner has no edge.
    var data = ctx.getImageData(0, 0, w, h).data, lum = new Float32Array(w * h);
    var page = root.classList.contains('light') ? 1 : 0;
    for (var q = 0; q < lum.length; q++) {
      var f = smooth(0.82, 1, Math.floor(q / w) / h), val = data[q * 4] / 255;
      lum[q] = val + (page - val) * f;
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
    var w = Math.ceil(banner.clientWidth / state.px);
    var h = Math.ceil(banner.clientHeight / state.px);
    var react = state.parallax && !still;
    var ox = react ? pointer.x - 0.5 : 0, oy = react ? pointer.y - 0.5 : 0;
    var lum = state.scene === 'pond' ? pondScene(w, h)
      : state.scene === 'globe' ? globe(w, h, clock, ox, oy)
      : state.scene === 'bunker' ? bunkerScene(w, h, clock, ox, oy)
      : sky(w, h, clock / 40, ox, oy);
    var c = colours();
    // The bunker is a picture: bright stays light in both themes.
    if (state.scene === 'bunker') paint(banner, dither(lum, w, h), w, h, c.light, c.dark);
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
    ['sky', 'Sky (time of day)'],
    ['pond', 'Pond'],
    ['globe', 'Globe'],
    ['bunker', 'Feldstraßenbunker']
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
    var replant = document.createElement('button');
    replant.type = 'button';
    replant.textContent = 'Replant bunker';
    replant.addEventListener('click', function () {
      growth = { g: 0, vines: [] };
      saveGrowth();
      redraw();
    });
    form.append(replant, reset);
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
