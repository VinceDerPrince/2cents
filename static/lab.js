// Dither lab: experimental, branch-only. Every effect is a toggle in the
// panel at the bottom left, persisted in localStorage under "lab".
(function () {
  var root = document.documentElement;
  var defaults = {
    scene: 'sky',
    time: 'auto',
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
      : sky(w, h, clock / 40, ox, oy);
    var c = colours();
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
    if (state.sky && state.scene === 'pond' && banner && pond) {
      var rect = banner.getBoundingClientRect();
      if (event.clientY >= rect.top && event.clientY < rect.bottom) {
        splash((event.clientX - rect.left) / state.px, (event.clientY - rect.top) / state.px, 4, 3);
      }
    }
    lastPoint = { x: event.clientX, y: event.clientY };
    wake();
  }, { passive: true });

  addEventListener('pointerleave', function () { lastPoint = null; });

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
