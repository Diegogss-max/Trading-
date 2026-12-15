// Academia Interactiva Forbes Secrets — SMC/ICT + ORB + Chartismo + Laboratorios Dinámicos
(function () {
  'use strict';

  const STORE = 'forbes_academy_v1';
  const UP = '#26a69a', DN = '#ef5350';
  const EXAM_SIZE = 12, EXAM_PASS = 0.75;

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ============================================================
  // Renderer de gráficas SVG (velas = [open, close, high, low])
  // Soporta zonas, hlines, polylines (chartismo), hitboxes interactivos y marcas
  // ============================================================
  function renderChart(spec, interactiveOpts) {
    const cs = spec.candles.map(([o, c, h, l]) => ({ o, c, h, l }));
    const n = Math.max(cs.length, spec.totalSlots || cs.length);
    const W = 680, H = spec.vols ? 330 : 285;
    const padL = 14, padR = 100, padT = 20, padB = spec.vols ? 74 : 24;
    let min = spec.fixedMin !== undefined ? spec.fixedMin : Infinity;
    let max = spec.fixedMax !== undefined ? spec.fixedMax : -Infinity;
    if (spec.fixedMin === undefined || spec.fixedMax === undefined) {
      cs.forEach((c) => { min = Math.min(min, c.l); max = Math.max(max, c.h); });
      (spec.hlines || []).forEach((h) => { min = Math.min(min, h.y); max = Math.max(max, h.y); });
      (spec.zones || []).forEach((z) => { min = Math.min(min, z.bottom); max = Math.max(max, z.top); });
      (spec.targets || []).forEach((t) => { min = Math.min(min, t.bottom); max = Math.max(max, t.top); });
      const pad = Math.max(0.5, (max - min) * 0.10);
      min -= pad; max += pad;
    }
    const plotH = H - padT - padB, plotW = W - padL - padR, step = plotW / n;
    const X = (i) => padL + (i + 0.5) * step;
    const Y = (p) => padT + ((max - p) / (max - min)) * plotH;

    const clickCls = interactiveOpts && interactiveOpts.clickable ? ' clickable' : '';
    let s = `<svg class="ac-chart${clickCls}" viewBox="0 0 ${W} ${H}" data-min="${min}" data-max="${max}" data-n="${n}" role="img" xmlns="http://www.w3.org/2000/svg">`;

    // Grilla horizontal + precios de referencia a la derecha
    for (let g = 0; g <= 4; g++) {
      const gy = padT + (plotH / 4) * g;
      const gp = max - ((max - min) / 4) * g;
      s += `<line x1="${padL}" x2="${W - padR}" y1="${gy}" y2="${gy}" stroke="#1e222d" stroke-width="1"/>`;
      if (spec.showPriceScale) {
        s += `<text x="${W - padR + 8}" y="${gy + 4}" fill="#484f58" font-size="10.5" font-family="JetBrains Mono, monospace">${gp.toFixed(1)}</text>`;
      }
    }

    // Zonas sombreadas (OB, FVG, Premium/Discount)
    (spec.zones || []).forEach((z) => {
      const x1 = X(z.from ?? 0) - step / 2, x2 = X(z.to ?? n - 1) + step / 2;
      const y1 = Y(z.top), y2 = Y(z.bottom);
      const col = z.color || '#58a6ff';
      s += `<rect x="${x1}" y="${y1}" width="${Math.max(4, x2 - x1)}" height="${Math.max(2, y2 - y1)}" fill="${col}" fill-opacity="${z.opacity ?? 0.16}" stroke="${col}" stroke-opacity="0.7" stroke-dasharray="4 3"/>`;
      if (z.label) s += `<text x="${x1 + 6}" y="${y1 + 14}" fill="${col}" font-size="11.5" font-weight="800">${esc(z.label)}</text>`;
    });

    // Polilíneas para chartismo (Doble techo, HCH, Cuñas)
    (spec.paths || []).forEach((p) => {
      const pts = p.points.map(([idx, price]) => `${X(idx)},${Y(price)}`).join(' ');
      s += `<polyline points="${pts}" fill="none" stroke="${p.color || '#ffd54f'}" stroke-width="${p.width || 2}"${p.dash ? ' stroke-dasharray="5 3"' : ''} stroke-linejoin="round" stroke-linecap="round"/>`;
    });

    // Líneas horizontales (BOS, CHoCH, ORB High/Low, Neckline, TP/SL)
    (spec.hlines || []).forEach((h) => {
      const col = h.color || '#8b949e';
      const x1 = X(h.from ?? 0) - step / 2, x2 = X(h.to ?? n - 1) + step / 2, y = Y(h.y);
      s += `<line x1="${x1}" x2="${x2}" y1="${y}" y2="${y}" stroke="${col}" stroke-width="2"${h.dash ? ' stroke-dasharray="6 4"' : ''}/>`;
      s += `<line x1="${x2}" x2="${W - padR + 4}" y1="${y}" y2="${y}" stroke="${col}" stroke-width="1" stroke-dasharray="2 4" opacity="0.4"/>`;
      if (h.label) s += `<text x="${W - padR + 8}" y="${y + 4}" fill="${col}" font-size="11.5" font-weight="800">${esc(h.label)}</text>`;
    });

    // Velas japonesas
    cs.forEach((c, i) => {
      const col = c.c >= c.o ? UP : DN, x = X(i), bw = Math.min(28, step * 0.58);
      s += `<line x1="${x}" x2="${x}" y1="${Y(c.h)}" y2="${Y(c.l)}" stroke="${col}" stroke-width="1.6"/>`;
      const top = Y(Math.max(c.o, c.c)), bh = Math.max(2, Math.abs(Y(c.o) - Y(c.c)));
      s += `<rect x="${x - bw / 2}" y="${top}" width="${bw}" height="${bh}" fill="${col}" rx="1"/>`;
    });

    // Volumen
    if (spec.vols) {
      const vMax = Math.max(...spec.vols), vTop = H - padB + 16, vH = padB - 24;
      s += `<text x="${padL}" y="${vTop - 4}" fill="#8b949e" font-size="10">Volumen</text>`;
      spec.vols.slice(0, cs.length).forEach((v, i) => {
        const c = cs[i]; if (!c) return;
        const h = (v / vMax) * vH, col = c.c >= c.o ? UP : DN;
        const bw = Math.min(28, step * 0.58);
        s += `<rect x="${X(i) - bw / 2}" y="${vTop + vH - h}" width="${bw}" height="${h}" fill="${col}" opacity="0.6"/>`;
      });
    }

    // Marcas de texto
    (spec.marks || []).forEach((m) => {
      const c = cs[m.i]; if (!c) return;
      const above = m.pos !== 'below';
      const y = m.price !== undefined ? Y(m.price) : (above ? Y(c.h) - 9 : Y(c.l) + 17);
      const col = m.color || '#ffd54f';
      s += `<text x="${X(m.i)}" y="${y}" fill="${col}" font-size="11.5" font-weight="800" text-anchor="middle" stroke="#131722" stroke-width="3" paint-order="stroke">${esc(m.text)}</text>`;
    });

    // Hitboxes interactivos para el Laboratorio "Caza en el Gráfico"
    if (interactiveOpts && interactiveOpts.targets) {
      interactiveOpts.targets.forEach((t, idx) => {
        const x1 = X(t.from) - step / 2, x2 = X(t.to) + step / 2;
        const y1 = Y(t.top), y2 = Y(t.bottom);
        const revealed = interactiveOpts.picked !== null;
        const isPicked = interactiveOpts.picked === idx;
        let fill = '#58a6ff', fillOp = 0.04, stroke = '#58a6ff', strokeOp = 0.28, sw = 1.4;
        if (!interactiveOpts.blindZones) {
          fillOp = 0.11; strokeOp = 0.65;
        }
        if (revealed) {
          if (t.ok) { fill = '#3fb950'; fillOp = 0.25; stroke = '#3fb950'; strokeOp = 1; sw = 2.5; }
          else if (isPicked) { fill = '#f85149'; fillOp = 0.25; stroke = '#f85149'; strokeOp = 1; sw = 2.5; }
          else { fillOp = 0.03; strokeOp = 0.18; }
        }
        s += `<rect class="hit-zone" data-act="hit-target" data-idx="${idx}" x="${x1}" y="${y1}" width="${Math.max(18, x2 - x1)}" height="${Math.max(18, y2 - y1)}" fill="${fill}" fill-opacity="${fillOp}" stroke="${stroke}" stroke-opacity="${strokeOp}" stroke-width="${sw}" stroke-dasharray="${revealed && t.ok ? '' : '5 3'}" rx="5"/>`;
        if (t.tag && (!interactiveOpts.blindZones || revealed)) {
          s += `<text x="${x1 + 7}" y="${y1 + 15}" fill="${revealed ? (t.ok ? '#3fb950' : isPicked ? '#f85149' : '#8b949e') : '#58a6ff'}" font-size="11.5" font-weight="800" pointer-events="none">${esc(t.tag)}</text>`;
        }
      });
    }

    return s + '</svg>';
  }

  // Línea de tiempo 24h (hora NY vs hora Chile verano = NY + 2h)
  function renderTimeline() {
    const W = 680, H = 170, padL = 16, padR = 16, bw = W - padL - padR;
    const X = (h) => padL + (h / 24) * bw;
    const seg = (a, b, col, label) =>
      `<rect x="${X(a)}" y="58" width="${X(b) - X(a)}" height="34" fill="${col}" fill-opacity="0.55" rx="4"/>` +
      `<text x="${(X(a) + X(b)) / 2}" y="79" fill="#fff" font-size="10.5" font-weight="700" text-anchor="middle">${label}</text>`;
    let s = `<svg class="ac-chart" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
    s += `<rect x="${padL}" y="58" width="${bw}" height="34" fill="#21262d" rx="4"/>`;
    s += seg(0, 2, '#00bcd4', 'Asia') + seg(20, 24, '#00bcd4', 'Asia') + seg(2, 5, '#2196f3', 'Londres') + seg(8.5, 11, '#ff9800', 'NY Open');
    for (let h = 0; h <= 24; h += 2) {
      s += `<line x1="${X(h)}" x2="${X(h)}" y1="52" y2="98" stroke="#30363d"/>`;
      s += `<text x="${X(h)}" y="46" fill="#8b949e" font-size="10" text-anchor="middle">${String(h % 24).padStart(2, '0')}h</text>`;
      s += `<text x="${X(h)}" y="114" fill="#58a6ff" font-size="10" text-anchor="middle">${String((h + 2) % 24).padStart(2, '0')}h</text>`;
    }
    s += `<text x="${padL}" y="22" fill="#e6edf3" font-size="11" font-weight="700">Hora de Nueva York</text>`;
    s += `<text x="${padL}" y="132" fill="#58a6ff" font-size="11" font-weight="700">Hora de Chile (verano: NY + 2 horas)</text>`;
    s += `<line x1="${X(9.5)}" x2="${X(9.5)}" y1="30" y2="148" stroke="#00e5ff" stroke-width="2"/>`;
    s += `<text x="${X(9.5) + 6}" y="160" fill="#00e5ff" font-size="11" font-weight="800">ORB: 9:30 NY = 11:30 Chile</text>`;
    return s + '</svg>';
  }

  function figure(v) {
    const body = v.type === 'timeline' ? renderTimeline() : renderChart(v);
    return `<figure>${v.title ? `<figcaption><span>${esc(v.title)}</span></figcaption>` : ''}${body}</figure>`;
  }
  function figures(list) {
    if (!list || !list.length) return '';
    return `<div class="figs ${list.length > 1 ? 'two' : ''}">${list.map(figure).join('')}</div>`;
  }

  // ============================================================
  // Datos de gráficas de módulos (incluye Patrones de Vela y Chartismo)
  // ============================================================
  const CY = '#00e5ff', PK = '#ff4081', BL = '#42a5f5', OR = '#ffa726', GR = '#3fb950', RD = '#f85149', GY = '#8b949e';
  const optColors = ['#58a6ff', '#ffa726', '#bc8cff'];

  const anatomy = {
    candles: [[100, 104, 105, 99], [104, 101, 104.5, 100], [101, 103, 103.5, 100.5]],
    marks: [{ i: 0, text: 'Verde: cierra arriba', pos: 'above' }, { i: 1, text: 'Roja: cierra abajo', pos: 'below' }]
  };
  const upTrend = {
    candles: [[100, 102, 102.5, 99.5], [102, 101, 102.4, 100.5], [101, 104, 104.5, 100.8], [104, 102.8, 104.2, 102.3], [102.8, 106, 106.5, 102.6], [106, 104.5, 106.2, 104], [104.5, 108, 108.5, 104.3]],
    marks: [{ i: 2, text: 'Máx 1', color: GR }, { i: 4, text: 'Máx 2 ↑', color: GR }, { i: 6, text: 'Máx 3 ↑', color: GR }, { i: 3, text: 'Mín ↑', pos: 'below', color: GR }, { i: 5, text: 'Mín ↑', pos: 'below', color: GR }]
  };
  const downCandles = [[120, 117, 120.5, 116.5], [117, 118, 118.5, 116.2], [118, 114, 118.3, 113.6], [114, 115, 115.4, 113.2], [115, 111, 115.3, 110.6], [111, 112, 112.4, 110.2], [112, 108, 112.2, 107.6], [108, 109.5, 110, 107.4]];
  const downVols = [90, 60, 110, 55, 120, 50, 130, 58];
  const downTrend = { candles: downCandles, vols: downVols, marks: [{ i: 6, text: 'Mucho volumen en las bajadas', color: RD }] };

  const structC = [[100, 104, 105, 99.5], [104, 102, 104.5, 101], [102, 107, 107.5, 101.8], [107, 104.5, 107.2, 104], [104.5, 106, 106.5, 103.5], [106, 109.5, 110, 105.8], [109.5, 108, 110.5, 107.5], [108, 106, 108.4, 105.5], [106, 104.2, 106.3, 103.8], [104.2, 102.5, 104.5, 102], [102.5, 101, 103, 100.5]];
  const bosSpec = {
    candles: structC.slice(0, 8),
    hlines: [{ y: 107.5, from: 2, to: 5, color: BL, label: 'Máximo previo' }],
    marks: [{ i: 5, text: 'Cierra arriba = BOS', color: BL }]
  };
  const chochSpec = {
    candles: structC,
    hlines: [{ y: 107.5, from: 2, to: 5, color: BL, label: 'BOS' }, { y: 103.5, from: 4, to: 9, color: OR, label: 'Mínimo clave' }],
    marks: [{ i: 5, text: 'BOS', color: BL }, { i: 9, text: 'CHoCH', pos: 'below', color: OR }]
  };

  const obC = [[110, 108, 110.5, 107.5], [108, 106, 108.3, 105.5], [106, 104, 106.2, 103.5], [104, 105, 105.5, 103.8], [105, 102.5, 105.2, 102], [102.5, 107, 107.5, 102.3], [107, 111, 111.5, 106.8], [111, 113, 113.5, 110.8], [113, 110, 113.3, 109.8], [110, 107, 110.2, 106.5], [107, 105.5, 107.2, 102.8], [105.5, 109, 109.5, 105.2]];
  const obLesson = {
    candles: obC,
    zones: [{ from: 4, to: 11, top: 105, bottom: 102, color: GR, label: 'Order Block' }],
    marks: [{ i: 4, text: 'Última roja', pos: 'below', color: GR }, { i: 6, text: 'Impulso fuerte', color: '#ffd54f' }, { i: 10, text: 'Vuelve y rebota', pos: 'below', color: '#ffd54f' }]
  };
  const obQuiz = {
    candles: obC.slice(0, 8),
    zones: [
      { from: 4, to: 7, top: 105, bottom: 102, color: optColors[0], label: 'A' },
      { from: 7, to: 7, top: 113, bottom: 111, color: optColors[1], label: 'B' },
      { from: 1, to: 3, top: 108, bottom: 105.5, color: optColors[2], label: 'C' }
    ]
  };

  const fvgC = [[100, 101, 101.5, 99.5], [101, 107, 107.5, 100.8], [107, 108, 108.5, 103.5], [108, 110, 110.5, 107.5], [110, 107, 110.2, 106.5], [107, 104, 107.2, 103], [104, 107, 107.5, 103.8], [107, 110, 110.5, 106.8]];
  const fvgLesson = {
    candles: fvgC,
    zones: [{ from: 0, to: 6, top: 103.5, bottom: 101.5, color: '#ce93d8', label: 'FVG (hueco)' }],
    marks: [{ i: 1, text: 'Vela gigante', color: '#ffd54f' }, { i: 5, text: 'Vuelve al hueco', pos: 'below', color: '#ffd54f' }]
  };
  const fvgQuiz = {
    candles: fvgC.slice(0, 4),
    zones: [
      { from: 1, to: 3, top: 103.5, bottom: 101.5, color: optColors[0], label: 'A' },
      { from: 2, to: 3, top: 108, bottom: 107, color: optColors[1], label: 'B' },
      { from: 1, to: 1, top: 107, bottom: 101, color: optColors[2], label: 'C' }
    ]
  };

  const sweepC = [[100, 103, 103.5, 99.8], [103, 101, 103.2, 100.5], [101, 103.2, 103.6, 100.8], [103.2, 101.5, 103.3, 101], [101.5, 102.8, 103.1, 101.2], [102.8, 102.2, 106, 102], [102.2, 100, 102.4, 99.6], [100, 98, 100.2, 97.5]];
  const sweepSpec = {
    candles: sweepC,
    hlines: [{ y: 103.6, from: 0, to: 5, color: '#ffd600', label: 'Máximos iguales' }],
    marks: [{ i: 5, text: 'Barrido + rechazo', color: '#ffd54f' }]
  };

  const pdC = [[110, 114, 115, 109.5], [114, 119, 120, 113.5], [119, 115, 119.5, 114.5], [115, 108, 115.5, 107.5], [108, 112, 113, 107.5], [112, 106, 112.5, 105.5], [106, 101, 106.5, 100], [101, 105, 106, 100.5], [105, 103.5, 105.8, 102.8]];
  const pdSpec = {
    candles: pdC,
    zones: [{ from: 0, to: 8, top: 120, bottom: 110, color: RD, label: 'PREMIUM (caro)' }, { from: 0, to: 8, top: 110, bottom: 100, color: GR, label: 'DESCUENTO (barato)' }],
    hlines: [{ y: 110, color: GY, dash: true, label: 'Equilibrio 50%' }],
    marks: [{ i: 8, text: 'Precio actual', pos: 'below', color: '#ffd54f' }]
  };

  const orbC = [[100, 100.6, 101, 99.5], [100.6, 100, 101, 99.8], [100, 101, 101.5, 99.9], [101, 103, 104, 100], [103, 105.5, 106, 102.8], [105.5, 107, 107.5, 105]];
  const orbLesson = {
    candles: orbC,
    hlines: [{ y: 104, from: 3, color: CY, label: 'ORB High' }, { y: 100, from: 3, color: PK, label: 'ORB Low' }],
    marks: [{ i: 3, text: 'Vela de apertura (15m)', color: '#ffd54f' }]
  };
  const orbQuiz = {
    candles: orbC.slice(0, 4),
    hlines: [{ y: 100, from: 3, color: optColors[0], label: 'A' }, { y: 104, from: 3, color: optColors[1], label: 'B' }, { y: 102, from: 3, color: optColors[2], label: 'C', dash: true }],
    marks: [{ i: 3, text: 'Vela de apertura', color: '#ffd54f' }]
  };

  const orbWick = {
    title: 'Escenario A (5 minutos)',
    candles: [[102, 103, 103.5, 101.8], [103, 103.8, 104, 102.9], [103.8, 103.2, 105.2, 103], [103.2, 102.8, 103.6, 102.5]],
    hlines: [{ y: 104, color: CY, label: 'ORB High' }],
    marks: [{ i: 2, text: 'Solo mecha', color: '#ffd54f' }]
  };
  const orbConfirm = {
    title: 'Escenario B (5 minutos)',
    candles: [[102, 103, 103.5, 101.8], [103, 103.8, 104, 102.9], [103.8, 105.6, 105.9, 103.7], [105.6, 106.2, 106.5, 105.3]],
    hlines: [{ y: 104, color: CY, label: 'ORB High' }],
    marks: [{ i: 2, text: 'Cierra afuera', color: '#ffd54f' }]
  };

  const orb1mC = [[103.8, 104.8, 105, 103.7], [104.8, 105.8, 106, 104.7], [105.8, 105.2, 105.9, 104.6], [105.2, 104.5, 105.3, 104.2], [104.5, 104.2, 104.7, 104], [104.2, 105.3, 105.5, 104.1], [105.3, 106.4, 106.6, 105.2], [106.4, 107.8, 108, 106.2], [107.8, 109, 109.3, 107.6]];
  const orb1mLesson = {
    title: 'Gráfico de 1 minuto',
    candles: orb1mC,
    hlines: [
      { y: 104, color: CY, label: 'ORB High' },
      { y: 105.3, from: 5, color: '#e6edf3', label: 'Entrada' },
      { y: 103.6, from: 5, color: RD, label: 'Stop Loss' },
      { y: 110, from: 5, color: GR, label: 'Take Profit' }
    ],
    marks: [{ i: 1, text: 'Ruptura 5m ✓', color: '#ffd54f' }, { i: 4, text: 'Retest', pos: 'below', color: '#ffd54f' }, { i: 5, text: 'Entrada 1m', pos: 'below', color: '#fff' }]
  };
  const orb1mQuiz = {
    title: '¿Dónde pondrías el Stop Loss?',
    candles: orb1mC.slice(0, 6),
    hlines: [
      { y: 104, color: CY, label: 'ORB High' },
      { y: 105.3, from: 5, color: '#e6edf3', label: 'Entrada' },
      { y: 106.5, from: 5, color: optColors[0], label: 'A' },
      { y: 103.6, from: 5, color: optColors[1], label: 'B' },
      { y: 97, from: 5, color: optColors[2], label: 'C' }
    ],
    marks: [{ i: 5, text: 'Entrada', pos: 'below', color: '#fff' }]
  };

  // NUEVOS GRÁFICOS: Patrones de Velas (Engulfing, Pin Bar, Morning Star, Tweezers)
  const engulfSpec = {
    title: 'Envolvente Alcista dentro de un Order Block',
    candles: [[108, 105.5, 108.4, 105.2], [105.5, 103.8, 105.8, 103.4], [103.8, 102.2, 104.0, 101.9], [102.1, 105.0, 105.4, 101.8], [105.0, 107.2, 107.6, 104.8], [107.2, 109.5, 109.8, 107.0]],
    zones: [{ from: 0, to: 5, top: 103.2, bottom: 101.5, color: GR, label: 'Zona OB Alcista' }],
    marks: [{ i: 2, text: 'Roja pequeña', pos: 'above', color: GY }, { i: 3, text: 'Envolvente ↑', pos: 'below', color: '#ffd54f' }]
  };
  const pinBarSpec = {
    title: 'Pin Bar Alcista (Martillo) rechazando nivel clave',
    candles: [[107, 105, 107.3, 104.8], [105, 103.4, 105.2, 103.1], [103.4, 104.1, 104.3, 99.6], [104.1, 106.5, 106.8, 103.9], [106.5, 108.4, 108.8, 106.2]],
    zones: [{ from: 0, to: 4, top: 102.5, bottom: 100.2, color: '#ce93d8', label: 'FVG / Soporte' }],
    marks: [{ i: 2, text: 'Mecha larga = rechazo (Pin Bar)', pos: 'below', color: '#ffd54f' }]
  };
  const starTweezerSpec = {
    title: 'Estrella de la Mañana (3 velas) vs Pinzas de Techo',
    candles: [
      [108, 103, 108.3, 102.8], [103, 103.4, 103.9, 102.2], [103.4, 107.6, 108.0, 103.2],
      [107.6, 111.5, 113.0, 107.4], [111.5, 109.2, 113.0, 108.8], [109.2, 106.0, 109.5, 105.6]
    ],
    hlines: [{ y: 113.0, from: 3, to: 4, color: RD, dash: true, label: 'Pinzas Techo' }],
    marks: [
      { i: 1, text: 'Estrella de la Mañana', pos: 'below', color: GR },
      { i: 4, text: 'Doble mecha igual', pos: 'above', color: RD }
    ]
  };
  const candleQuizSpec = {
    title: '¿Qué patrón de vela acaba de cerrarse en la vela marcada con ★?',
    candles: [[110, 107.5, 110.4, 107.2], [107.5, 105.2, 107.8, 105.0], [105.2, 105.9, 106.1, 101.2], [105.9, 108.0, 108.3, 105.6]],
    zones: [{ from: 0, to: 3, top: 104.0, bottom: 101.8, color: GR, label: 'Order Block' }],
    marks: [{ i: 2, text: '★', pos: 'below', color: '#ffd54f' }]
  };

  // NUEVOS GRÁFICOS: Chartismo Clásico (Doble Piso/Techo, HCH, Cuñas)
  const doubleBottomSpec = {
    title: 'Doble Piso ("W") con ruptura de Línea de Cuello (Neckline)',
    candles: [
      [110, 106, 110.3, 105.6], [106, 101.5, 106.2, 101.0], [101.5, 105.2, 105.6, 101.3],
      [105.2, 107.4, 107.8, 104.9], [107.4, 103.8, 107.6, 103.4], [103.8, 101.6, 104.0, 101.1],
      [101.6, 105.8, 106.0, 101.4], [105.8, 109.2, 109.6, 105.5], [109.2, 111.5, 111.8, 108.9]
    ],
    hlines: [
      { y: 107.8, from: 2, to: 8, color: CY, dash: true, label: 'Neckline' },
      { y: 101.1, from: 1, to: 5, color: GR, label: 'Doble Piso' }
    ],
    paths: [{ points: [[0, 110], [1, 101.1], [3, 107.8], [5, 101.2], [8, 111.5]], color: '#ffd54f', width: 1.8, dash: true }],
    marks: [{ i: 1, text: 'Piso 1', pos: 'below', color: GR }, { i: 5, text: 'Piso 2', pos: 'below', color: GR }, { i: 7, text: 'Rompe cuello ↑', color: CY }]
  };

  const hchSpec = {
    title: 'Hombro - Cabeza - Hombro (HCH) Bajista',
    candles: [
      [100, 105, 105.5, 99.8], [105, 102, 105.4, 101.8],
      [102, 107.5, 108.2, 101.9], [107.5, 109.6, 110.2, 107.1], [109.6, 104, 109.8, 103.5],
      [104, 102.2, 104.3, 101.9], [102.2, 105.4, 105.8, 102.0], [105.4, 102.5, 105.6, 102.1],
      [102.5, 99.2, 102.7, 98.8], [99.2, 97.0, 99.5, 96.5]
    ],
    hlines: [{ y: 101.9, from: 1, to: 9, color: OR, dash: true, label: 'Neckline' }],
    paths: [{ points: [[0, 105.5], [1, 101.9], [3, 110.2], [5, 101.9], [6, 105.8], [8, 99.2]], color: PK, width: 1.8, dash: true }],
    marks: [
      { i: 0, text: 'Hombro Izq.', color: PK },
      { i: 3, text: 'Cabeza', color: '#ffd54f' },
      { i: 6, text: 'Hombro Der.', color: PK },
      { i: 8, text: 'Quiebre ↓', pos: 'below', color: RD }
    ]
  };

  const wedgeSpec = {
    title: 'Cuña Descendente (Compresión Alcista)',
    candles: [
      [112, 107, 112.4, 106.5], [107, 110, 110.3, 106.8], [110, 105.2, 110.1, 104.8],
      [105.2, 107.8, 108.0, 105.0], [107.8, 104.3, 107.9, 104.0], [104.3, 106.0, 106.2, 104.1],
      [106.0, 109.5, 109.8, 105.7], [109.5, 112.2, 112.6, 109.2]
    ],
    paths: [
      { points: [[0, 112.4], [2, 110.1], [4, 107.9], [5, 106.4]], color: CY, width: 2 },
      { points: [[0, 106.5], [2, 104.8], [4, 104.0], [5, 103.8]], color: CY, width: 2 }
    ],
    marks: [{ i: 4, text: 'Vendedores pierden fuerza', pos: 'below', color: CY }, { i: 6, text: 'Explosión ↑', color: GR }]
  };

  const p1Spec = {
    title: 'Mercado bajista + ruptura ORB alcista',
    candles: downCandles.concat([[109.5, 108.6, 110.2, 108.3], [108.6, 111, 111.4, 108.4]]),
    vols: downVols.concat([52, 70]),
    hlines: [{ y: 110, from: 7, color: CY, label: 'ORB High' }, { y: 107.6, from: 7, color: PK, label: 'ORB Low' }],
    marks: [{ i: 9, text: 'Ruptura ORB ↑', color: '#ffd54f' }]
  };

  // ============================================================
  // 12 Módulos (Fundamentos + SMC/ICT + ORB + Patrones de Velas + Chartismo + Jerarquía)
  // ============================================================
  const modules = [
    {
      id: 'base', track: '1. Fundamentos', icon: '🕯️', time: '5 min',
      title: 'Leer el gráfico: velas, tendencia y volumen',
      desc: 'Lo esencial para leer cualquier gráfico sin miedo. Aquí nace la Prioridad 1 de la terminal.',
      slides: [
        { title: 'La vela japonesa: el idioma del precio', visuals: [anatomy], text: '<p>Cada vela resume la batalla entre compradores y vendedores durante un bloque de tiempo (1m, 5m, 15m, 1H…).</p><ul><li><b>Vela Verde (Alcista):</b> cerró más arriba de donde abrió → ganaron los compradores.</li><li><b>Vela Roja (Bajista):</b> cerró más abajo de donde abrió → ganaron los vendedores.</li><li>Las líneas finas arriba y abajo son las <b>mechas</b>: muestran hasta dónde llegó el precio antes de ser rechazado.</li></ul>' },
        { title: 'Tendencia: la corriente del río', visuals: [upTrend], text: '<p>Una <b>tendencia alcista</b> forma una escalera de <b>máximos y mínimos cada vez más altos</b>. Una bajista forma escalones cada vez más bajos.</p><div class="tip">El gráfico oficial analiza las últimas <b>1.000 velas</b> junto a 4H y 1D para que nunca nades contra la corriente.</div>' },
        { title: 'Volumen: la gasolina del movimiento', visuals: [downTrend], text: '<p>El volumen mide <b>cuánto capital real</b> respalda un movimiento. Si las caídas tienen barras de volumen altas y las subidas poco volumen, mandan las ballenas vendedoras.</p><div class="tip warn"><b>Prioridad 1 (Filtro Macro):</b> Tendencia + Volumen predominante. Si ambos son bajistas, la app bloquea compras arriesgadas; si ambos son alcistas, bloquea ventas.</div>' }
      ],
      questions: [
        { q: 'Mira el gráfico: tendencia bajista y fuerte volumen en las caídas. ¿Conviene buscar una compra (LONG)?', visuals: [downTrend], fixed: true, opts: ['Sí, cayó mucho y está barato', 'No: tendencia y volumen (Prioridad 1) van en contra', 'Solo si la última vela es verde'], correct: 1, why: 'Comprar contra tendencia y volumen vendedor es intentar frenar un tren. La Prioridad 1 te protege de ese error común.' },
        { q: 'Una vela verde significa exactamente que…', opts: ['El precio cerró más arriba de donde abrió en ese periodo', 'La siguiente vela también será verde sí o sí', 'No hubo vendedores en ese minuto'], correct: 0, why: 'El color solo compara el cierre contra la apertura de esa vela.' },
        { q: '¿Qué confirma una tendencia alcista sana?', visuals: [upTrend], fixed: true, opts: ['Máximos y mínimos cada vez más altos', 'Que nunca aparezca una vela roja', 'Operar sin Stop Loss'], correct: 0, why: 'El mercado respira con retrocesos, pero mientras los mínimos y máximos sigan subiendo, la estructura es alcista.' }
      ]
    },
    {
      id: 'estructura', track: '2. Estrategia SMC / ICT', icon: '🏗️', time: '6 min',
      title: 'Estructura Institucional: BOS y CHoCH',
      desc: 'Cómo detectar si las instituciones siguen empujando o acaban de girar el mercado.',
      slides: [
        { title: 'BOS (Break of Structure): Continuación', visuals: [bosSpec], text: '<p><b>BOS</b> ocurre cuando el precio, yendo en tendencia alcista, <b>cierra con cuerpo por encima del último máximo</b>. Confirma que el dinero institucional sigue comprando.</p>' },
        { title: 'CHoCH (Change of Character): Alerta de Giro', visuals: [chochSpec], text: '<p><b>CHoCH</b> ocurre cuando el precio rompe y <b>cierra por debajo del último mínimo clave</b> que sostenía la subida. Es el primer aviso real de cambio de tendencia.</p><div class="tip warn">Regla clave: en Forbes Secrets solo cuenta si hay <b>cierre de cuerpo</b>. Si solo pasa la mecha, suele ser trampa de liquidez.</div>' }
      ],
      questions: [
        { q: 'En plena tendencia alcista, una vela cierra con fuerza sobre el máximo anterior. ¿Cómo lo marca la app?', opts: ['BOS (continuación de estructura)', 'CHoCH (cambio de tendencia)', 'Doble Techo'], correct: 0, why: 'Superar el máximo previo con cierre confirma que la tendencia vigente continúa: BOS.' },
        { q: 'Observa la línea naranja: el precio cae y cierra debajo del mínimo clave tras venir subiendo. ¿Qué evento es?', visuals: [chochSpec], fixed: true, opts: ['BOS alcista', 'CHoCH: cambio de carácter a posible bajista', 'Simple ruido sin importancia'], correct: 1, why: 'Quebrar el último piso válido de una tendencia alcista es un CHoCH: señal temprana de giro.' },
        { q: '¿Por qué exigimos cierre de vela y no solo mecha para validar un BOS o CHoCH?', opts: ['Porque las mechas suelen ser barridos de stops (falsas rupturas)', 'Por estética del gráfico', 'No hace falta cierre'], correct: 0, why: 'El cuerpo muestra dónde aceptó quedarse el dinero grande; la mecha suele cazar stops y devolverse.' }
      ]
    },
    {
      id: 'ob', track: '2. Estrategia SMC / ICT', icon: '🧱', time: '5 min',
      title: 'Order Block (OB): la huella de las ballenas',
      desc: 'Identifica el bloque exacto donde los bancos acumularon órdenes antes de despegar.',
      slides: [
        { title: '¿Cómo nace y se opera un Order Block?', visuals: [obLesson], text: '<p>Un <b>Order Block alcista</b> es la <b>última vela roja (bajista)</b> justo antes de un disparo fuerte que rompe estructura (BOS). Como las instituciones mueven millones, no alcanzan a llenar todo su pedido de una vez.</p><ul><li>Cuando el precio regresa suavemente al bloque (<b>mitigación</b>), activan el resto de sus compras.</li><li>Ahí buscamos nuestra entrada con un Stop Loss corto justo debajo del bloque.</li><li>Si una vela cierra completamente por debajo del bloque, queda <b>invalidado</b>.</li></ul>' }
      ],
      questions: [
        { q: '¿Cuál de las tres zonas marcadas corresponde al Order Block alcista?', visuals: [obQuiz], fixed: true, opts: ['A: la última vela roja antes del impulso explosivo', 'B: la punta máxima de la subida', 'C: el inicio lejano de la caída'], correct: 0, why: 'La zona A envuelve la última vela bajista previa al desplazamiento institucional que rompió al alza.' },
        { q: '¿Por qué esperamos a que el precio regrese al Order Block en vez de perseguir la vela verde arriba?', opts: ['Para entrar barato, con Stop Loss pequeño y alto ratio Riesgo/Beneficio', 'Porque arriba está prohibido comprar', 'Para operar contra la tendencia'], correct: 0, why: 'Perseguir velas verdes (FOMO) te deja con un Stop Loss enorme. Esperar el OB te alinea con el precio institucional.' },
        { q: '¿Cuándo deja de servir un Order Block alcista?', opts: ['Cuando el precio lo rompe y cierra por debajo de su mínimo', 'A los 5 minutos de crearse', 'Cuando cambia de color el volumen'], correct: 0, why: 'Un cierre limpio debajo del OB demuestra que las órdenes compradoras ya fueron absorbidas.' }
      ]
    },
    {
      id: 'fvg', track: '2. Estrategia SMC / ICT', icon: '🕳️', time: '4 min',
      title: 'Fair Value Gap (FVG): el imán de los desequilibrios',
      desc: 'Por qué los movimientos violentos dejan vacíos que el mercado vuelve a rellenar.',
      slides: [
        { title: 'El patrón de 3 velas del FVG', visuals: [fvgLesson], text: '<p>Cuando entra muchísimo dinero de golpe, se forma una vela gigante tan rápida que la <b>mecha superior de la vela 1</b> y la <b>mecha inferior de la vela 3</b> ni siquiera se tocan.</p><p>Ese espacio vacío se llama <b>Fair Value Gap (FVG)</b> o Imbalance. El algoritmo del mercado suele regresar como un imán a rellenar ese hueco antes de continuar la tendencia.</p><div class="tip ok">Cuando un <b>FVG coincide encima o pegado a un Order Block</b>, tienes una de las zonas de entrada más potentes de toda la app.</div>' }
      ],
      questions: [
        { q: '¿Qué letra señala correctamente el Fair Value Gap (FVG)?', visuals: [fvgQuiz], fixed: true, opts: ['A: el vacío entre la mecha de la vela 1 y la mecha de la vela 3', 'B: la última vela verde arriba', 'C: todo el cuerpo completo de la vela 2'], correct: 0, why: 'El FVG es únicamente la brecha que no fue negociada por las mechas de las velas 1 y 3.' },
        { q: '¿Qué función cumple un FVG alcista durante una tendencia alcista?', opts: ['Actúa como imán de retroceso y plataforma de rebote', 'Indica que el mercado se va a desplomar a cero', 'Obliga a cerrar todas las ganancias'], correct: 0, why: 'El precio corrige hasta reequilibrar ese vacío y suele retomar su impulso principal.' },
        { q: '¿Cuántas velas consecutivas se necesitan para medir un FVG?', opts: ['3 velas (mecha de la 1ª, impulso en la 2ª, mecha de la 3ª)', '1 sola vela', '20 velas iguales'], correct: 0, why: 'Siempre es una formación de 3 velas donde las mechas de los extremos dejan una brecha abierta.' }
      ]
    },
    {
      id: 'liq', track: '2. Estrategia SMC / ICT', icon: '🪤', time: '5 min',
      title: 'Liquidez y Trampas: deja de ser la carnada',
      desc: 'Descubre dónde ponen su Stop Loss los novatos y cómo los bancos barren esos niveles.',
      slides: [
        { title: 'Techos y pisos iguales = piscina de dinero', visuals: [sweepSpec], text: '<p>Cuando el precio toca dos o tres veces el mismo techo (<b>Equal Highs</b>), miles de traders minoristas colocan su Stop Loss justo encima. Para una institución, esos stops son <b>liquidez</b>.</p><p>¿Qué hace el algoritmo? Lanza un latigazo rápido por encima del techo (<b>Barrido de Liquidez / Liquidity Sweep</b>), activa todos esos stops y cierra de vuelta adentro para caer con fuerza.</p><div class="tip warn">Si ves dos techos perfectos, no pongas tu stop pegado ahí: espera el barrido primero.</div>' }
      ],
      questions: [
        { q: 'En la vela marcada del gráfico, ¿qué acaba de hacer el precio sobre los máximos iguales?', visuals: [sweepSpec], fixed: true, opts: ['Una ruptura alcista perfecta para comprar arriba', 'Un barrido de liquidez (mecha que caza stops y cierra adentro)', 'Un FVG alcista'], correct: 1, why: 'Sacó una mecha larga sobre los máximos iguales para tomar liquidez y cerró abajo, iniciando la caída.' },
        { q: '¿Dónde suele acumularse la mayor liquidez en el gráfico?', opts: ['Justo encima de máximos iguales y debajo de mínimos iguales', 'En cualquier vela sin mechas', 'Solo cuando el mercado está cerrado'], correct: 0, why: 'Son niveles obvios donde la mayoría esconde sus órdenes de Stop Loss y órdenes breakout.' },
        { q: 'En la jerarquía de Forbes Secrets, ¿basta ver una mecha larga para abrir operación a ciegas?', opts: ['No, debe alinearse con estructura, POI y contexto (P1 + P2)', 'Sí, cualquier mecha es dinero seguro', 'Solo los domingos'], correct: 0, why: 'El barrido de liquidez es una pieza del rompecabezas que se valida con tendencia y cierre estructural.' }
      ]
    },
    {
      id: 'pd', track: '2. Estrategia SMC / ICT', icon: '⏰', time: '6 min',
      title: 'Premium / Descuento y Killzones ICT',
      desc: 'Compra barato, vende caro y opera únicamente en las horas donde operan los bancos.',
      slides: [
        { title: 'Zonas Premium (Caro) y Descuento (Barato)', visuals: [pdSpec], text: '<p>Trazamos el rango del impulso actual y marcamos la mitad exacta (<b>Equilibrio 50%</b>):</p><ul><li><b>Descuento (debajo del 50%):</b> zona barata. Aquí buscamos <b>COMPRAS (LONG)</b> en tendencia alcista.</li><li><b>Premium (encima del 50%):</b> zona cara. Aquí buscamos <b>VENTAS (SHORT)</b> en tendencia bajista.</li></ul>' },
        { title: 'Killzones: el reloj del dinero inteligente', visuals: [{ type: 'timeline' }], text: '<p>El mercado cripto abre 24/7, pero el volumen institucional explota en las aperturas financieras de <b>Londres</b> y <b>Nueva York</b> (las famosas <b>Killzones</b>).</p><div class="tip">La terminal convierte automáticamente los horarios a <b>hora de Chile</b> y te muestra arriba si estás o no dentro de una Killzone activa.</div>' }
      ],
      questions: [
        { q: 'Mirando el gráfico dividido al 50%, ¿en qué zona se encuentra el precio actual?', visuals: [pdSpec], fixed: true, opts: ['En Descuento (zona barata, ideal si buscamos compras)', 'En Premium (zona cara)', 'Por encima del máximo histórico'], correct: 0, why: 'Está en la mitad inferior verde (bajo el 50% de equilibrio), es decir, en Descuento.' },
        { q: 'Si la tendencia macro es bajista, ¿en qué mitad del rango buscamos vender (SHORT)?', opts: ['En zona Premium (mitad superior cara)', 'En el fondo del Descuento', 'En cualquier parte sin mirar el rango'], correct: 0, why: 'Vender caro en zona Premium maximiza el recorrido hasta el objetivo y reduce el riesgo.' },
        { q: '¿Qué ventaja te da operar durante una Killzone (Londres o NY Open)?', opts: ['Entra el mayor volumen institucional y las rupturas son más limpias', 'Las comisiones desaparecen', 'No existen velas rojas en ese horario'], correct: 0, why: 'En las Killzones participan fondos y bancos reales, evitando el rango lento y errático de horas muertas.' }
      ]
    },
    {
      id: 'velas', track: '3. Patrones de Velas y Chartismo (NUEVO)', icon: '🕯️', time: '6 min', isNew: true,
      title: 'Patrones de Velas Japonesas: el gatillo visual',
      desc: 'Envolventes, Pin Bars, Estrella de la Mañana y Pinzas que la app detecta para sumar confianza.',
      slides: [
        { title: 'Envolvente (Engulfing) y Pin Bar (Martillo)', visuals: [engulfSpec, pinBarSpec], text: '<p>Cuando el precio llega a un Order Block o FVG, buscamos que las velas nos confirmen que los compradores despertaron:</p><ul><li><b>Envolvente Alcista (Engulfing):</b> una vela verde con cuerpo grande que "se traga" por completo el cuerpo de la vela roja anterior.</li><li><b>Pin Bar (Martillo / Estrella Fugaz):</b> cuerpo pequeño en un extremo y una <b>mecha larguísima</b> (más del doble del cuerpo) que muestra un rechazo violento del nivel.</li></ul>' },
        { title: 'Estrella de la Mañana/Tarde y Pinzas (Tweezers)', visuals: [starTweezerSpec], text: '<ul><li><b>Estrella de la Mañana (3 velas):</b> vela roja fuerte + vela pequeña de freno + vela verde potente que recupera más de la mitad de la primera.</li><li><b>Pinzas de Piso o Techo (Tweezers):</b> dos velas seguidas cuyas mechas frenan exactamente en el mismo centavo, probando que hay un muro defendiendo ese precio.</li></ul><div class="tip warn"><b>Regla de Oro en Forbes Secrets:</b> Los patrones de vela son <b>Prioridad 3 (+1 a +2 pts de bonus)</b>. Dentro de un OB o ORB valen oro; solos en mitad de la nada son ruido.</div>' }
      ],
      questions: [
        { q: 'Observa la vela marcada con ★ tocando el Order Block. ¿Qué patrón de vela es?', visuals: [candleQuizSpec], fixed: true, opts: ['Pin Bar Alcista (mecha inferior larga de rechazo y cierre arriba)', 'Envolvente Bajista', 'Doble Techo'], correct: 0, why: 'Dejó una mecha inferior muy larga tras tocar el Order Block y cerró con cuerpo pequeño arriba: clásica Pin Bar alcista.' },
        { q: '¿Cómo se forma una Envolvente Alcista (Bullish Engulfing)?', visuals: [engulfSpec], fixed: true, opts: ['Una vela verde cuyo cuerpo cubre y supera todo el cuerpo de la vela roja previa', 'Tres velas rojas seguidas sin mechas', 'Una vela diminuta dentro de otra mayor'], correct: 0, why: 'El cuerpo comprador envuelve por completo al cuerpo vendedor previo, demostrando cambio inmediato de fuerza.' },
        { q: 'En el motor real de tu app (patterns.js), ¿cómo se usan los patrones de vela?', opts: ['Como confluencia secundaria (P3) que suma puntos a una señal SMC u ORB válida', 'Disparan compras automáticas aunque la tendencia macro sea bajista', 'Reemplazan el uso de Stop Loss'], correct: 0, why: 'Exacto: suman confianza (P3) cuando ocurren en un nivel institucional alineado, pero jamás anulan a P1 ni P2.' }
      ]
    },
    {
      id: 'chartismo', track: '3. Patrones de Velas y Chartismo (NUEVO)', icon: '📐', time: '7 min', isNew: true,
      title: 'Chartismo Clásico: Doble Piso, HCH y Cuñas',
      desc: 'Domina las figuras geométricas clásicas que el algoritmo combina con Smart Money.',
      slides: [
        { title: 'Doble Piso ("W") y Doble Techo ("M")', visuals: [doubleBottomSpec], text: '<p>El <b>Doble Piso</b> parece una letra <b>W</b>: el precio cae a un soporte, rebota creando un pico central (<b>Línea de Cuello / Neckline</b>), vuelve a caer al mismo piso sin poder romperlo y despega.</p><p>La figura se confirma de verdad cuando el precio <b>rompe la Línea de Cuello</b>. El Doble Techo es lo opuesto (forma de <b>M</b> bajista).</p>' },
        { title: 'Hombro-Cabeza-Hombro (HCH) y Cuñas', visuals: [hchSpec, wedgeSpec], text: '<ul><li><b>HCH Bajista:</b> tres picos donde el central (<b>Cabeza</b>) es más alto que los dos laterales (<b>Hombros</b>). Al quebrar el cuello (Neckline), confirma agotamiento comprador. El <b>HCH Invertido</b> hace lo mismo al revés para subir.</li><li><b>Cuña Alcista (Falling Wedge):</b> el precio baja encerrado en un embudo cada vez más estrecho; los vendedores se agotan y rompe con fuerza hacia arriba.</li></ul><div class="tip ok">En el panel de diagnóstico verás etiquetas como <b>Chartismo: Doble Piso</b> o <b>Chartismo: Cuña Alcista</b> cuando confluyen con tu señal.</div>' }
      ],
      questions: [
        { q: 'En la figura de Hombro-Cabeza-Hombro (HCH) del gráfico, ¿cuándo se activa el quiebre bajista?', visuals: [hchSpec], fixed: true, opts: ['Cuando tras el hombro derecho el precio rompe la Línea de Cuello (Neckline)', 'En cuanto sube el primer hombro izquierdo', 'Antes de que exista la cabeza'], correct: 0, why: 'El fallo del hombro derecho seguido por la ruptura del Neckline confirma que los compradores perdieron el soporte.' },
        { q: '¿Qué indica una Cuña Descendente (Falling Wedge) donde el precio se comprime hacia abajo en forma de cono?', visuals: [wedgeSpec], fixed: true, opts: ['Agotamiento vendedor (compresión alcista lista para romper arriba)', 'Que la caída acelerará eternamente', 'Que no hay mercado abierto'], correct: 0, why: 'Cada caída avanza menos distancia que la anterior (pérdida de momento vendedor), preparando una ruptura alcista.' },
        { q: '¿Qué letra dibuja un Doble Piso alcista en el gráfico?', visuals: [doubleBottomSpec], fixed: true, opts: ['Una "W" con dos mínimos similares y ruptura del cuello central', 'Una línea recta vertical', 'Un círculo cerrado'], correct: 0, why: 'Dos pisos defendidos al mismo nivel separados por un máximo intermedio (Neckline) dibujan una W.' }
      ]
    },
    {
      id: 'orb1', track: '4. Estrategia ORB (15m ▸ 5m ▸ 1m)', icon: '🌅', time: '5 min',
      title: 'ORB Paso 1: El Rango de Apertura en 15m',
      desc: 'Cómo una sola vela de 15 minutos en la apertura de Wall Street traza el mapa del día.',
      slides: [
        { title: 'ORB High y ORB Low', visuals: [orbLesson], text: '<p><b>ORB</b> significa <i>Opening Range Breakout</i>. Apenas abre la bolsa de Nueva York, esperamos que cierre la <b>primera vela de 15 minutos</b> y trazamos dos líneas clave:</p><ul><li><b style="color:#00e5ff">ORB High (Cian):</b> el máximo de esa primera vela de 15m.</li><li><b style="color:#ff4081">ORB Low (Rosa):</b> el mínimo de esa primera vela de 15m.</li></ul><p>Mientras el precio esté encerrado adentro, <b>no hacemos nada</b>. Esperamos la fuga.</p>' },
        { title: 'Horario exacto automático', visuals: [{ type: 'timeline' }], text: '<p>Wall Street abre a las <b>09:30 AM NY</b> (que corresponde a las <b>11:30 AM en horario de verano de Chile</b>, o 10:30 AM en invierno según DST).</p><div class="tip">No necesitas hacer cálculos mentales: el motor ORB de la terminal detecta el horario automáticamente y dibuja la caja del día.</div>' }
      ],
      questions: [
        { q: 'Mirando la vela de apertura de 15m, ¿cuál línea representa el ORB High?', visuals: [orbQuiz], fixed: true, opts: ['A (abajo)', 'B (el máximo total de la vela de apertura)', 'C (la mitad)'], correct: 1, why: 'ORB High es la punta superior (máximo, B) y ORB Low es la punta inferior (mínimo, A) de la vela de 15m.' },
        { q: 'En horario de verano chileno, ¿a qué hora arranca la vela de 15m que forma el ORB?', opts: ['08:00 AM', '11:30 AM Chile (09:30 AM Nueva York)', '06:00 PM'], correct: 1, why: '09:30 NY equivale a las 11:30 AM en Chile durante nuestro horario de verano.' },
        { q: 'Mientras el precio rebota indeciso DENTRO del ORB High y ORB Low, ¿qué hace un trader disciplinado?', opts: ['Espera con paciencia a que salga y confirme ruptura', 'Abre compras y ventas al azar cada minuto', 'Apaga el Stop Loss'], correct: 0, why: 'Dentro del rango inicial hay equilibrio y ruido; la ventaja estadística aparece cuando rompe uno de los bordes.' }
      ]
    },
    {
      id: 'orb2', track: '4. Estrategia ORB (15m ▸ 5m ▸ 1m)', icon: '⚡', time: '5 min',
      title: 'ORB Paso 2: Confirmación Real en 5 Minutos',
      desc: 'Filtra los falsos pinchazos exigiendo cierre con cuerpo firme en 5m.',
      slides: [
        { title: 'Toque con mecha vs. Ruptura confirmada', visuals: [orbWick, orbConfirm], text: '<p>Una vez fijado el rango en 15m, bajamos la lupa a <b>5 minutos</b>:</p><ul><li><b>Escenario A (Falso):</b> la vela asoma la mecha sobre el ORB High pero cierra de vuelta adentro. La app lo etiqueta como <i>"Toque sin cierre"</i> y NO dispara entrada.</li><li><b>Escenario B (Válido):</b> una vela de 5m <b>cierra afuera con cuerpo firme</b> (o dos cierres seguidos afuera). ¡Tenemos dirección confirmada!</li></ul>' }
      ],
      questions: [
        { q: 'Compara ambos gráficos de 5m. ¿En cuál está confirmada la ruptura alcista del ORB?', visuals: [orbWick, orbConfirm], fixed: true, opts: ['Escenario A (mecha larga que cierra adentro)', 'Escenario B (cierre de cuerpo limpio sobre ORB High)', 'En ambos por igual'], correct: 1, why: 'Solo el Escenario B cerró con cuerpo sólido por encima del ORB High, demostrando intención real.' },
        { q: 'Si en el gráfico oficial ves el aviso "Toque sin cierre" sobre el ORB Low, ¿qué significa?', opts: ['Que solo lo pinchó con mecha y aún NO hay ruptura confirmada', 'Que debes vender todo tu capital ya', 'Que hubo un error de conexión'], correct: 0, why: 'La app te avisa que hubo un testeo con mecha para que estés atento, pero te frena de entrar prematuramente.' },
        { q: '¿En qué temporalidad se valida la ruptura del rango ORB en esta metodología?', opts: ['En 5 minutos (después de marcar el rango en 15m)', 'En velas de 1 mes', 'Sin mirar el cierre de la vela'], correct: 0, why: '15m traza las fronteras del campo y 5m confirma quién ganó la ruptura.' }
      ]
    },
    {
      id: 'orb3', track: '4. Estrategia ORB (15m ▸ 5m ▸ 1m)', icon: '🎯', time: '6 min',
      title: 'ORB Paso 3: Gatillo de Precisión en 1m y Riesgo',
      desc: 'Afina el disparo al milímetro con retest en 1 minuto y protege tu capital.',
      slides: [
        { title: 'Entrada quirúrgica en 1 minuto', visuals: [orb1mLesson], text: '<p>Ya tenemos rango 15m y ruptura confirmada en 5m. Ahora bajamos a <b>1 minuto</b> exclusivamente a favor de esa ruptura buscando:</p><ul><li><b>Retest al borde:</b> el precio regresa a besar el ORB High recién roto (ahora actúa como piso) y saca una vela verde firme.</li><li><b>Stop Loss:</b> protegido justo debajo del mínimo del retest.</li><li><b>Take Profit:</b> proyectado con extensión del rango asegurando un <b>R:R mínimo de 1:1.2 o superior</b> (ej. 1:2 o 1:3).</li></ul><div class="tip ok">Fórmula completa de memoria: <b>15m Rango ▸ 5m Ruptura ▸ 1m Gatillo</b>.</div>' }
      ],
      questions: [
        { q: 'En esta compra tras el retest en 1m, ¿cuál línea es la ubicación técnica correcta del Stop Loss?', visuals: [orb1mQuiz], fixed: true, opts: ['A (arriba del precio de entrada)', 'B (justo debajo del mínimo del retest / ORB High)', 'C (lejísimos, arriesgando 5 veces más de lo que ganarías)'], correct: 1, why: 'El nivel B protege tu operación justo donde el retest fallaría, manteniendo una pérdida pequeña si el mercado se da vuelta.' },
        { q: '¿Cuál es la secuencia multi-temporal exacta del motor ORB de la aplicación?', opts: ['15m define rango ▸ 5m confirma cierre afuera ▸ 1m afina entrada', '1m define rango ▸ 15m entra ▸ 5m cierra', 'Operar cualquier temporalidad al azar'], correct: 0, why: 'Esa cascada 15m ▸ 5m ▸ 1m filtra el ruido de 1m pero aprovecha su precisión quirúrgica para el Stop Loss.' },
        { q: '¿Qué significa que una tarjeta de señal marque R:R 1:2.5?', opts: ['Que si arriesgas $10 en el Stop Loss, tu objetivo de ganancia (TP) es $25', 'Que vas a perder 2.5 veces seguidas', 'Que debes usar apalancamiento x250'], correct: 0, why: 'Con un R:R de 1:2.5 ganas 2.5 veces lo que arriesgas; incluso acertando la mitad de tus trades sales muy rentable.' }
      ]
    },
    {
      id: 'jerarquia', track: '5. Dominar la Terminal Oficial', icon: '🥇', time: '6 min',
      title: 'Ranking P1 ▸ P2 ▸ P3 y Escudo Macroeconómico',
      desc: 'Cómo leer las tarjetas reales del panel para operar como un profesional en el gráfico de 1.000 velas.',
      slides: [
        { title: 'El cerebro de la app: P1 ▸ P2 ▸ P3', visuals: [], text: '<p>Para que nunca tengas dudas frente al gráfico en vivo, cada señal recomendada te muestra su radiografía en 3 filas:</p><ul><li><b>🥇 P1 MACRO (El Juez):</b> Tendencia de 1.000 velas + 4H/1D + Volumen predominante. Te dice si vas <b>A FAVOR</b> o <b>EN CONTRA</b>.</li><li><b>🥈 P2 SEÑAL (El Motor):</b> ¿Qué disparó la oportunidad? Puede ser <b>SMC/ICT</b> (OB + FVG + Estructura) u <b>ORB 15m▸5m▸1m</b>.</li><li><b>🥉 P3 SECUNDARIAS (El Turbo):</b> Patrones de vela (Pin Bar, Envolvente), Chartismo (Doble Piso, HCH, Cuña), Killzone activa o coincidencia SMC+ORB.</li></ul>' },
        { title: 'Filtro Estricto y Noticias Macro (3 Estrellas)', visuals: [p1Spec], text: '<p> Dos protecciones vitales que verás en el dashboard:</p><ul><li><b>Señal EN CONTRA P1:</b> si el ORB rompe al alza pero las 1.000 velas son bajistas, se dibuja en el gráfico con advertencia, pero el filtro estricto evita alertarte en falso.</li><li><b>⚠️ Banner Rojo Macroeconómico y Factibilidad (✅ ENTRAR / ⛔ NO ENTRAR):</b> si hay noticias graves de EE.UU. (IPC, FED, NFP) o el precio ya se escapó casi al Take Profit, la tarjeta te dirá <b>⛔ NO ENTRAR</b>. ¡Hazle caso!</li></ul>' }
      ],
      questions: [
        { q: 'En una tarjeta de señal ves: Confianza HIGH, P1 Macro Alineado, pero abajo aparece en rojo "⛔ NO ENTRAR — Precio muy cerca del TP". ¿Qué haces?', opts: ['No entro: el movimiento ya ocurrió y entrar tarde arruina mi Riesgo/Beneficio', 'Entro igual rápido antes de que toque el TP', 'Muevo el Stop Loss al doble de distancia'], correct: 0, why: 'El medidor de Factibilidad en tiempo real te salva del FOMO cuando llegaste tarde a una buena señal.' },
        { q: '¿Qué pasa cuando el ORB rompe hacia arriba pero la tendencia macro de 1.000 velas y el volumen son bajistas?', visuals: [p1Spec], fixed: true, opts: ['Queda etiquetado EN CONTRA P1 y el filtro estricto bloquea alertas automáticas de compra', 'Se borra todo el gráfico', 'Cambia la tendencia de 1D automáticamente'], correct: 0, why: 'Transparencia total: ves el nivel técnico en el gráfico, pero sabes que tiene el flujo macro en contra.' },
        { q: 'Si arriba del gráfico aparece la franja roja "⚠️ ATENCIÓN: Noticias de alto impacto (3 estrellas)", ¿cuál es la conducta profesional?', opts: ['Evitar abrir operaciones durante la noticia porque los latigazos barren stops en ambos sentidos', 'Operar con el triple de dinero para aprovechar la suerte', 'Ignorar el aviso'], correct: 0, why: 'En noticias de 3 estrellas (FED, IPC) la liquidez se retira segundos antes y el spread salta; proteger capital también es ganar.' }
      ]
    }
  ];

  // ============================================================
  // LABORATORIO 1: Desafío "Caza en el Gráfico" (Clic directo en zonas del gráfico SVG)
  // ============================================================
  const clickChallenges = [
    {
      id: 'c_ob',
      badge: 'SMC / ICT',
      title: '1/6 · Encuentra el Order Block Alcista',
      prompt: 'Haz clic directamente en el gráfico sobre el <b>Order Block Alcista</b> donde las instituciones dejaron órdenes de compra antes del gran impulso.',
      spec: {
        candles: [[110, 108, 110.4, 107.6], [108, 106, 108.2, 105.6], [106, 104.5, 106.3, 104.1], [104.5, 105.2, 105.6, 104.2], [105.2, 102.4, 105.4, 102.0], [102.4, 107.2, 107.6, 102.2], [107.2, 111.4, 111.8, 107.0], [111.4, 113.2, 113.6, 111.0]],
        hlines: [{ y: 108.2, from: 1, to: 6, color: BL, dash: true, label: 'BOS ↑' }]
      },
      targets: [
        { from: 0, to: 2, top: 110.4, bottom: 105.6, tag: 'Zona 1', ok: false },
        { from: 4, to: 7, top: 105.4, bottom: 102.0, tag: 'Zona 2', ok: true },
        { from: 6, to: 7, top: 113.6, bottom: 110.5, tag: 'Zona 3', ok: false }
      ],
      whyOk: '¡Ojo clínico! La Zona 2 cubre la última vela roja previa al desplazamiento explosivo que causó el BOS. Cuando el precio retroceda ahí, será nuestra zona de compra.',
      whyBad: 'Fíjate bien: el Order Block alcista nunca está arriba en la punta verde ni al inicio lejano de la caída; es la última vela roja (Zona 2) justo antes del despegue.'
    },
    {
      id: 'c_fvg',
      badge: 'SMC / ICT',
      title: '2/6 · Toca el Fair Value Gap (FVG)',
      prompt: 'El impulso alcista dejó un desequilibrio abierto. Haz clic sobre el <b>hueco exacto del Fair Value Gap (FVG)</b> que actúa como imán.',
      spec: {
        candles: [[100, 101.2, 101.6, 99.6], [101.2, 107.8, 108.2, 101.0], [107.8, 109.2, 109.6, 104.2], [109.2, 110.5, 111.0, 108.6]]
      },
      targets: [
        { from: 0, to: 3, top: 101.6, bottom: 99.6, tag: 'Zona A', ok: false },
        { from: 0, to: 3, top: 104.2, bottom: 101.6, tag: 'Zona B', ok: true },
        { from: 1, to: 3, top: 109.6, bottom: 107.5, tag: 'Zona C', ok: false }
      ],
      whyOk: '¡Exacto! Entre la mecha superior de la vela 1 (101.6) y la mecha inferior de la vela 3 (104.2) quedó un vacío sin negociar: ese es el FVG.',
      whyBad: 'Recuerda la regla de las 3 velas: mira hasta dónde llegó la mecha superior de la 1ª vela y la mecha inferior de la 3ª vela. El hueco vacío del medio (Zona B) es el FVG.'
    },
    {
      id: 'c_sweep',
      badge: 'Liquidez ICT',
      title: '3/6 · Detecta el Barrido de Liquidez (Trampa)',
      prompt: 'Había techos iguales llenos de Stop Loss y el algoritmo tendió una trampa antes de caer. Haz clic sobre la <b>vela que ejecutó el Barrido de Liquidez</b>.',
      spec: {
        candles: [[101, 104, 104.4, 100.6], [104, 102, 104.1, 101.5], [102, 104.2, 104.5, 101.8], [104.2, 102.5, 104.3, 102.1], [102.5, 103.1, 107.2, 102.3], [103.1, 100.2, 103.4, 99.8], [100.2, 98.0, 100.5, 97.6]],
        hlines: [{ y: 104.5, from: 0, to: 4, color: '#ffd600', dash: true, label: 'Equal Highs (Liquidez)' }]
      },
      targets: [
        { from: 0, to: 2, top: 104.8, bottom: 100.6, tag: 'Velas 1-3', ok: false },
        { from: 4, to: 4, top: 107.4, bottom: 102.0, tag: 'Vela 5', ok: true },
        { from: 6, to: 6, top: 100.8, bottom: 97.5, tag: 'Vela 7', ok: false }
      ],
      whyOk: '¡Bien visto! La Vela 5 lanzó un mechazo hasta 107.2 barriendo todos los stops sobre los techos iguales y cerró de vuelta en 103.1 debajo de la línea.',
      whyBad: 'Busca la vela cuya mecha perforó la línea amarilla de Equal Highs para cazar stops pero cuyo cuerpo cerró de vuelta adentro (Vela 5).'
    },
    {
      id: 'c_orb_sl',
      badge: 'Estrategia ORB',
      title: '4/6 · Ubica el Stop Loss técnico en ORB 1m',
      prompt: 'Ruptura de 5m lista y retest alcista confirmado en la vela blanca de 1m (Compra en 105.3). Haz clic en la <b>franja correcta donde debes colocar tu Stop Loss</b>.',
      spec: {
        candles: [[103.8, 104.8, 105, 103.7], [104.8, 105.8, 106, 104.7], [105.8, 105.1, 105.9, 104.6], [105.1, 104.4, 105.2, 104.1], [104.4, 104.2, 104.6, 104.0], [104.2, 105.3, 105.5, 104.1]],
        hlines: [
          { y: 104.0, color: CY, label: 'ORB High (104.0)' },
          { y: 105.3, from: 5, color: '#fff', dash: true, label: 'Entrada LONG' }
        ],
        marks: [{ i: 4, text: 'Retest', pos: 'below', color: '#ffd54f' }, { i: 5, text: 'Entrada ↑', color: GR }]
      },
      targets: [
        { from: 3, to: 5, top: 106.8, bottom: 105.6, tag: 'Nivel Alto (106.2)', ok: false },
        { from: 3, to: 5, top: 103.9, bottom: 102.9, tag: 'Bajo el Retest (103.5)', ok: true },
        { from: 0, to: 5, top: 100.5, bottom: 99.0, tag: 'Muy Lejos (99.5)', ok: false }
      ],
      whyOk: '¡Gestión impecable! Justo bajo el mínimo del retest y del ORB High (103.5): si el precio cae ahí la idea ya no sirve, y tu riesgo queda súper acotado para lograr un gran R:R.',
      whyBad: 'En una compra (LONG), el Stop Loss jamás puede ir arriba de la entrada, ni tampoco lejísimos en 99.5 destruyendo tu R:R. Va justo bajo el mínimo del retest (103.5).'
    },
    {
      id: 'c_pinbar',
      badge: 'Patrones de Vela',
      title: '5/6 · Identifica la Pin Bar de Confirmación (P3)',
      prompt: 'El precio acaba de tocar una zona institucional de soporte. Haz clic sobre la <b>Pin Bar Alcista (Martillo)</b> que confirma rechazo comprador.',
      spec: {
        candles: [[109, 107, 109.3, 106.8], [107, 105.2, 107.4, 105.0], [105.2, 103.8, 105.5, 103.5], [103.8, 104.4, 104.6, 100.2], [104.4, 106.8, 107.1, 104.2]],
        zones: [{ from: 0, to: 4, top: 103.0, bottom: 100.5, color: GR, label: 'POI Institucional' }]
      },
      targets: [
        { from: 1, to: 2, top: 107.5, bottom: 103.4, tag: 'Opción A', ok: false },
        { from: 3, to: 3, top: 104.8, bottom: 100.0, tag: 'Opción B', ok: true },
        { from: 4, to: 4, top: 107.3, bottom: 104.1, tag: 'Opción C', ok: false }
      ],
      whyOk: '¡Perfecto! La Opción B entró a mitigar el POI verde, dejó una mecha inferior larguísima de rechazo comprador y cerró arriba: suma +2 puntos de confluencia P3.',
      whyBad: 'Una Pin Bar alcista tiene un cuerpo pequeño arriba y una mecha inferior muy larga que rechaza el soporte institucional (Opción B).'
    },
    {
      id: 'c_neck',
      badge: 'Chartismo',
      title: '6/6 · Ruptura de Línea de Cuello en Doble Piso',
      prompt: 'Se formó una figura clásica de <b>Doble Piso ("W")</b>. Haz clic sobre la zona donde se produce la <b>ruptura de la Línea de Cuello (Neckline)</b>.',
      spec: {
        candles: [
          [109, 105, 109.3, 104.7], [105, 101.2, 105.3, 100.8], [101.2, 104.8, 105.1, 101.0],
          [104.8, 106.8, 107.2, 104.5], [106.8, 103.2, 107.0, 103.0], [103.2, 101.4, 103.5, 100.9],
          [101.4, 105.5, 105.8, 101.2], [105.5, 108.9, 109.2, 105.2]
        ],
        hlines: [{ y: 107.2, from: 2, to: 7, color: CY, dash: true, label: 'Neckline' }],
        paths: [{ points: [[0, 109], [1, 100.8], [3, 107.2], [5, 100.9], [7, 108.9]], color: '#ffd54f', width: 1.5, dash: true }]
      },
      targets: [
        { from: 1, to: 2, top: 103.0, bottom: 100.4, tag: 'Piso 1', ok: false },
        { from: 3, to: 4, top: 107.5, bottom: 104.5, tag: 'Pico Central', ok: false },
        { from: 7, to: 7, top: 109.5, bottom: 106.5, tag: 'Vela de Quiebre', ok: true }
      ],
      whyOk: '¡Excelente! Esa última vela rompe con cuerpo sólido la Línea de Cuello (107.2), validando la W completa del Doble Piso.',
      whyBad: 'Los dos pisos y el pico central arman la estructura de la W, pero la confirmación de ruptura del Neckline ocurre en la última vela que cierra sobre 107.2.'
    }
  ];

  // ============================================================
  // LABORATORIO 2: Simulador "Vela a Vela" (Replay sin riesgo financiero)
  // ============================================================
  const simScenarios = [
    {
      id: 'sim_smc_long',
      badge: 'SMC + Pin Bar',
      title: 'Misión 1: Mitigación de Order Block en BTC',
      context: 'P1 Macro: ALCISTA (1.000 velas + 4H/1D alcistas) · Sesión: NY Open Killzone',
      brief: 'Avanza vela por vela. Hubo un BOS alcista y quedó un Order Block + FVG abajo en zona de Descuento. ¡No entres por FOMO arriba! Espera que el precio baje al bloque y dé vela de rechazo.',
      startIdx: 6,
      decisionWindow: [9, 10], // Índices ideales para disparar LONG
      idealAction: 'long',
      slOffset: -2.2,
      tpOffset: 5.5,
      candles: [
        [100, 101.5, 102, 99.6], [101.5, 100.4, 101.8, 100.0], // 0,1
        [100.4, 99.0, 100.7, 98.6], // 2: Última vela roja = Order Block [98.6 - 100.7]
        [99.0, 103.8, 104.2, 98.9], // 3: Gran impulso BOS
        [103.8, 106.5, 107.0, 102.6], // 4: Continúa impulso (deja FVG 100.7 - 102.6)
        [106.5, 107.8, 108.2, 106.1], // 5: Techo swing
        [107.8, 105.6, 108.0, 105.2], // 6: Empieza retroceso (Inicio visible)
        [105.6, 103.4, 105.9, 103.1], // 7: Sigue bajando hacia descuento
        [103.4, 101.2, 103.6, 100.9], // 8: Entra al FVG pero aún vela roja sin freno
        [101.2, 101.9, 102.2, 99.1],  // 9: Toca OB + Pin Bar alcista de rechazo! (GATILLO IDEAL 1)
        [101.9, 104.2, 104.5, 101.6], // 10: Envolvente alcista saliendo del OB! (GATILLO IDEAL 2)
        [104.2, 106.4, 106.8, 103.9], // 11
        [106.4, 108.6, 109.0, 106.1], // 12: Rompe máximo previo -> TP alcanzado
        [108.6, 110.2, 110.6, 108.3]  // 13
      ],
      zones: [
        { from: 2, to: 11, top: 100.7, bottom: 98.6, color: GR, label: 'Order Block Alcista' },
        { from: 2, to: 9, top: 102.6, bottom: 100.7, color: '#ce93d8', label: 'FVG' }
      ],
      hlines: [{ y: 102.0, from: 0, to: 13, color: BL, dash: true, label: 'BOS Previo' }],
      hints: {
        6: 'El precio está caro arriba (Premium) tras el impulso. Paciencia: avanza otra vela.',
        7: 'Retrocediendo hacia el equilibrio (50%). Todavía no toca nuestra zona institucional.',
        8: 'Acaba de rozar el FVG, pero es una vela roja fuerte sin rechazo aún. Espera confirmación.',
        9: '🔥 ¡ATENCIÓN! Tocó el Order Block y cerró con una Pin Bar de mecha larga. ¿Qué haces?',
        10: '🔥 ¡Confirmación extra! Vela verde envolvente saliendo del OB. Última buena oportunidad de LONG.',
        11: 'El tren ya arrancó fuerte hacia el máximo; entrar aquí arriba empeora mucho tu Stop Loss.'
      }
    },
    {
      id: 'sim_orb_long',
      badge: 'ORB 15m▸5m▸1m',
      title: 'Misión 2: Apertura NY — Evita la Trampa de Mecha',
      context: 'P1 Macro: ALCISTA · 11:45 AM Chile (Rango ORB 15m ya fijado: 100.0 – 104.0)',
      brief: 'Estás viendo velas de 5m/1m tras cerrarse el rango ORB. Cuidado con los toques falsos de mecha; espera cierre firme afuera + retest para disparar LONG.',
      startIdx: 3,
      decisionWindow: [7, 8],
      idealAction: 'long',
      slOffset: -1.8,
      tpOffset: 4.5,
      candles: [
        [101.0, 102.5, 104.0, 100.0], // 0: Referencia rango ORB
        [102.5, 101.8, 103.0, 101.2], // 1: Dentro del rango
        [101.8, 103.4, 103.7, 101.6], // 2: Acercándose al ORB High
        [103.4, 103.1, 105.1, 102.9], // 3: TRAMPA! Mecha hasta 105.1 pero cierra en 103.1 (adentro)
        [103.1, 102.4, 103.3, 102.1], // 4: Sigue adentro
        [102.4, 105.4, 105.7, 102.3], // 5: RUPTURA REAL! Cierra con cuerpo firme afuera (105.4)
        [105.4, 104.3, 105.5, 104.0], // 6: Retroceso suave haciendo retest exacto al ORB High (104.0)
        [104.3, 105.6, 105.9, 104.1], // 7: Rebote firme desde el retest! (GATILLO IDEAL 1)
        [105.6, 106.5, 106.8, 105.4], // 8: Continuación limpia (GATILLO IDEAL 2)
        [106.5, 108.4, 108.7, 106.3], // 9
        [108.4, 110.4, 110.8, 108.1]  // 10: TP alcanzado!
      ],
      zones: [],
      hlines: [
        { y: 104.0, from: 0, to: 10, color: CY, label: 'ORB High (104)' },
        { y: 100.0, from: 0, to: 10, color: PK, label: 'ORB Low (100)' }
      ],
      hints: {
        3: '⚠️ La mecha superó 104.0 pero el cuerpo cerró adentro (103.1). En la app esto es "Toque sin cierre".',
        4: 'Ves cómo salvaste tu dinero: tras el falso mechazo retrocedió dentro del rango.',
        5: '✅ ¡Ahora sí! Cierre sólido en 105.4 por encima del ORB High. Veamos el retest en la siguiente vela.',
        6: 'El precio regresa con calma a besar los 104.0 (antiguo techo, ahora piso). Espera la vela de rebote.',
        7: '🎯 ¡GATILLO 1M CONFIRMADO! Rebotó en el ORB High con vela verde firme. Momento ideal para LONG.',
        8: 'Todavía a buen precio tras confirmar el retest alcista.'
      }
    },
    {
      id: 'sim_trap_short',
      badge: 'SMC + HCH / Sweep',
      title: 'Misión 3: Barrido de Liquidez + Giro Bajista (SHORT)',
      context: 'P1 Macro: BAJISTA (4H y 1D bajistas, volumen vendedor) · Zona Premium (Caro)',
      brief: 'La tendencia mayor es BAJISTA. El precio subió a zona cara (Premium) formando techos iguales. Espera el barrido de liquidez + quiebre bajista (CHoCH) antes de vender (SHORT).',
      startIdx: 4,
      decisionWindow: [7, 8],
      idealAction: 'short',
      slOffset: 2.2,
      tpOffset: -5.4,
      candles: [
        [106, 109.5, 110.0, 105.8], // 0: Techo 1
        [109.5, 107.2, 109.7, 107.0], // 1: Mínimo clave = 107.0
        [107.2, 109.8, 110.1, 107.1], // 2: Techo 2 (Equal Highs en ~110)
        [109.8, 108.0, 109.9, 107.6], // 3
        [108.0, 109.4, 109.7, 107.8], // 4: Acercándose de nuevo a 110 (Inicio visible)
        [109.4, 108.8, 112.2, 108.5], // 5: BARRIDO DE LIQUIDEZ! Mecha a 112.2 y cierra abajo en 108.8
        [108.8, 106.2, 109.0, 105.9], // 6: CHoCH BAJISTA! Rompe y cierra bajo el mínimo clave (107.0)
        [106.2, 107.8, 108.4, 106.1], // 7: Pullback a zona de FVG/OB bajista con rechazo (GATILLO SHORT 1)
        [107.8, 105.5, 108.0, 105.2], // 8: Envolvente bajista confirmando caída (GATILLO SHORT 2)
        [105.5, 103.0, 105.7, 102.6], // 9
        [103.0, 100.8, 103.2, 100.4]  // 10: TP alcanzado!
      ],
      zones: [{ from: 5, to: 9, top: 109.5, bottom: 107.8, color: RD, label: 'OB / FVG Bajista' }],
      hlines: [
        { y: 110.1, from: 0, to: 6, color: '#ffd600', dash: true, label: 'Liquidez (110.1)' },
        { y: 107.0, from: 1, to: 7, color: OR, dash: true, label: 'Mínimo CHoCH' }
      ],
      hints: {
        4: 'P1 Macro es BAJISTA: prohibido comprar aquí arriba. Esperemos que cace la liquidez sobre 110.1.',
        5: '🪤 ¡Barrido ejecutado! Mecha violenta hasta 112.2 cazando stops y cierre rojo adentro. Espera el CHoCH.',
        6: '📉 ¡CHoCH confirmado! Cerró en 106.2 rompiendo el piso de 107.0. Espera un pequeño rebote al OB/FVG para vender caro.',
        7: '🎯 ¡Subió a mitigar la zona roja (107.8-108.4) y dejó mecha de rechazo! Excelente entrada SHORT.',
        8: '🎯 Envolvente bajista saliendo del bloque rojo a favor de P1 Macro. Entrada SHORT válida.'
      }
    }
  ];

  // ============================================================
  // LABORATORIO 3: Entrenador de la Interfaz Oficial (Tarjetas reales del Dashboard)
  // ============================================================
  const uiCases = [
    {
      id: 'ui1',
      title: 'Caso 1 de 5 · Confluencia Institucional Completa',
      tickerDot: 'ok',
      tickerText: 'DIAGNÓSTICO | ✅ Flujo Institucional Alcista: 4H y 1D alineados + Precio mitigando OB en Descuento (Score: 8/10)',
      macroWarn: null,
      card: {
        type: 'long',
        strategy: 'SMC / ICT',
        stratCls: 'smc',
        conf: 'high',
        entry: '67,420', sl: '67,110', tp: '68,350',
        rr: '1:3.0', tf: '15m', age: '2m',
        p1Ok: true, p1: 'Tendencia 1000v + 4H/1D Alcistas · Volumen Comprador 64%',
        p2: 'Mitigación OB Alcista + FVG en zona Descuento',
        p3: 'Vela: Pin Bar Alcista · NY Open Killzone activa',
        feasOk: true, feas: '✅ ENTRAR — Precio en zona óptima con R:R 1:3.0 intacto'
      },
      ctx: { pd: '⬇ Descuento (34%)', kz: '🔥 NY Open Activa', vol: '1.8x (Alto Comprador)', mtf: '4H ↑ Alcista · 1D ↑ Alcista' },
      opts: [
        '✅ Ejecutar LONG y registrarla con "📍 Entré" respetando SL en 67,110',
        '❌ Abrir un SHORT para llevar la contraria',
        '⏳ Ignorarla porque dice Confianza HIGH'
      ],
      correct: 0,
      why: '¡Setup A+ de libro! Tienes P1 Macro 100% alineado, P2 en OB+FVG barato (Descuento), P3 con Pin Bar en plena Killzone de NY, sin noticias macro peligrosas y el semáforo de factibilidad en verde (✅ ENTRAR).'
    },
    {
      id: 'ui2',
      title: 'Caso 2 de 5 · Trampa de FOMO (Llegaste tarde al movimiento)',
      tickerDot: 'warn',
      tickerText: 'DIAGNÓSTICO | ⚠️ Impulso alcista muy extendido cerca del objetivo; esperar nuevo retroceso.',
      macroWarn: null,
      card: {
        type: 'long',
        strategy: 'ORB 15m▸5m▸1m',
        stratCls: 'orb',
        conf: 'high',
        entry: '68,100', sl: '67,850', tp: '68,600',
        rr: '1:2.0', tf: '15m', age: '38m',
        p1Ok: true, p1: 'Tendencia Macro Alcista · Volumen Comprador 58%',
        p2: 'Ruptura ORB 5m confirmada + Retest 1m',
        p3: 'Coincidencia con FVG Alcista',
        feasOk: false, feas: '⛔ NO ENTRAR — Precio actual $68,510 (muy cerca del TP, poco recorrido restante)'
      },
      ctx: { pd: '⬆ Premium (82%)', kz: '🔥 NY Open Activa', vol: '1.3x (Normal)', mtf: '4H ↑ Alcista · 1D ↑ Alcista' },
      opts: [
        '✅ Entrar LONG rápido antes de que toque los $68,600',
        '🛡️ No entrar: la señal FUE buena hace 38m, pero hoy el precio ya casi tocó el TP (⛔ NO ENTRAR)',
        '❌ Vender SHORT sin señal solo porque subió'
      ],
      correct: 1,
      why: '¡Salvaste tu cuenta del FOMO! Si entras en $68,510 te quedan apenas $90 para ganar hacia el TP pero arriesgas $660 hasta el SL. Por eso la app calcula la factibilidad en vivo y te avisa ⛔ NO ENTRAR.'
    },
    {
      id: 'ui3',
      title: 'Caso 3 de 5 · Alerta Roja de Noticias Macro (3 Estrellas)',
      tickerDot: 'bad',
      tickerText: 'DIAGNÓSTICO | 🚨 RIESGO MACRO ACTIVO: Publicación IPC / Tasas FED de EE.UU. hoy. Alta manipulación.',
      macroWarn: '⚠️ ATENCIÓN: En 10 minutos se publica el IPC de EE.UU. (Impacto 3 estrellas ★★★). ¡Evita operar!',
      card: {
        type: 'short',
        strategy: 'SMC / ICT',
        stratCls: 'smc',
        conf: 'medium',
        entry: '66,800', sl: '67,050', tp: '66,200',
        rr: '1:2.4', tf: '15m', age: '4m',
        p1Ok: true, p1: 'Tendencia Bajista · Volumen Vendedor 55%',
        p2: 'Toque de FVG Bajista en 15m',
        p3: 'Chartismo: Doble Techo',
        feasOk: true, feas: '✅ Precio cerca de entrada sugerida'
      },
      ctx: { pd: '⬆ Premium (61%)', kz: 'NY Pre-Market', vol: '0.7x (Secándose antes de noticia)', mtf: '4H ↓ Bajista · 1D ↔ Neutral' },
      opts: [
        '🛡️ Mantenerse fuera hasta que pase la noticia de 3 estrellas y el mercado asiente estructura',
        '✅ Entrar con todo el capital antes del anuncio del IPC para adivinar el mechazo',
        '❌ Quitar el Stop Loss para que el mechazo no me saque'
      ],
      correct: 0,
      why: '¡Disciplina institucional! Minutos antes del IPC o la FED, los algoritmos barren arriba y abajo en segundos saltándose precios. El Escudo Macroeconómico de la app existe precisamente para que protejas tu capital en esos minutos.'
    },
    {
      id: 'ui4',
      title: 'Caso 4 de 5 · Ruptura ORB en Contra de la Prioridad 1',
      tickerDot: 'warn',
      tickerText: 'DIAGNÓSTICO | ⚠️ Ruptura ORB Alcista detectada EN CONTRA del flujo macro bajista (4H y 1D bajistas).',
      macroWarn: null,
      card: {
        type: 'long',
        strategy: 'ORB 15m▸5m▸1m',
        stratCls: 'orb',
        conf: 'low',
        entry: '64,200', sl: '63,980', tp: '64,550',
        rr: '1:1.6', tf: '15m', age: '5m',
        p1Ok: false, p1: 'EN CONTRA P1: 1000 velas, 4H y 1D son BAJISTAS (Volumen Vendedor 67%)',
        p2: 'Ruptura ORB High 5m',
        p3: 'Sin confluencias secundarias extra',
        feasOk: true, feas: '✅ Precio en nivel de entrada'
      },
      ctx: { pd: '⬆ Premium (74%)', kz: 'NY Open', vol: '1.5x (Dominio Vendedor)', mtf: '4H ↓ Bajista · 1D ↓ Bajista' },
      opts: [
        '✅ Comprar LONG ignorando que P1 está en rojo y Confianza es LOW',
        '🛡️ Descartar la compra: va contra P1 Macro (tendencia y volumen bajistas) y tiene confianza LOW',
        '❌ Duplicar el riesgo para forzar ganancias'
      ],
      correct: 1,
      why: '¡Dominas la jerarquía P1 ▸ P2 ▸ P3! Cuando un ORB rompe a contramano de una tendencia bajista fuerte con volumen vendedor (EN CONTRA P1) y confianza LOW, tiene altísima probabilidad de ser un bull-trap.'
    },
    {
      id: 'ui5',
      title: 'Caso 5 de 5 · Venta Institucional con Entrada Refinada + Chartismo',
      tickerDot: 'ok',
      tickerText: 'DIAGNÓSTICO | ✅ Confluencia Doble: Ruptura ORB Low + OB Bajista + HCH en London/NY Overlap.',
      macroWarn: null,
      card: {
        type: 'short',
        strategy: 'ORB 15m▸5m▸1m',
        stratCls: 'orb',
        conf: 'high',
        entry: '65,900', sl: '66,120', tp: '65,130',
        rr: '1:3.5', tf: '15m', age: '1m',
        p1Ok: true, p1: 'Tendencia 1000v + 4H/1D Bajistas · Volumen Vendedor 68%',
        p2: 'Ruptura ORB Low 5m + Retest preciso en 1m',
        p3: 'Coincide con OB Bajista · Vela: Envolvente Bajista · Chartismo: Hombro-Cabeza-Hombro',
        feasOk: true, feas: '✅ ENTRAR — Entrada refinada 1m disponible con R:R 1:3.5'
      },
      ctx: { pd: '⬆ Premium (66%)', kz: '🔥 NY Open Activa', vol: '2.1x (Fuerte presión vendedora)', mtf: '4H ↓ Bajista · 1D ↓ Bajista' },
      opts: [
        '✅ Ejecutar SHORT aprovechando la entrada refinada, SL en 66,120 y R:R 1:3.5',
        '❌ Comprar LONG porque cayó rápido',
        '⏳ Esperar a que llegue al Take Profit para recién entrar'
      ],
      correct: 0,
      why: '¡Lectura magistral! Cuando ambos motores (ORB + SMC) coinciden a favor de P1 Macro y además suman confirmación de Envolvente Bajista + HCH en Killzone activa, estás frente a las señales de mayor probabilidad de la terminal.'
    }
  ];

  // ============================================================
  // Estado / Progreso / XP y Rangos
  // ============================================================
  function defaultProgress() {
    return { modules: {}, exam: null, labs: { clickBest: 0, clickDone: false, simWins: 0, simDone: {}, uiBest: 0, uiDone: false } };
  }
  function load() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORE));
      if (!raw) return defaultProgress();
      return Object.assign(defaultProgress(), raw, {
        modules: raw.modules || {},
        labs: Object.assign(defaultProgress().labs, raw.labs || {})
      });
    } catch (e) {
      return defaultProgress();
    }
  }
  function save() {
    try { localStorage.setItem(STORE, JSON.stringify(progress)); } catch (e) { /* ignore */ }
  }

  let progress = load();
  let view = { name: 'home' };

  const app = () => document.getElementById('app');
  const doneCount = () => modules.filter((m) => progress.modules[m.id] && progress.modules[m.id].done).length;
  const labsDoneCount = () => {
    const l = progress.labs || {};
    return (l.clickDone ? 1 : 0) + (Object.keys(l.simDone || {}).length >= 2 ? 1 : 0) + (l.uiDone ? 1 : 0);
  };

  function calcXP() {
    let xp = doneCount() * 100;
    const l = progress.labs || {};
    xp += (l.clickBest || 0) * 35;
    xp += Object.keys(l.simDone || {}).length * 90;
    xp += (l.uiBest || 0) * 45;
    if (progress.exam && progress.exam.passed) xp += 300;
    return xp;
  }

  function getRank(xp) {
    if (progress.exam && progress.exam.passed) return { icon: '👑', name: 'Trader Institucional Certificado' };
    if (xp >= 1100) return { icon: '🦁', name: 'Operador Avanzado' };
    if (xp >= 500) return { icon: '⚡', name: 'Analista SMC / ORB' };
    if (xp >= 150) return { icon: '🧭', name: 'Aprendiz en Ruta' };
    return { icon: '🌱', name: 'Novato' };
  }

  function updateHeaderStatus() {
    const xp = calcXP();
    const rk = getRank(xp);
    const pill = document.getElementById('headerRankPill');
    if (pill) pill.textContent = `${rk.icon} ${rk.name} · ${xp} XP`;

    const tabMap = {
      tour: 'navTour',
      home: 'navHome',
      lesson: 'navHome',
      quiz: 'navHome',
      result: 'navHome',
      practice: 'navPractice',
      'lab-click': 'navPractice',
      'lab-sim': 'navPractice',
      'lab-ui': 'navPractice'
    };
    ['navTour', 'navHome', 'navPractice'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('active-tab', tabMap[view.name] === id);
    });
  }

  const shuffle = (a) => { const r = a.slice(); for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; } return r; };

  function prepare(qs) {
    return qs.map((q) => {
      let opts = q.opts.map((t, i) => ({ t, ok: i === q.correct }));
      if (!q.fixed) opts = shuffle(opts);
      return { q: q.q, visuals: q.visuals, why: q.why, opts, fixed: !!q.fixed };
    });
  }

  // ============================================================
  // VISTAS: HOME + LECCIONES + QUIZZES
  // ============================================================
  function viewHome() {
    const mDone = doneCount();
    const lDone = labsDoneCount();
    const totalUnits = modules.length + 3;
    const pct = Math.round(((mDone + lDone) / totalUnits) * 100);
    const xp = calcXP();
    const rk = getRank(xp);
    const tracks = [...new Set(modules.map((m) => m.track))];

    let h = `<section class="hero">
      <div class="hero-top">
        <div>
          <h1>📚 Ruta de Aprendizaje Forbes Secrets</h1>
          <p>Domina paso a paso y sin tecnicismos intimidantes cómo funcionan <b>SMC + ICT</b>, <b>ORB 15m▸5m▸1m</b> y el <b>Chartismo / Patrones de Velas</b>. Completa las 12 lecciones teóricas aquí y pon a prueba tus reflejos en la sección <b>Actividades de Práctica</b> del menú superior.</p>
        </div>
        <div class="stats-strip">
          <div class="stat-box"><div class="val" style="color:#ffd700">${xp}</div><div class="lbl">Puntos XP</div></div>
          <div class="stat-box"><div class="val" style="color:#3fb950">${mDone}/${modules.length}</div><div class="lbl">Lecciones</div></div>
          <div class="stat-box"><div class="val" style="color:#00e5ff">${lDone}/3</div><div class="lbl">Prácticas</div></div>
        </div>
      </div>
      <div class="progress-wrap">
        <div class="progress-label"><span>${rk.icon} Rango actual: <b style="color:#fff">${rk.name}</b></span><span>Preparación hacia el gráfico oficial: ${pct}%</span></div>
        <div class="bar"><i style="width:${pct}%"></i></div>
      </div>
    </section>`;

    if (progress.exam && progress.exam.passed) {
      h += `<div class="ready prestige-diploma">
        <div class="prestige-crest-showcase">
          <svg viewBox="0 0 64 64" width="54" height="54" fill="none" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <linearGradient id="acSealGold" x1="6" y1="6" x2="58" y2="58" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stop-color="#fff7ba"/>
                <stop offset="45%" stop-color="#ffd700"/>
                <stop offset="100%" stop-color="#b8860b"/>
              </linearGradient>
            </defs>
            <path d="M32 4l6.8 4.6 8.2-.9 3.1 7.6 7.6 3.1-.9 8.2L61.4 32l-4.6 6.8.9 8.2-7.6 3.1-3.1 7.6-8.2-.9L32 61.4l-6.8-4.6-8.2.9-3.1-7.6-7.6-3.1.9-8.2L2.6 32l4.6-6.8-.9-8.2 7.6-3.1 3.1-7.6 8.2.9L32 4z" fill="rgba(255,215,0,0.12)" stroke="url(#acSealGold)" stroke-width="2.2"/>
            <circle cx="32" cy="32" r="17" stroke="url(#acSealGold)" stroke-width="1.3" opacity="0.7"/>
            <path d="M23.5 32.5l5.5 5.5 11.5-12" stroke="#fff4a3" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>
        <div class="prestige-diploma-info">
          <span class="prestige-kicker">CREDENCIAL INSTITUCIONAL VERIFICADA · ${Math.round(progress.exam.best * 100)}%</span>
          <h2>Operador Certificado</h2>
          <p>Tu insignia dorada ya está activa en la barra superior del terminal oficial.</p>
        </div>
        <a class="ac-btn gold" href="dashboard.html">Ir al Gráfico 1000 Velas →</a>
      </div>`;
    }

    // Módulos por ruta (exclusivamente en Ruta; las Actividades de Práctica viven en su propia pestaña)
    tracks.forEach((t) => {
      h += `<div class="section-head"><div class="track-title">${esc(t)}</div></div><div class="grid">`;
      modules.filter((m) => m.track === t).forEach((m) => {
        const p = progress.modules[m.id];
        const badge = p && p.done
          ? `<span class="badge ok">✓ Completado · ${p.best}/${m.questions.length}</span>`
          : p
            ? `<span class="badge warn">En curso · ${p.best}/${m.questions.length}</span>`
            : `<span class="badge">⏱ ${m.time}</span>`;
        h += `<div class="mod">
          <div class="mod-top"><div class="ic">${m.icon}</div>${m.isNew ? '<span class="badge new">✨ Nuevo</span>' : ''}</div>
          <h3>${esc(m.title)}</h3>
          <p>${esc(m.desc)}</p>
          <div class="row">${badge}<button class="ac-btn primary" data-act="open" data-id="${m.id}">${p && p.done ? 'Repasar' : 'Aprender'}</button></div>
        </div>`;
      });
      h += '</div>';
    });

    const canExam = mDone >= 8 || (mDone >= 6 && lDone >= 2);
    h += `<div class="exam-card">
      <div>
        <h3>🏆 Examen de Certificación — Pase al Gráfico de 1.000 Velas</h3>
        <p>${EXAM_SIZE} preguntas prácticas combinando SMC/ICT, ORB, Chartismo, Patrones de Velas y lectura de la app (apruebas con ${Math.round(EXAM_PASS * 100)}%). ${canExam ? '<b>¡Ya tienes nivel suficiente para rendirlo!</b>' : `<b>Completa al menos 8 lecciones (llevas ${mDone}) para desbloquearlo, o entra libremente al gráfico arriba cuando quieras.</b>`}${progress.exam ? ' · Tu mejor nota: ' + Math.round(progress.exam.best * 100) + '%.' : ''}</p>
      </div>
      <button class="ac-btn gold" data-act="exam" ${!canExam ? 'disabled' : ''}>${!canExam ? '🔒 Completa 8 lecciones' : '🎓 Rendir Certificación'}</button>
    </div>`;
    return h;
  }

  function viewLesson() {
    const m = modules.find((x) => x.id === view.id), s = m.slides[view.i], last = view.i === m.slides.length - 1;
    const dots = m.slides.map((_, i) => `<i class="${i < view.i ? 'done' : i === view.i ? 'on' : ''}"></i>`).join('');
    return `<div class="panel">
      <div class="crumb"><span>${esc(m.track)} · ${esc(m.title)}</span><span class="dots">${dots}</span></div>
      <h2>${esc(s.title)}</h2>
      ${figures(s.visuals)}
      <div class="lesson-text">${s.text}</div>
      <div class="nav-row">
        <button class="ac-btn" data-act="${view.i === 0 ? 'home' : 'prev'}">${view.i === 0 ? '← Volver a la Ruta' : '← Anterior'}</button>
        <button class="ac-btn primary" data-act="${last ? 'startquiz' : 'next'}">${last ? 'Practicar con Quiz →' : 'Siguiente →'}</button>
      </div>
    </div>`;
  }

  function viewQuiz() {
    const v = view, q = v.qs[v.i], answered = v.picked !== null;
    const dots = v.qs.map((_, i) => `<i class="${i < v.i ? 'done' : i === v.i ? 'on' : ''}"></i>`).join('');
    let h = `<div class="panel">
      <div class="crumb"><span>${esc(v.title)} · Pregunta ${v.i + 1} de ${v.qs.length}</span><span class="dots">${dots}</span></div>
      <div class="q-text">${esc(q.q)}</div>
      ${figures(q.visuals)}
      <div class="opts">`;
    q.opts.forEach((o, i) => {
      let cls = 'opt';
      if (answered) { if (o.ok) cls += ' right'; else if (i === v.picked) cls += ' wrong'; }
      h += `<button class="${cls}" data-act="answer" data-i="${i}" ${answered ? 'disabled' : ''}>${esc(o.t)}</button>`;
    });
    h += '</div>';
    if (answered) {
      const ok = q.opts[v.picked].ok;
      h += `<div class="why ${ok ? 'good' : 'bad'}"><b>${ok ? '✅ ¡Exacto!' : '💡 Corrección:'}</b> ${esc(q.why)}</div>
        <div class="nav-row"><button class="ac-btn" data-act="home">Salir</button><button class="ac-btn primary" data-act="nextq">${v.i === v.qs.length - 1 ? 'Ver mi resultado →' : 'Siguiente →'}</button></div>`;
    }
    return h + '</div>';
  }

  function viewResult() {
    const v = view, total = v.qs.length, ratio = v.score / total;
    const need = v.exam ? EXAM_PASS : 0.66;
    const pass = ratio >= need - 1e-9;
    let h = `<div class="panel center">
      <div class="crumb"><span>${esc(v.title)}</span><span>+XP Ganados</span></div>
      <div class="score-big" style="color:${pass ? 'var(--green)' : 'var(--gold)'}">${v.score}/${total}</div>
      <h2>${pass ? (v.exam ? '👑 ¡Certificación Aprobada!' : '🎉 ¡Lección Superada!') : '💪 Muy cerca, repasa un momento'}</h2>
      <p class="mut" style="margin:10px auto 20px;max-width:540px">${pass
        ? (v.exam ? 'Ya entiendes cómo piensa el algoritmo institucional de Forbes Secrets. Pasa al gráfico oficial de 1.000 velas con tu insignia activa.' : 'Sumaste +100 XP a tu perfil. Sigue avanzando o prueba uno de los simuladores interactivos.')
        : 'Equivocarse aquí es gratis; en el mercado real cuesta dinero. Revisa la explicación y vuelve a intentarlo.'}</p>
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">`;
    if (v.exam) {
      h += pass
        ? '<a class="ac-btn gold" href="dashboard.html">📈 Ir al Gráfico Oficial de 1.000 Velas</a>'
        : '<button class="ac-btn primary" data-act="exam">Reintentar Certificación</button>';
    } else {
      if (!pass) h += `<button class="ac-btn" data-act="open" data-id="${v.id}">Repasar explicación</button><button class="ac-btn primary" data-act="startquiz">Intentar de nuevo</button>`;
      else h += '<button class="ac-btn primary" data-act="home">Continuar mi Ruta →</button><button class="ac-btn" data-act="practice">🎮 Ir a Actividades de Práctica</button>';
    }
    h += '<button class="ac-btn" data-act="home">📚 Ruta</button></div></div>';
    return h;
  }

  // ============================================================
  // VISTA DEDICADA: ACTIVIDADES DE PRÁCTICA (Separada de Ruta)
  // ============================================================
  function viewPracticeHub() {
    const l = progress.labs || {};
    const lDone = labsDoneCount();
    const simCompleted = Object.keys(l.simDone || {}).length;
    const xp = calcXP();

    return `
      <section class="hero">
        <div class="hero-top">
          <div>
            <h1>🎮 Actividades de Práctica &amp; Simuladores</h1>
            <p>Pon a prueba lo aprendido en la <b>Ruta</b> sin arriesgar un solo dólar. Elige cualquiera de los <b>3 laboratorios interactivos</b> para entrenar tu ojo visual, tu paciencia vela a vela y tu velocidad leyendo el terminal real.</p>
          </div>
          <div class="stats-strip">
            <div class="stat-box"><div class="val" style="color:#00e5ff">${lDone}/3</div><div class="lbl">Superados</div></div>
            <div class="stat-box"><div class="val" style="color:#3fb950">${simCompleted}/${simScenarios.length}</div><div class="lbl">Misiones Replay</div></div>
            <div class="stat-box"><div class="val" style="color:#ffd700">${xp}</div><div class="lbl">XP Total</div></div>
          </div>
        </div>
      </section>

      <div class="labs-grid">
        <div class="lab-card">
          <span class="lab-tag">1 · Actividad Visual · 6 Retos</span>
          <h3>🎯 Caza en el Gráfico</h3>
          <p>Toca directamente sobre las velas dónde está escondido el Order Block, el Fair Value Gap (FVG), el barrido de liquidez, la Pin Bar, el Neckline o el nivel exacto de Stop Loss.</p>
          <div class="lab-foot">
            <span class="badge ${l.clickDone ? 'ok' : ''}">${l.clickDone ? `✓ Superado (${l.clickBest}/6)` : `Récord: ${l.clickBest || 0}/6`}</span>
            <button class="ac-btn primary" data-act="lab-click">Jugar Caza en Gráfico →</button>
          </div>
        </div>

        <div class="lab-card sim">
          <span class="lab-tag">2 · Simulador Replay · ${simScenarios.length} Misiones</span>
          <h3>🕯️ Simulador Vela a Vela</h3>
          <p>Avanza el mercado vela por vela igual que en una sesión en vivo. Decide cuándo esperar con disciplina y cuándo disparar LONG o SHORT respetando el contexto P1 Macro.</p>
          <div class="lab-foot">
            <span class="badge ${simCompleted >= 2 ? 'ok' : ''}">${simCompleted}/${simScenarios.length} misiones ganadas</span>
            <button class="ac-btn primary" data-act="lab-sim">Abrir Simulador →</button>
          </div>
        </div>

        <div class="lab-card ui">
          <span class="lab-tag">3 · Lectura de Terminal · ${uiCases.length} Casos</span>
          <h3>🖥️ Entrenador de la Interfaz</h3>
          <p>Entrena con réplicas exactas del Dashboard oficial: evalúa en segundos las tarjetas P1▸P2▸P3, el semáforo de factibilidad y las alertas de riesgo macroeconómico.</p>
          <div class="lab-foot">
            <span class="badge ${l.uiDone ? 'ok' : ''}">${l.uiDone ? `✓ Dominado (${l.uiBest}/${uiCases.length})` : `Récord: ${l.uiBest || 0}/${uiCases.length}`}</span>
            <button class="ac-btn primary" data-act="lab-ui">Abrir Entrenador →</button>
          </div>
        </div>
      </div>
    `;
  }

  // ============================================================
  // VISTA LABORATORIO 1: Caza en el Gráfico
  // ============================================================
  function viewLabClick() {
    if (view.finished) {
      const ok = view.score >= 4;
      return `<div class="panel center">
        <div class="crumb"><span>🎯 Caza en el Gráfico</span><span>Resultado</span></div>
        <div class="score-big" style="color:${ok ? 'var(--green)' : 'var(--gold)'}">${view.score}/${clickChallenges.length}</div>
        <h2>${ok ? '🎯 ¡Ojo Institucional Afilado!' : '👀 Buen entrenamiento visual'}</h2>
        <p class="mut" style="margin:10px auto 20px;max-width:520px">${ok
          ? 'Identificas con rapidez Order Blocks, FVGs, barridos de liquidez, Pin Bars y rupturas chartistas directamente sobre las velas.'
          : 'Practica una ronda más para reconocer las zonas clave al primer vistazo.'}</p>
        <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
          <button class="ac-btn primary" data-act="lab-click">🔄 Jugar otra vez</button>
          <button class="ac-btn" data-act="lab-sim">🕯️ Ir al Simulador Vela a Vela →</button>
          <button class="ac-btn" data-act="practice">🎮 Volver a Actividades</button>
        </div>
      </div>`;
    }

    const ch = clickChallenges[view.i];
    const dots = clickChallenges.map((_, i) => `<i class="${i < view.i ? 'done' : i === view.i ? 'on' : ''}"></i>`).join('');
    const answered = view.picked !== null;
    const isOk = answered && ch.targets[view.picked] && ch.targets[view.picked].ok;

    return `<div class="panel">
      <div class="crumb"><span>🎯 Laboratorio Visual · ${esc(ch.title)}</span><span class="dots">${dots}</span></div>
      <div class="click-prompt-bar">
        <div><span class="badge new" style="margin-right:8px">${esc(ch.badge)}</span> ${ch.prompt}</div>
        <span style="font-size:12px;color:var(--tx2)">Aciertos: <b style="color:#fff">${view.score}</b>/${clickChallenges.length}</span>
      </div>
      <figure>
        <figcaption><span>👆 Toca directamente una de las zonas punteadas en el gráfico</span><span>BTC/USDT · Simulación Educativa</span></figcaption>
        ${renderChart(ch.spec, { clickable: !answered, targets: ch.targets, picked: view.picked, blindZones: false })}
      </figure>
      ${answered ? `
        <div class="why ${isOk ? 'good' : 'bad'}"><b>${isOk ? '✅ ¡Blanco perfecto!' : '❌ Zona incorrecta.'}</b> ${esc(isOk ? ch.whyOk : ch.whyBad)}</div>
        <div class="nav-row">
          <button class="ac-btn" data-act="practice">← Volver a Actividades</button>
          <button class="ac-btn primary" data-act="next-click">${view.i === clickChallenges.length - 1 ? 'Ver puntaje final →' : 'Siguiente desafío →'}</button>
        </div>
      ` : `
        <div class="nav-row"><button class="ac-btn" data-act="practice">← Volver a Actividades</button><span class="mut" style="font-size:12.5px">Haz clic sobre el recuadro correcto dentro del gráfico para responder.</span></div>
      `}
    </div>`;
  }

  // ============================================================
  // VISTA LABORATORIO 2: Simulador Vela a Vela
  // ============================================================
  function viewLabSim() {
    const sc = simScenarios[view.scIdx];
    const curCandles = sc.candles.slice(0, view.step + 1);
    const lastC = curCandles[curCandles.length - 1];
    const price = lastC[1];

    // Calcular min/max fijos de toda la misión para que la escala no salte bruscamente
    let fMin = Infinity, fMax = -Infinity;
    sc.candles.forEach(([o, c, h, l]) => { fMin = Math.min(fMin, l); fMax = Math.max(fMax, h); });
    (sc.hlines || []).forEach((h) => { fMin = Math.min(fMin, h.y); fMax = Math.max(fMax, h.y); });
    (sc.zones || []).forEach((z) => { fMin = Math.min(fMin, z.bottom); fMax = Math.max(fMax, z.top); });
    const pad = (fMax - fMin) * 0.14;

    const dynHlines = (sc.hlines || []).map((h) => Object.assign({}, h, { to: Math.min(h.to ?? 99, view.step) }));
    const dynZones = (sc.zones || []).filter((z) => z.from <= view.step).map((z) => Object.assign({}, z, { to: Math.min(z.to ?? 99, view.step) }));
    const dynMarks = [];

    if (view.trade) {
      dynHlines.push({ y: view.trade.entry, from: view.trade.idx, to: view.step, color: '#fff', label: `Entrada ${view.trade.dir.toUpperCase()}` });
      dynHlines.push({ y: view.trade.sl, from: view.trade.idx, to: view.step, color: RD, dash: true, label: 'Stop Loss' });
      dynHlines.push({ y: view.trade.tp, from: view.trade.idx, to: view.step, color: GR, dash: true, label: 'Take Profit' });
      dynMarks.push({ i: view.trade.idx, text: view.trade.dir === 'long' ? '📍 LONG' : '📍 SHORT', pos: view.trade.dir === 'long' ? 'below' : 'above', color: '#ffd700' });
    }

    const chartSpec = {
      candles: curCandles,
      totalSlots: sc.candles.length,
      fixedMin: fMin - pad,
      fixedMax: fMax + pad,
      showPriceScale: true,
      zones: dynZones,
      hlines: dynHlines,
      marks: dynMarks
    };

    const tabs = simScenarios.map((s, idx) => {
      const won = progress.labs && progress.labs.simDone && progress.labs.simDone[s.id];
      return `<button class="ac-btn ${idx === view.scIdx ? 'active-tab' : ''}" data-act="sim-pick" data-idx="${idx}">${won ? '✅ ' : ''}${esc(s.badge)}</button>`;
    }).join('');

    const hint = sc.hints[view.step] || 'Analiza la vela cerrada, la zona respecto a P1 Macro y decide tu próximo paso.';
    const atEnd = view.step >= sc.candles.length - 1;

    return `<div class="panel">
      <div class="crumb"><span><button class="ac-btn" data-act="practice" style="padding:4px 10px;font-size:11.5px;margin-right:8px;">← Actividades</button>🕯️ Simulador Vela a Vela (Replay Educativo)</span><span>Vela ${view.step + 1} de ${sc.candles.length}</span></div>
      <div class="sim-scen-tabs">${tabs}</div>
      <h2>${esc(sc.title)}</h2>
      <p class="mut" style="margin:4px 0 12px">${esc(sc.brief)}</p>

      <div class="sim-hud">
        <div class="sim-pill"><div class="k">Contexto P1 Macro</div><div class="v" style="font-size:12px;font-family:Inter,sans-serif;color:var(--cyan)">${esc(sc.context)}</div></div>
        <div class="sim-pill"><div class="k">Precio Cierre Actual</div><div class="v">$${price.toFixed(2)}</div></div>
        <div class="sim-pill"><div class="k">Estado Operación</div><div class="v" style="color:${view.trade ? '#ffd700' : 'var(--tx2)'}">${view.trade ? `${view.trade.dir.toUpperCase()} @ $${view.trade.entry.toFixed(2)}` : 'Sin posición (Esperando)'}</div></div>
      </div>

      <figure>
        <figcaption><span>📊 Avanza vela a vela y actúa solo cuando tengas confirmación</span><span>Escala bloqueada realista</span></figcaption>
        ${renderChart(chartSpec)}
      </figure>

      ${view.outcome ? `
        <div class="why ${view.outcome.ok ? 'good' : 'bad'}">
          <b>${view.outcome.title}</b> ${esc(view.outcome.msg)}
        </div>
        <div class="sim-controls">
          <button class="ac-btn" data-act="sim-reset">🔄 Repetir esta misión</button>
          ${view.scIdx < simScenarios.length - 1
            ? `<button class="ac-btn primary" data-act="sim-pick" data-idx="${view.scIdx + 1}">Siguiente Misión →</button>`
            : `<button class="ac-btn gold" data-act="lab-ui">🖥️ Pasar al Entrenador de Interfaz →</button>`}
        </div>
      ` : `
        <div class="why info"><b>🎙️ Lectura en vivo:</b> ${esc(hint)}</div>
        <div class="sim-controls">
          <button class="ac-btn primary" data-act="sim-next" ${atEnd ? 'disabled' : ''}>⏭️ Avanzar 1 Vela (Esperar)</button>
          <button class="ac-btn green" data-act="sim-enter" data-dir="long" ${view.trade ? 'disabled' : ''}>📈 Entrar LONG (Comprar)</button>
          <button class="ac-btn red" data-act="sim-enter" data-dir="short" ${view.trade ? 'disabled' : ''}>📉 Entrar SHORT (Vender)</button>
        </div>
      `}
    </div>`;
  }

  // ============================================================
  // VISTA LABORATORIO 3: Entrenador de la Interfaz Oficial
  // ============================================================
  function viewLabUi() {
    if (view.finished) {
      const ok = view.score >= 4;
      return `<div class="panel center">
        <div class="crumb"><span>🖥️ Entrenador de la Interfaz Oficial</span><span>Completado</span></div>
        <div class="score-big" style="color:${ok ? 'var(--green)' : 'var(--gold)'}">${view.score}/${uiCases.length}</div>
        <h2>${ok ? '🖥️ ¡Listo para Leer el Panel en Vivo!' : '📋 Buen repaso de tarjetas'}</h2>
        <p class="mut" style="margin:10px auto 20px;max-width:540px">${ok
          ? 'Sabes distinguir una señal institucional A+ de una entrada tardía por FOMO, una alerta en contra de P1 o un día peligroso de noticias macro.'
          : 'Vuelve a probar los 5 casos para dominar el semáforo de Factibilidad y la jerarquía P1▸P2▸P3.'}</p>
        <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
          <a class="ac-btn gold" href="dashboard.html">📈 Ir al Gráfico 1000 Velas</a>
          <button class="ac-btn primary" data-act="lab-ui">🔄 Repetir casos</button>
          <button class="ac-btn" data-act="practice">🎮 Volver a Actividades</button>
        </div>
      </div>`;
    }

    const c = uiCases[view.i];
    const card = c.card;
    const answered = view.picked !== null;
    const dots = uiCases.map((_, i) => `<i class="${i < view.i ? 'done' : i === view.i ? 'on' : ''}"></i>`).join('');

    let optsHtml = '';
    c.opts.forEach((txt, idx) => {
      let cls = 'opt';
      if (answered) {
        if (idx === c.correct) cls += ' right';
        else if (idx === view.picked) cls += ' wrong';
      }
      optsHtml += `<button class="${cls}" data-act="ui-ans" data-i="${idx}" ${answered ? 'disabled' : ''}>${esc(txt)}</button>`;
    });

    return `<div class="panel">
      <div class="crumb"><span>🖥️ Entrenador de la Interfaz · ${esc(c.title)}</span><span class="dots">${dots}</span></div>
      <h2>¿Qué decisión tomarías frente a esta pantalla del Dashboard?</h2>
      <p class="mut">Inspecciona el ticker superior, las alertas macro, la tarjeta P1▸P2▸P3 y el cartel de factibilidad tal como salen en la app real:</p>

      <div class="mock-terminal">
        <div class="mock-ticker">
          <span class="mock-dot ${c.tickerDot === 'warn' ? 'warn' : c.tickerDot === 'bad' ? 'bad' : ''}"></span>
          <span style="font-family:var(--mono);font-size:12px">${esc(c.tickerText)}</span>
        </div>
        ${c.macroWarn ? `<div class="mock-macro-warn">${esc(c.macroWarn)}</div>` : ''}
        <div class="mock-body">
          <div class="mock-card ${card.type}">
            <div class="mock-hdr">
              <div style="display:flex;gap:6px;align-items:center">
                <span class="mock-type ${card.type}">${card.type === 'long' ? '↑ LONG' : '↓ SHORT'}</span>
                <span class="mock-strat ${card.stratCls}">${esc(card.strategy)}</span>
              </div>
              <span class="mock-conf ${card.conf}">${esc(card.conf)}</span>
            </div>
            <div class="mock-grid3">
              <div><span>Entrada</span>$${esc(card.entry)}</div>
              <div><span>Stop Loss</span><b style="color:var(--red)">$${esc(card.sl)}</b></div>
              <div><span>Take Profit</span><b style="color:var(--green)">$${esc(card.tp)}</b></div>
            </div>
            <div class="mock-grid3">
              <div><span>R:R</span>${esc(card.rr)}</div>
              <div><span>Timeframe</span>${esc(card.tf)}</div>
              <div><span>Emitida hace</span>${esc(card.age)}</div>
            </div>
            <div class="mock-pstack">
              <div class="mock-prow"><span class="ptag ${card.p1Ok ? 'p1-ok' : 'p1-bad'}">P1 MACRO</span><span>${esc(card.p1)}</span></div>
              <div class="mock-prow"><span class="ptag p2">P2 SEÑAL</span><span style="color:var(--tx2)">${esc(card.p2)}</span></div>
              <div class="mock-prow"><span class="ptag p3">P3 SEC.</span><span style="color:var(--tx2)">${esc(card.p3)}</span></div>
            </div>
            <div class="mock-feas ${card.feasOk ? 'yes' : 'no'}">${esc(card.feas)}</div>
          </div>

          <div class="mock-ctx">
            <div style="font-weight:800;color:#ffd700;margin-bottom:2px">📊 Panel de Contexto Lateral</div>
            <div class="mock-ctx-row"><span style="color:var(--tx2)">Multi-Timeframe:</span><b>${esc(c.ctx.mtf)}</b></div>
            <div class="mock-ctx-row"><span style="color:var(--tx2)">Zona Precio (P/D):</span><b>${esc(c.ctx.pd)}</b></div>
            <div class="mock-ctx-row"><span style="color:var(--tx2)">Killzone ICT:</span><b>${esc(c.ctx.kz)}</b></div>
            <div class="mock-ctx-row"><span style="color:var(--tx2)">Volumen Relativo:</span><b>${esc(c.ctx.vol)}</b></div>
          </div>
        </div>
      </div>

      <div class="opts">${optsHtml}</div>
      ${answered ? `
        <div class="why ${view.picked === c.correct ? 'good' : 'bad'}">
          <b>${view.picked === c.correct ? '✅ ¡Decisión Profesional!' : '❌ Ojo con ese detalle:'}</b> ${esc(c.why)}
        </div>
        <div class="nav-row">
          <button class="ac-btn" data-act="practice">← Volver a Actividades</button>
          <button class="ac-btn primary" data-act="next-ui">${view.i === uiCases.length - 1 ? 'Ver resultado →' : 'Siguiente caso →'}</button>
        </div>
      ` : `<div class="nav-row"><button class="ac-btn" data-act="practice">← Volver a Actividades</button></div>`}
    </div>`;
  }

  // ============================================================
  // Render Principal y Controlador de Eventos
  // ============================================================
  // ============================================================
  // VIDEO TOUR: explicación animada con subtítulos y voz opcional
  // ============================================================
  const tourScenes = [
    { title: 'Bienvenido a la Academia Forbes Secrets', visuals: [], narration: 'Bienvenido a la Academia de Forbes Secrets. Aquí aprendes a leer el mercado paso a paso, sin riesgo y sin necesitar experiencia previa. Cuando termines, estarás listo para usar el gráfico oficial de mil velas.' },
    { title: '1. Aprende a leer velas y tendencia', visuals: [upTrend], narration: 'Empezamos por lo básico: cada vela muestra la batalla entre compradores y vendedores. Una tendencia alcista hace máximos y mínimos cada vez más altos. Eso es la Prioridad Uno de la app: el contexto.' },
    { title: '2. Estructura: BOS y CHoCH', visuals: [chochSpec], narration: 'Luego aprendes la estructura. Un BOS confirma que la tendencia continúa. Un CHoCH es la primera alerta de que el mercado podría girar. Siempre exigimos que la vela cierre, no solo la mecha.' },
    { title: '3. Order Blocks: la huella de las ballenas', visuals: [obLesson], narration: 'Un Order Block es la última vela contraria antes de un impulso fuerte. El precio suele volver a esa zona, y ahí buscamos entrar con un stop loss corto.' },
    { title: '4. Fair Value Gap y liquidez', visuals: [fvgLesson, sweepSpec], narration: 'Los Fair Value Gaps son huecos que el precio suele rellenar. Y los máximos iguales concentran stops: el mercado los barre con una mecha antes de revertir. Aprende a no ser la carnada.' },
    { title: '5. Premium, descuento y killzones', visuals: [pdSpec], narration: 'Comprar barato y vender caro: en tendencia alcista buscamos compras en descuento. Y operamos en las killzones de Londres y Nueva York, donde hay más volumen real.' },
    { title: '6. Patrones de velas y chartismo', visuals: [engulfSpec, doubleBottomSpec], narration: 'Envolventes, pin bars, doble piso y hombro cabeza hombro suman confianza como confluencia secundaria. Nunca son una señal por sí solos.' },
    { title: '7. Estrategia ORB: 15, 5 y 1 minuto', visuals: [orbLesson, orb1mLesson], narration: 'En la estrategia ORB, la primera vela de quince minutos de Nueva York marca el rango. Una ruptura confirmada en cinco minutos define la dirección, y el gatillo se afina en un minuto con retest y stop loss.' },
    { title: '8. Practica con los simuladores', visuals: [], narration: 'Después practicas sin riesgo: Caza en el Gráfico, donde tocas directamente el Order Block o el FVG; el Simulador Vela a Vela, donde decides cuándo esperar o entrar; y el Entrenador de la Interfaz, que replica las tarjetas reales del dashboard.' },
    { title: '9. Jerarquía P1, P2, P3 y certificación', visuals: [p1Spec], narration: 'Recuerda: P1 es el filtro macro, P2 es la señal principal y P3 son las confluencias. Gana experiencia, sube de rango, aprueba el examen y entra al gráfico oficial listo para operar con método.' }
  ];
  let tourTimer = null;
  function stopTour() {
    clearTimeout(tourTimer); tourTimer = null;
    try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) { /* ignore */ }
  }
  function tourAdvance() {
    if (!view || view.name !== 'tour') return;
    if (view.i < tourScenes.length - 1) { view.i++; render(); } else { view.playing = false; render(); }
  }
  function tourSchedule() {
    stopTour();
    if (!view.playing) return;
    const sc = tourScenes[view.i];
    const fallback = Math.max(6000, sc.narration.length * 70);
    const idx = view.i;
    if (view.voice && window.speechSynthesis && window.SpeechSynthesisUtterance) {
      const u = new SpeechSynthesisUtterance(sc.narration);
      u.lang = 'es-ES'; u.rate = 1;
      u.onend = () => { if (view.name === 'tour' && view.i === idx && view.playing) { clearTimeout(tourTimer); tourTimer = setTimeout(tourAdvance, 900); } };
      window.speechSynthesis.speak(u);
      tourTimer = setTimeout(tourAdvance, fallback + 12000);
    } else {
      tourTimer = setTimeout(tourAdvance, fallback);
    }
  }
  function viewTour() {
    const sc = tourScenes[view.i];
    const pct = Math.round(((view.i + 1) / tourScenes.length) * 100);
    const last = view.i === tourScenes.length - 1;
    return `<div class="panel">
      <div class="crumb"><span>🎬 Video explicativo · Escena ${view.i + 1} de ${tourScenes.length}</span><span>${view.playing ? '▶ Reproduciendo' : '⏸ En pausa'}</span></div>
      <h2>${esc(sc.title)}</h2>
      ${figures(sc.visuals)}
      <div class="why info" style="font-size:15px;min-height:70px">💬 ${esc(sc.narration)}</div>
      <div class="progress-wrap"><div class="bar"><i style="width:${pct}%"></i></div></div>
      <div class="sim-controls">
        <button class="ac-btn" data-act="tour-prev" ${view.i === 0 ? 'disabled' : ''}>⏮ Anterior</button>
        <button class="ac-btn primary" data-act="tour-toggle">${view.playing ? '⏸ Pausar' : (last && !view.playing ? '🔄 Ver de nuevo' : '▶ Reproducir')}</button>
        <button class="ac-btn" data-act="tour-next" ${last ? 'disabled' : ''}>Siguiente ⏭</button>
        <button class="ac-btn ${view.voice ? 'active-tab' : ''}" data-act="tour-voice">${view.voice ? '🔊 Voz activada' : '🔇 Activar voz'}</button>
        <button class="ac-btn gold" data-act="home">🎓 Empezar la Academia</button>
      </div>
    </div>`;
  }

  function render() {
    if (view.name !== 'tour') stopTour();
    updateHeaderStatus();
    const el = app();
    if (!el) return;
    if (view.name === 'tour') { el.innerHTML = viewTour(); tourSchedule(); return; }
    if (view.name === 'practice') el.innerHTML = viewPracticeHub();
    else if (view.name === 'lesson') el.innerHTML = viewLesson();
    else if (view.name === 'quiz') el.innerHTML = viewQuiz();
    else if (view.name === 'result') el.innerHTML = viewResult();
    else if (view.name === 'lab-click') el.innerHTML = viewLabClick();
    else if (view.name === 'lab-sim') el.innerHTML = viewLabSim();
    else if (view.name === 'lab-ui') el.innerHTML = viewLabUi();
    else el.innerHTML = viewHome();
    if (window.scrollTo) window.scrollTo(0, 0);
  }

  function startQuiz(id) {
    const m = modules.find((x) => x.id === id);
    view = { name: 'quiz', id, title: m.title, qs: prepare(m.questions), i: 0, picked: null, score: 0, exam: false };
  }

  function startExam() {
    const pool = [];
    modules.forEach((m) => m.questions.forEach((q) => pool.push(q)));
    view = { name: 'quiz', id: 'exam', title: 'Examen de Certificación', qs: prepare(shuffle(pool).slice(0, EXAM_SIZE)), i: 0, picked: null, score: 0, exam: true };
  }

  function finishQuiz() {
    const total = view.qs.length;
    if (view.exam) {
      const ratio = view.score / total, prev = progress.exam || { best: 0, passed: false };
      progress.exam = { best: Math.max(prev.best, ratio), passed: prev.passed || ratio >= EXAM_PASS - 1e-9 };
    } else {
      const prev = progress.modules[view.id] || { best: 0, done: false };
      progress.modules[view.id] = { best: Math.max(prev.best, view.score), done: prev.done || view.score / total >= 0.66 };
    }
    save();
    view = Object.assign({}, view, { name: 'result' });
  }

  function openSimScenario(idx) {
    const sc = simScenarios[idx] || simScenarios[0];
    view = { name: 'lab-sim', scIdx: idx, step: sc.startIdx, trade: null, outcome: null };
  }

  function evaluateSimStep() {
    const sc = simScenarios[view.scIdx];
    const c = sc.candles[view.step];
    if (view.trade) {
      const tr = view.trade;
      const hitSL = tr.dir === 'long' ? c[3] <= tr.sl : c[2] >= tr.sl;
      const hitTP = tr.dir === 'long' ? c[2] >= tr.tp : c[3] <= tr.tp;
      if (hitSL) {
        view.outcome = {
          ok: false,
          title: '🛑 Saltó tu Stop Loss.',
          msg: tr.goodTiming
            ? 'El mercado tocó el SL.'
            : (tr.dir !== sc.idealAction
              ? `Operaste ${tr.dir.toUpperCase()} en contra de la dirección institucional (${sc.idealAction.toUpperCase()}) marcada por P1 Macro.`
              : 'Entraste antes de tiempo (sin esperar mitigación y vela de confirmación), quedando expuesto al barrido.')
        };
      } else if (hitTP) {
        progress.labs.simDone = progress.labs.simDone || {};
        progress.labs.simDone[sc.id] = true;
        progress.labs.simWins = Object.keys(progress.labs.simDone).length;
        save();
        view.outcome = {
          ok: true,
          title: '🎯 ¡TAKE PROFIT ALCANZADO! (+90 XP)',
          msg: 'Esperaste con paciencia de francotirador la zona institucional + confirmación y dejaste correr la ganancia hasta el objetivo.'
        };
      }
    }
    if (!view.outcome && view.step >= sc.candles.length - 1) {
      if (view.trade) {
        const pnl = view.trade.dir === 'long' ? c[1] - view.trade.entry : view.trade.entry - c[1];
        if (pnl > 1.5 && view.trade.dir === sc.idealAction) {
          progress.labs.simDone = progress.labs.simDone || {};
          progress.labs.simDone[sc.id] = true;
          save();
          view.outcome = { ok: true, title: '✅ Misión cerrada en ganancia.', msg: 'Entraste en buena dirección, aunque si entrabas justo en la vela de confirmación tras el retest alcanzabas el TP completo aún más rápido.' };
        } else {
          view.outcome = { ok: false, title: '⏱️ Fin de las velas sin llegar al objetivo.', msg: 'Entraste demasiado tarde cuando el movimiento ya estaba agotado. Repite la misión y dispara apenas cierre la vela de confirmación en la zona clave.' };
        }
      } else {
        view.outcome = { ok: false, title: '👀 Dejaste pasar toda la oportunidad.', msg: 'Ser paciente es bueno, pero cuando P1 Macro + Zona Institucional + Vela de confirmación se alinean, ¡hay que ejecutar! Inténtalo de nuevo.' };
      }
    }
  }

  function onClick(e) {
    const t = e.target.closest('[data-act]');
    if (!t || t.disabled || t.getAttribute('disabled') !== null) return;
    const act = t.dataset.act;

    if (act === 'home') view = { name: 'home' };
    else if (act === 'practice') view = { name: 'practice' };
    else if (act === 'tour') view = { name: 'tour', i: 0, playing: true, voice: false };
    else if (act === 'tour-toggle') {
      if (!view.playing && view.i === tourScenes.length - 1) view.i = 0;
      view.playing = !view.playing;
    } else if (act === 'tour-next') { if (view.i < tourScenes.length - 1) view.i++; }
    else if (act === 'tour-prev') { if (view.i > 0) view.i--; }
    else if (act === 'tour-voice') view.voice = !view.voice;
    else if (act === 'open') view = { name: 'lesson', id: t.dataset.id, i: 0 };
    else if (act === 'next') view.i++;
    else if (act === 'prev') view.i--;
    else if (act === 'startquiz') startQuiz(view.id);
    else if (act === 'exam') startExam();
    else if (act === 'answer') {
      const i = +t.dataset.i;
      view.picked = i;
      if (view.qs[view.i].opts[i].ok) view.score++;
    } else if (act === 'nextq') {
      if (view.i === view.qs.length - 1) finishQuiz();
      else { view.i++; view.picked = null; }
    }
    // Lab 1: Caza en Gráfico
    else if (act === 'lab-click') {
      view = { name: 'lab-click', i: 0, picked: null, score: 0, finished: false };
    } else if (act === 'hit-target') {
      if (view.picked !== null) return;
      const idx = +t.dataset.idx;
      view.picked = idx;
      if (clickChallenges[view.i].targets[idx] && clickChallenges[view.i].targets[idx].ok) view.score++;
    } else if (act === 'next-click') {
      if (view.i >= clickChallenges.length - 1) {
        view.finished = true;
        progress.labs.clickBest = Math.max(progress.labs.clickBest || 0, view.score);
        if (view.score >= 4) progress.labs.clickDone = true;
        save();
      } else {
        view.i++;
        view.picked = null;
      }
    }
    // Lab 2: Simulador Vela a Vela
    else if (act === 'lab-sim') {
      openSimScenario(0);
    } else if (act === 'sim-pick') {
      openSimScenario(+t.dataset.idx);
    } else if (act === 'sim-reset') {
      openSimScenario(view.scIdx);
    } else if (act === 'sim-next') {
      const sc = simScenarios[view.scIdx];
      if (view.step < sc.candles.length - 1) {
        view.step++;
        evaluateSimStep();
      }
    } else if (act === 'sim-enter') {
      if (view.trade) return;
      const sc = simScenarios[view.scIdx];
      const dir = t.dataset.dir;
      const entry = sc.candles[view.step][1];
      const goodDir = dir === sc.idealAction;
      const goodTiming = goodDir && sc.decisionWindow.includes(view.step);
      const sl = dir === 'long' ? entry - Math.abs(sc.slOffset) : entry + Math.abs(sc.slOffset);
      const tp = dir === 'long' ? entry + Math.abs(sc.tpOffset) : entry - Math.abs(sc.tpOffset);
      view.trade = { dir, entry, sl, tp, idx: view.step, goodTiming };

      // Avanzar automáticamente las velas restantes en ráfaga suave o evaluar paso a paso
      if (view.step < sc.candles.length - 1) {
        while (view.step < sc.candles.length - 1 && !view.outcome) {
          view.step++;
          evaluateSimStep();
        }
      } else {
        evaluateSimStep();
      }
    }
    // Lab 3: Entrenador UI
    else if (act === 'lab-ui') {
      view = { name: 'lab-ui', i: 0, picked: null, score: 0, finished: false };
    } else if (act === 'ui-ans') {
      if (view.picked !== null) return;
      const idx = +t.dataset.i;
      view.picked = idx;
      if (idx === uiCases[view.i].correct) view.score++;
    } else if (act === 'next-ui') {
      if (view.i >= uiCases.length - 1) {
        view.finished = true;
        progress.labs.uiBest = Math.max(progress.labs.uiBest || 0, view.score);
        if (view.score >= 4) progress.labs.uiDone = true;
        save();
      } else {
        view.i++;
        view.picked = null;
      }
    }
    // Reset progreso
    else if (act === 'reset') {
      if (!confirm('¿Reiniciar todo tu progreso, XP y medallas de la Academia?')) return;
      progress = defaultProgress();
      save();
      view = { name: 'home' };
    }

    render();
  }

  function init() {
    document.addEventListener('click', onClick);
    if (/[?&]tour=1/.test(location.search)) view = { name: 'tour', i: 0, playing: false, voice: false };
    render();
  }

  window.Academy = { modules, clickChallenges, simScenarios, uiCases, renderChart, renderTimeline };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
