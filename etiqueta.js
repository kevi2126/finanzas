// Lectura de etiquetas de Mercado Libre (ultima milla) con la camara.
// 1) Busca la etiqueta blanca en la foto y la recorta, 2) la limpia (blanco y negro),
// 3) la lee con Tesseract (en el celular, sin internet) y 4) saca domicilio, CP, colonia, etc.
(function (g) {
  'use strict';
  const BASE = (g.ETIQUETA_BASE || '') + 'vendor/tesseract/';
  let workerP = null;

  function getWorker(onProgress) {
    if (!workerP) {
      workerP = g.Tesseract.createWorker('spa', 1, {
        workerPath: BASE + 'worker.min.js', corePath: BASE + 'core', langPath: BASE + 'lang', gzip: true,
        logger: m => { if (onProgress && m.status) onProgress(m); }
      }).then(async w => { await w.setParameters({ preserve_interword_spaces: '1' }); return w; });
      workerP.catch(() => { workerP = null; });
    }
    return workerP;
  }

  async function loadImage(src) {
    if (src instanceof Blob) {
      if (g.createImageBitmap) { try { return await createImageBitmap(src, { imageOrientation: 'from-image' }); } catch (e) {} }
      src = URL.createObjectURL(src);
    }
    return await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = src; });
  }

  function canvasOf(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

  // Recorta la zona blanca mas grande (la etiqueta) y pinta de blanco lo que queda fuera.
  function cropLabel(img) {
    const W0 = img.width, H0 = img.height;
    const sc = Math.min(1, 1600 / Math.max(W0, H0));
    const W = Math.round(W0 * sc), H = Math.round(H0 * sc);
    const c = canvasOf(W, H), x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(img, 0, 0, W, H);
    // Rejilla: celda blanca = clara y sin color (el plastico amarillo tiene poco azul)
    const G = 8, gw = Math.floor(W / G), gh = Math.floor(H / G), N = gw * gh;
    const d = x.getImageData(0, 0, W, H).data, white = new Uint8Array(N);
    for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
      let n = 0, ok = 0;
      for (let yy = 0; yy < G; yy += 2) for (let xx = 0; xx < G; xx += 2) {
        const i = ((gy * G + yy) * W + gx * G + xx) * 4, r = d[i], gg = d[i + 1], b = d[i + 2];
        const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b);
        n++; if (mn > 140 && mx - mn < 40) ok++;
      }
      white[gy * gw + gx] = ok / n > 0.35 ? 1 : 0;
    }
    const morph = (src, rad, need) => { // need = minimo de vecinos encendidos
      const out = new Uint8Array(N);
      for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
        let s = 0, t = 0;
        for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
          const yy = gy + dy, xx = gx + dx; t++;
          if (yy >= 0 && yy < gh && xx >= 0 && xx < gw) s += src[yy * gw + xx];
        }
        out[gy * gw + gx] = s >= need(t) ? 1 : 0;
      }
      return out;
    };
    // cerrar huecos del texto (dilatar y luego erosionar)
    const closed = morph(morph(white, 2, () => 1), 2, t => t);
    // Componente conectado mas grande
    const lab = new Int32Array(N).fill(-1);
    let best = null;
    for (let i = 0; i < N; i++) {
      if (!closed[i] || lab[i] >= 0) continue;
      const st = [i], cells = []; lab[i] = i;
      let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
      while (st.length) {
        const k = st.pop(), kx = k % gw, ky = (k / gw) | 0;
        cells.push(k); if (kx < x0) x0 = kx; if (kx > x1) x1 = kx; if (ky < y0) y0 = ky; if (ky > y1) y1 = ky;
        if (kx > 0 && closed[k - 1] && lab[k - 1] < 0) { lab[k - 1] = i; st.push(k - 1); }
        if (kx < gw - 1 && closed[k + 1] && lab[k + 1] < 0) { lab[k + 1] = i; st.push(k + 1); }
        if (ky > 0 && closed[k - gw] && lab[k - gw] < 0) { lab[k - gw] = i; st.push(k - gw); }
        if (ky < gh - 1 && closed[k + gw] && lab[k + gw] < 0) { lab[k + gw] = i; st.push(k + gw); }
      }
      if (!best || cells.length > best.cells.length) best = { cells, x0, y0, x1, y1, id: i };
    }
    let rx = 0, ry = 0, rw = W, rh = H, keep = null;
    if (best && best.cells.length > N * 0.03) {
      keep = new Uint8Array(N); best.cells.forEach(k => keep[k] = 1);
      keep = morph(keep, 1, () => 1);
      rx = best.x0 * G; ry = best.y0 * G; rw = (best.x1 + 1) * G - rx; rh = (best.y1 + 1) * G - ry;
    }
    // Recortar del original con buena resolucion
    const k = Math.min(2400 / Math.max(rw, rh), 2.5 / sc) * 1;
    const out = canvasOf(Math.round(rw * k), Math.round(rh * k)), ox = out.getContext('2d');
    ox.fillStyle = '#fff'; ox.fillRect(0, 0, out.width, out.height);
    ox.drawImage(img, rx / sc, ry / sc, rw / sc, rh / sc, 0, 0, out.width, out.height);
    if (keep) { // tapar con blanco lo que no es etiqueta
      const f = k * G;
      for (let gy = best.y0; gy <= best.y1; gy++) for (let gx = best.x0; gx <= best.x1; gx++)
        if (!keep[gy * gw + gx]) ox.fillRect(Math.floor((gx * G - rx) * k), Math.floor((gy * G - ry) * k), Math.ceil(f) + 1, Math.ceil(f) + 1);
    }
    return out;
  }

  // Enderezar: busca el angulo en que los renglones quedan mas horizontales
  function deskew(c) {
    const W = c.width, H = c.height, d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
    const pts = [], step = Math.max(2, Math.round(Math.max(W, H) / 700));
    for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) if (d[(y * W + x) * 4] < 128) pts.push(x, y);
    if (pts.length < 200) return c;
    let bestA = 0, bestV = -1;
    const nb = Math.ceil(Math.hypot(W, H) / 4) + 2;
    for (let a = -25; a <= 25; a += 0.5) {
      const t = a * Math.PI / 180, sn = Math.sin(t), cs = Math.cos(t), hist = new Float64Array(nb * 2);
      for (let i = 0; i < pts.length; i += 2) hist[Math.floor((pts[i + 1] * cs - pts[i] * sn) / 4) + nb]++;
      let v = 0; for (let i = 0; i < hist.length; i++) v += hist[i] * hist[i];
      if (v > bestV) { bestV = v; bestA = a; }
    }
    if (Math.abs(bestA) < 0.5) return c;
    const t = bestA * Math.PI / 180, nw = Math.ceil(Math.abs(W * Math.cos(t)) + Math.abs(H * Math.sin(t))), nh = Math.ceil(Math.abs(W * Math.sin(t)) + Math.abs(H * Math.cos(t)));
    const r = canvasOf(nw, nh), x = r.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, nw, nh);
    x.translate(nw / 2, nh / 2); x.rotate(-t); x.drawImage(c, -W / 2, -H / 2);
    return r;
  }

  // Blanco y negro con umbral local (aguanta sombras y brillos del plastico)
  function binarize(c) {
    const W = c.width, H = c.height, x = c.getContext('2d', { willReadFrequently: true });
    const im = x.getImageData(0, 0, W, H), d = im.data, gray = new Float32Array(W * H);
    for (let i = 0, p = 0; p < W * H; i += 4, p++) gray[p] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const S = new Float64Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) { let row = 0; for (let xx = 0; xx < W; xx++) { row += gray[y * W + xx]; S[(y + 1) * (W + 1) + xx + 1] = S[y * (W + 1) + xx + 1] + row; } }
    const r = Math.max(8, Math.round(Math.max(W, H) / 40));
    for (let y = 0; y < H; y++) for (let xx = 0; xx < W; xx++) {
      const x0 = Math.max(0, xx - r), x1 = Math.min(W, xx + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
      const sum = S[y1 * (W + 1) + x1] - S[y0 * (W + 1) + x1] - S[y1 * (W + 1) + x0] + S[y0 * (W + 1) + x0];
      const mean = sum / ((x1 - x0) * (y1 - y0)), v = gray[y * W + xx] < mean - 12 ? 0 : 255, i = (y * W + xx) * 4;
      d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
    }
    x.putImageData(im, 0, 0);
    return c;
  }

  // Borra manchas negras que tocan la orilla (fondo oscuro alrededor de la etiqueta)
  function clearBorder(c) {
    const W = c.width, H = c.height, x = c.getContext('2d', { willReadFrequently: true });
    const im = x.getImageData(0, 0, W, H), d = im.data, seen = new Uint8Array(W * H), st = [];
    const push = p => { if (!seen[p] && d[p * 4] < 128) { seen[p] = 1; st.push(p); } };
    for (let xx = 0; xx < W; xx++) { push(xx); push((H - 1) * W + xx); }
    for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
    while (st.length) {
      const p = st.pop(), px = p % W;
      d[p * 4] = d[p * 4 + 1] = d[p * 4 + 2] = 255;
      if (px > 0) push(p - 1); if (px < W - 1) push(p + 1); if (p >= W) push(p - W); if (p < W * (H - 1)) push(p + W);
    }
    x.putImageData(im, 0, 0);
    return c;
  }

  function rotate(c, deg) {
    const r = deg % 180 ? canvasOf(c.height, c.width) : canvasOf(c.width, c.height), x = r.getContext('2d');
    x.translate(r.width / 2, r.height / 2); x.rotate(deg * Math.PI / 180); x.drawImage(c, -c.width / 2, -c.height / 2);
    return r;
  }

  // ---------- Interpretar el texto ----------
  // Tolerante a errores tipicos de lectura (i/l/1, o/0, acentos, letras cortadas al inicio).
  const I = '[il1|!íÍj]';
  const RX = {
    dom: new RegExp(`(?:d?[o0]?m${I}?c${I}{1,3}[o0]?|m${I}c${I}{1,3}[o0]|c${I}{1,2}l${I}[o0]|^\\W{0,3}\\w{2,6}!?)\\s*[:;.,!]\\s*((?:calle|c\\.|av|avenida|blvd|boulevard|priv|privada|cerrada|cda|and|andador|calz|calzada|carr|carretera|camino|prol|prolongaci[oó]n|circuito|retorno)?.*\\d.*)`, 'i'),
    street: /\b(calle|av\.?|avenida|blvd\.?|boulevard|priv\.?|privada|cerrada|cda\.?|andador|calzada|carretera|camino|prolongaci[oó]n|circuito|retorno)\s+.*\d/i,
    cp: /\b[CcEeGg][Pp]\s*[:;.,]?\s*(\d{5})\b/,
    col: new RegExp(`(?:c?[o0]?l?[o0]?[nñ]${I}[aá]|c[o0]l[o0]n)\\s*[:;.,]\\s*(.+)`, 'i'),
    ref: new RegExp(`(?:r?e?f?e?r?e?n[cs]${I}[aá]|f?erenc)\\s*[:;.,]\\s*(.+)`, 'i'),
    ship: /\b(4\d{10})\b/
  };
  // quita la basura: lo que viene despues de un hueco grande y simbolos sueltos
  const clean = s => s.split(/\s{3,}/)[0].replace(/[|_~«»“”"—]/g, ' ').replace(/\s+/g, ' ').replace(/^[\s,.;:!-]+|[\s,.;:!-]+$/g, '')
    .replace(/(\s\S{1,2})+$/, m => /\d/.test(m) ? m : '');
  const isDate = t => /^(jue|lun|mar|mi[eé]|vie|s[aá]b|dom)\b/i.test(t) || /\d{2}\/\d{2}\/\d{2,4}/.test(t);
  function parse(text) {
    const lines = text.split(/\n/).map(l => l.trim()).filter(Boolean);
    const r = { name: '', street: '', cp: '', colonia: '', ref: '', code: '', ship: '' };
    // linea del CP: ancla para el bloque del destinatario
    let ci = lines.findIndex(l => RX.cp.test(l) && !/tepotzot|mex\s*-/i.test(l));
    let di = -1;
    for (let i = 0; i < lines.length; i++) {
      if (/remitente|tepotzot|libramiento|ref\.?\s*id/i.test(lines[i])) continue;
      const m = lines[i].match(RX.dom);
      if (m && /[a-z]{3}.*\d|\d.*[a-z]{3}/i.test(m[1]) && (ci < 0 || (i < ci && ci - i <= 3))) { r.street = clean(m[1]); di = i; break; }
    }
    if (di < 0) { // sin "Domicilio:": la linea con calle y numero antes del CP
      const from = ci > 0 ? ci - 1 : lines.length - 1;
      for (let i = from; i >= Math.max(0, ci > 0 ? ci - 3 : 0); i--) {
        const l = lines[i];
        if (RX.street.test(l) || (/,/.test(l) && /\d/.test(l) && /[a-z]{4}/i.test(l) && !isDate(l))) {
          r.street = clean(l.replace(/^.{0,12}?[:;!]\s*/, '').replace(/^\W+/, '')); di = i; break;
        }
      }
    }
    if (di > 0) {
      for (let k = di - 1; k >= Math.max(0, di - 2); k--) {
        const t = clean(lines[k].replace(/\(\s*\)/g, ''));
        if (/[A-Za-zÁÉÍÓÚÑáéíóúñ]{3}/.test(t) && !/\d{4}/.test(t) && !isDate(t) && !/fcd\d|smt\d|>/i.test(t)) { r.name = t; break; }
      }
    }
    const after = di >= 0 ? lines.slice(di + 1, di + 6) : lines;
    let m;
    for (const l of after) {
      if (!r.cp && (m = l.match(RX.cp))) r.cp = m[1];
      if (!r.ref && (m = l.match(RX.ref))) { r.ref = clean(m[1].replace(new RegExp(`^r?e?f?e?r?e?n[cs]${I}[aá]\\s*[:;.,]?\\s*`, 'i'), '')); continue; }
      if (!r.ref && (m = l.match(/[a-z]{0,4}eren\w{0,5}\s*[:;]\s*(.+)/i))) { r.ref = clean(m[1].replace(/^[a-z]{0,4}eren\w{0,5}\s*[:;]?\s*/i, '')); continue; }
      if (!r.colonia && (m = l.match(RX.col))) r.colonia = clean(m[1]);
    }
    if (!r.cp) { for (const l of after) { if ((m = l.match(/(?:^|\D)(\d{5})(?!\d)/))) { r.cp = m[1]; break; } } }
    if (!r.colonia && r.cp) { // colonia pegada en la misma linea que el CP
      const l = after.find(x => x.includes(r.cp)); const t = l ? clean(l.slice(l.indexOf(r.cp) + 5).replace(/^.{0,12}?[:;]\s*/, '')) : '';
      if (/^[a-zñáéíóú]{4,}/i.test(t) && !RX.ref.test(t)) r.colonia = t;
    }
    if (!r.colonia) { // la linea que sigue al CP suele ser la colonia
      const k = after.findIndex(l => l.includes(r.cp || '#####'));
      if (k >= 0 && after[k + 1] && !RX.ref.test(after[k + 1])) { const t = clean(after[k + 1].replace(/^.{0,10}?[:;]\s*/, '')); if (/[a-z]{3}/i.test(t)) r.colonia = t; }
    }
    // Etiqueta chica: "ETIQUETA #E-4"
    const ei = lines.findIndex(l => /et[il1]queta/i.test(l));
    const zone = ei >= 0 ? lines.slice(ei, ei + 3).join(' ') : text;
    r.code = codeIn(zone) || codeIn(text);
    if ((m = text.match(RX.ship))) r.ship = m[1];
    r.ok = !!(r.street && /\d/.test(r.street) && (r.cp || r.colonia));
    r.score = (r.street ? 2 : 0) + (r.cp ? 1 : 0) + (r.colonia ? 1 : 0) + (r.ref ? .5 : 0) + (r.code ? .5 : 0);
    return r;
  }
  // Texto para buscar en el mapa
  function query(r) {
    // calle y numero (hasta la coma despues del numero) + colonia + CP: aguanta basura al final
    const st = (r.street.match(/^[^,]*\d[^,]*/) || [r.street])[0].trim();
    const parts = [st];
    if (r.colonia && !new RegExp(r.colonia.slice(0, 6), 'i').test(r.street)) parts.splice(1, 0, r.colonia);
    if (r.cp) parts.push(r.cp);
    return parts.filter(Boolean).join(', ');
  }

  function scaleTo(c, minW) {
    if (c.width >= minW) return c;
    const k = Math.min(3, minW / c.width), r = canvasOf(Math.round(c.width * k), Math.round(c.height * k)), x = r.getContext('2d');
    x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0, r.width, r.height);
    return r;
  }

  async function recognizeBest(c, onProgress, degs, psms) {
    const w = await getWorker(onProgress);
    let best = null;
    const good = r => r.ok && r.cp && r.colonia;
    outer: for (const deg of degs) {
      const cc = deg ? rotate(c, deg) : c;
      for (const psm of psms) {
        await w.setParameters({ tessedit_pageseg_mode: psm });
        const { data } = await w.recognize(cc);
        const r = parse(data.text);
        r.text = data.text;
        if (!best || r.score > best.score) best = r;
        if (good(r)) break outer;
      }
      if (best && best.ok) break;
    }
    return best;
  }

  // Foto completa (de la galeria o de la camara del celular): busca la etiqueta en la foto.
  async function read(src, onProgress) {
    const t0 = Date.now();
    const img = await loadImage(src);
    const crop = clearBorder(deskew(clearBorder(binarize(cropLabel(img)))));
    const best = await recognizeBest(crop, onProgress, [0, 180, 90, 270], ['3', '11']);
    best.ms = Date.now() - t0;
    return best;
  }
  // Recuadro de la camara: ya viene encuadrado el bloque de Domicilio / CP / Colonia.
  async function readFramed(canvas, onProgress) {
    const t0 = Date.now();
    const c = deskew(binarize(scaleTo(canvas, 1600)));
    const best = await recognizeBest(c, onProgress, [0, 180], ['6', '3', '11']);
    best.ms = Date.now() - t0;
    return best;
  }

  // Numero de parada de la etiqueta chica ("ETIQUETA #E-4"). Letras grandes: se busca en toda la imagen.
  // el # a veces se lee como H, ¥, % o &; el separador es un guion (no ':' para no confundir 'FECHA: 22')
  const CODE_RX = [/(?:^|[^A-Za-z])[#H¥%&]\s*([A-Z])\s*[-–—_~=]+\s*(\d{1,3})\b/m, /#\s*([A-Z])\s*(\d{1,3})\b/];
  function codeIn(text) {
    for (const re of CODE_RX) { const m = text.match(re); if (m) return m[1] + '-' + m[2]; }
    const ei = text.search(/et[il1]qu?eta/i);
    if (ei >= 0) { const m = text.slice(ei, ei + 60).match(/\b([A-Z])\s*[-–—_~=]+\s*(\d{1,3})\b/); if (m) return m[1] + '-' + m[2]; }
    return '';
  }
  async function findCode(src) {
    let c = src;
    if (!(src instanceof HTMLCanvasElement)) {
      const img = await loadImage(src), k = Math.min(1, 1800 / Math.max(img.width, img.height));
      c = canvasOf(Math.round(img.width * k), Math.round(img.height * k)); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    } else if (Math.max(c.width, c.height) > 1800) {
      const k = 1800 / Math.max(c.width, c.height), r = canvasOf(Math.round(c.width * k), Math.round(c.height * k));
      r.getContext('2d').drawImage(c, 0, 0, r.width, r.height); c = r;
    }
    const w = await getWorker();
    const b = deskew(binarize(c));
    for (const [img, psm] of [[b, '11'], [rotate(b, 180), '11']]) {
      await w.setParameters({ tessedit_pageseg_mode: psm });
      const { data } = await w.recognize(img);
      const code = codeIn(data.text);
      if (code) return code;
    }
    return '';
  }

  g.Etiqueta = { read, readFramed, findCode, codeIn, parse, query, cropLabel, binarize, deskew, clearBorder, warm: () => getWorker() };
})(typeof self !== 'undefined' ? self : this);
