// Motor para ordenar paradas respetando horarios (TSP con ventanas de tiempo).
// Funciona en el navegador (window.RutaOpt) y en Node (module.exports) para pruebas.
//
// Problema P:
//   m     : numero de nodos en la matriz. Nodo 0 = punto de salida. 1..n = paradas.
//           Si endIdx >= 0, ese nodo es el punto de llegada (siempre al final).
//   T     : Float64Array m*m con segundos de manejo de i a j (T[i*m+j]).
//   svc   : segundos que tardas en cada parada (entregar).
//   win   : por nodo, lista de horarios [[abre, cierra], ...] en segundos desde medianoche,
//           ordenados. Vacio o null = sin horario. "cierra" ya debe traer el margen restado.
//   t0    : hora de salida (segundos desde medianoche).
//   stops : indices de las paradas a ordenar (por defecto 1..n).
(function (g) {
  'use strict';

  // Llegar a un negocio cerrado es lo que mas cuesta (regresar otro dia / dar otra vuelta),
  // por eso vale la pena manejar hasta ~2 h extra con tal de no encontrarlo cerrado.
  const LATE_FIXED = 7200, LATE_PER_SEC = 10;

  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Llegas en t: devuelve [inicio de la entrega, retraso (0 si a tiempo), indice de horario]
  function serveAt(t, w) {
    if (!w || !w.length) return [t, 0, -1];
    for (let q = 0; q < w.length; q++) {
      if (t <= w[q][1]) return [t < w[q][0] ? w[q][0] : t, 0, q];
    }
    return [t, t - w[w.length - 1][1], -2];
  }

  function cost(order, P) {
    const T = P.T, m = P.m, svc = P.svc, win = P.win;
    let t = P.t0, prev = 0, pen = 0;
    for (let k = 0; k < order.length; k++) {
      const j = order[k];
      t += T[prev * m + j];
      const w = win[j];
      if (w && w.length) {
        let ok = false;
        for (let q = 0; q < w.length; q++) {
          if (t <= w[q][1]) { if (t < w[q][0]) t = w[q][0]; ok = true; break; }
        }
        if (!ok) pen += LATE_FIXED + LATE_PER_SEC * (t - w[w.length - 1][1]);
      }
      t += svc[j];
      prev = j;
    }
    if (P.endIdx >= 0) t += T[prev * m + P.endIdx];
    return t - P.t0 + pen;
  }

  // Detalle de una ruta ya ordenada (horas de llegada, esperas, retrasos).
  function detail(order, P) {
    const T = P.T, m = P.m, D = P.D;
    let t = P.t0, prev = 0, drive = 0, wait = 0, dist = 0, late = 0;
    const stops = [];
    for (const j of order) {
      const leg = T[prev * m + j];
      t += leg; drive += leg;
      if (D) dist += D[prev * m + j];
      const arr = t;
      const [start, lateBy, q] = serveAt(t, P.win[j]);
      const w = P.win[j];
      const close = q >= 0 ? w[q][1] : null;
      if (lateBy > 0) late++;
      wait += start - arr;
      t = start + P.svc[j];
      stops.push({ idx: j, arr, start, wait: start - arr, dep: t, lateBy, win: q,
        slack: close != null ? close - start : null });
      prev = j;
    }
    let endArr = null;
    if (P.endIdx >= 0) {
      const leg = T[prev * m + P.endIdx];
      t += leg; drive += leg; endArr = t;
      if (D) dist += D[prev * m + P.endIdx];
    }
    return { stops, finish: t, drive, wait, dist, late, endArr, cost: cost(order, P) };
  }

  // Construccion voraz: siguiente parada = la que conviene por tiempo, dando prioridad
  // (lambda) a las que cierran pronto.
  function greedy(P, ids, lambda) {
    const T = P.T, m = P.m, CAP = 4 * 3600;
    const left = ids.slice(), order = [];
    let t = P.t0, prev = 0;
    while (left.length) {
      let best = -1, bestS = Infinity, bestT = 0;
      for (let k = 0; k < left.length; k++) {
        const j = left[k];
        const arr = t + T[prev * m + j];
        const [start, lateBy, q] = serveAt(arr, P.win[j]);
        let s = start - t + P.svc[j];
        if (lateBy > 0) s += LATE_FIXED + LATE_PER_SEC * lateBy;
        const slack = q >= 0 ? Math.min(CAP, P.win[j][q][1] - start) : CAP;
        s += lambda * slack;
        if (s < bestS) { bestS = s; best = k; bestT = start + P.svc[j]; }
      }
      const j = left[best];
      left.splice(best, 1);
      order.push(j);
      t = bestT; prev = j;
    }
    return order;
  }

  // Busqueda local: mover tramos de 1-3 paradas (or-opt) e invertir tramos (2-opt).
  function localSearch(order, P, deadline) {
    const n = order.length;
    let best = cost(order, P);
    const buf = new Array(n);
    let improved = true;
    while (improved) {
      improved = false;
      // or-opt
      for (let L = 1; L <= 3 && L < n; L++) {
        for (let i = 0; i + L <= n; i++) {
          for (let rev = 0; rev < (L > 1 ? 2 : 1); rev++) {
            for (let p = 0; p <= n - L; p++) {
              if (p === i && !rev) continue;
              // quitar order[i..i+L) e insertarlo en la posicion p del resto
              let w = 0, r = 0;
              for (let k = 0; k < n; k++) {
                if (k >= i && k < i + L) continue;
                if (r === p) { for (let s = 0; s < L; s++) buf[w++] = order[rev ? i + L - 1 - s : i + s]; }
                buf[w++] = order[k]; r++;
              }
              if (r === p) for (let s = 0; s < L; s++) buf[w++] = order[rev ? i + L - 1 - s : i + s];
              const c = cost(buf, P);
              if (c < best - 1e-6) {
                best = c;
                for (let k = 0; k < n; k++) order[k] = buf[k];
                improved = true;
              }
            }
          }
        }
        if (Date.now() > deadline) return best;
      }
      // 2-opt
      for (let i = 0; i < n - 1; i++) {
        for (let j = i + 1; j < n; j++) {
          for (let k = 0; k < n; k++) buf[k] = (k >= i && k <= j) ? order[i + j - k] : order[k];
          const c = cost(buf, P);
          if (c < best - 1e-6) {
            best = c;
            for (let k = 0; k < n; k++) order[k] = buf[k];
            improved = true;
          }
        }
        if (Date.now() > deadline) return best;
      }
    }
    return best;
  }

  function bruteForce(ids, P) {
    const a = ids.slice(), n = a.length, c = new Array(n).fill(0);
    let best = a.slice(), bestC = cost(a, P), i = 0;
    while (i < n) {
      if (c[i] < i) {
        const k = i % 2 ? c[i] : 0;
        const tmp = a[k]; a[k] = a[i]; a[i] = tmp;
        const v = cost(a, P);
        if (v < bestC) { bestC = v; best = a.slice(); }
        c[i]++; i = 0;
      } else { c[i] = 0; i++; }
    }
    return best;
  }

  function optimize(P, opts) {
    opts = opts || {};
    const ids = P.stops || Array.from({ length: P.m - 1 - (P.endIdx >= 0 ? 1 : 0) }, (_, k) => k + 1);
    const n = ids.length;
    if (n <= 1) return { order: ids.slice(), ...detail(ids, P) };
    if (n <= 7) { const o = bruteForce(ids, P); return { order: o, ...detail(o, P) }; }

    const budget = opts.timeMs != null ? opts.timeMs : Math.min(2500, 300 + n * 20);
    const deadline = Date.now() + budget;
    const rand = rng(opts.seed || 12345);

    let best = null, bestC = Infinity;
    for (const lambda of [0, 0.05, 0.15, 0.4, 1]) {
      const o = greedy(P, ids, lambda);
      const c = localSearch(o, P, deadline);
      if (c < bestC) { bestC = c; best = o; }
    }
    // Busqueda local iterada: sacudir la mejor ruta y volver a mejorarla mientras haya tiempo.
    while (Date.now() < deadline) {
      const o = best.slice();
      const a = 1 + Math.floor(rand() * (n - 3));
      const b = a + 1 + Math.floor(rand() * (n - a - 2));
      const c2 = b + 1 + Math.floor(rand() * (n - b - 1));
      const cand = o.slice(0, a).concat(o.slice(b, c2), o.slice(a, b), o.slice(c2));
      const c = localSearch(cand, P, deadline);
      if (c < bestC - 1e-6) { bestC = c; best = cand; }
    }
    return { order: best, ...detail(best, P) };
  }

  // Distancia en linea recta (m)
  function haversine(a, b) {
    const R = 6371000, rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  }

  // Matriz estimada sin internet: calles ~1.35x la linea recta, ~24 km/h en ciudad.
  function estimateMatrix(pts) {
    const m = pts.length, T = new Float64Array(m * m), D = new Float64Array(m * m);
    for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) {
      if (i === j) continue;
      const d = haversine(pts[i], pts[j]) * 1.35;
      D[i * m + j] = d;
      T[i * m + j] = d / (24 / 3.6) + (d > 0 ? 30 : 0);
    }
    return { T, D };
  }

  const api = { optimize, cost, detail, serveAt, haversine, estimateMatrix, LATE_FIXED };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else g.RutaOpt = api;
})(typeof self !== 'undefined' ? self : this);
