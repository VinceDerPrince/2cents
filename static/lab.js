// Dither lab: experimental, branch-only. Every effect is a toggle in the
// panel at the bottom left, persisted in localStorage under "lab".
(function () {
  var root = document.documentElement;
  var defaults = {
    palette: 'current',
    algo: 'bayer8',
    px: 2,
    bits: false,
    sky: false,
    drift: false,
    title: false,
    images: false,
    dissolve: false
  };
  var FLAGS = ['bits', 'sky', 'title', 'images', 'dissolve'];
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
    root.setAttribute('data-palette', state.palette);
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

  // ---- sky: moon, cloud bank, horizon, sea ----

  function sky(w, h, t) {
    var lum = new Float32Array(w * h);
    var hy = Math.round(h * 0.66);
    var mx = w * 0.5 - Math.min(w * 0.22, 130), my = h * 0.27, r = h * 0.1;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var v, dx = x - mx, dy = y - my, d = Math.sqrt(dx * dx + dy * dy);
        if (y < hy) {
          var k = y / hy;
          v = 0.02 + 0.22 * k * k * k;
          if (d < r) {
            var z = Math.sqrt(1 - (d * d) / (r * r));
            v = 0.6 + 0.4 * z - 0.25 * Math.max(0, (dx + dy) / (r * 1.4));
          } else {
            v += 0.5 * Math.exp(-(d - r) / (r * 0.7));
          }
          var c = fbm(x / (w * 0.09) + t, y / (h * 0.07));
          var cloud = smooth(0.42, 0.68, c) * smooth(0.0, 0.3, k);
          var lit = 0.3 + 0.75 * Math.exp(-d / (r * 4));
          var detail = fbm(x / (w * 0.02) + t * 2, y / (h * 0.03));
          v = v * (1 - cloud) + cloud * lit * (0.35 + 0.8 * detail * detail);
          v += 0.55 * Math.exp(-(hy - y) / (h * 0.03));
        } else {
          var s = (y - hy) / (h - hy);
          v = 0.2 * (1 - s) * (1 - s);
          var spread = w * 0.025 + s * w * 0.1;
          var column = Math.exp(-Math.pow(dx / spread, 2));
          var ripple = fbm(x / (w * 0.035) + t * 0.6, (y - hy) / (1.1 + s * 3));
          v += column * smooth(0.48, 0.62, ripple) * (0.95 - 0.5 * s);
          v *= 1 - smooth(0.6, 1, s);
        }
        lum[y * w + x] = v;
      }
    }
    return lum;
  }

  var skyCanvas = null, skyTime = 0, drifting = false;

  function drawSky() {
    if (!state.sky) {
      if (skyCanvas) skyCanvas.remove();
      skyCanvas = null;
      return;
    }
    if (!skyCanvas) {
      skyCanvas = document.createElement('canvas');
      skyCanvas.id = 'lab-sky';
      skyCanvas.setAttribute('aria-hidden', 'true');
      if (document.querySelector('.name')) skyCanvas.classList.add('home');
      document.body.insertBefore(skyCanvas, document.body.firstChild);
    }
    var w = Math.ceil(skyCanvas.clientWidth / state.px);
    var h = Math.ceil(skyCanvas.clientHeight / state.px);
    var c = colours();
    paint(skyCanvas, dither(sky(w, h, skyTime), w, h), w, h, c.ink, c.bg);
  }

  function tick(now) {
    if (!state.sky || !state.drift) {
      drifting = false;
      return;
    }
    skyTime = now / 40000;
    drawSky();
    setTimeout(function () { requestAnimationFrame(tick); }, 80);
  }

  function startDrift() {
    var still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (state.sky && state.drift && !still && !drifting) {
      drifting = true;
      requestAnimationFrame(tick);
    }
  }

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
    drawSky();
    drawTitle();
    drawImages();
    startDrift();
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

  var PALETTES = [
    ['current', 'Current (teal / cream)'],
    ['mac', 'Obra Dinn: Macintosh'],
    ['ibm8503', 'Obra Dinn: IBM 8503'],
    ['c1084', 'Obra Dinn: Commodore 1084'],
    ['ibm5151', 'Obra Dinn: IBM 5151'],
    ['zenith', 'Obra Dinn: Zenith ZVM 1240']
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
    ['sky', 'Dithered sky'],
    ['drift', 'Drifting clouds'],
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
      select('palette', 'Palette', PALETTES),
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
    // Theme, palette, flags and pixel size all live on <html>; any change redraws.
    new MutationObserver(redraw).observe(root, {
      attributes: true,
      attributeFilter: ['class', 'data-palette', 'style']
    });
    var resized;
    addEventListener('resize', function () {
      clearTimeout(resized);
      resized = setTimeout(redraw, 150);
    });
  });
})();
