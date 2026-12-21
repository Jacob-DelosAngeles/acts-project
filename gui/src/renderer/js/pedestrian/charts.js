/* ! charts.js | Project ACTS | Pedestrian Twin: SVG charts */

// Charts follow the ACTS dataviz rules: one y-axis, 2px lines, recessive
// grid, a legend for two or more series plus direct labels at the line
// ends (four series or fewer), text in ink rather than series colour, and
// a crosshair tooltip on hover.

(() => {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs) => {
    const node = document.createElementNS(NS, tag);
    Object.entries(attrs || {}).forEach(([k, v]) => node.setAttribute(k, v));
    return node;
  };

  const niceMax = (v) => {
    if (!(v > 0)) {
      return 1;
    }
    const pow = Math.pow(10, Math.floor(Math.log10(v)));
    const n = v / pow;
    const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
    return step * pow;
  };

  const ticks = (max, count) => {
    const raw = max / count;
    const pow = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * pow)
        .find((s) => s >= raw) || raw;
    const out = [];
    for (let v = 0; v <= max + 1e-9; v += step) {
      out.push(Math.round(v * 1000) / 1000);
    }
    return out;
  };

  // Averages points into at most `cols` columns so long runs stay light.
  const thin = (t, values, cols) => {
    if (t.length <= cols) {
      return {t, values};
    }
    const per = t.length / cols;
    const nt = [];
    const nv = values.map(() => []);
    for (let c = 0; c < cols; c++) {
      const a = Math.floor(c * per);
      const b = Math.max(a + 1, Math.floor((c + 1) * per));
      nt.push(t[Math.floor((a + b - 1) / 2)]);
      values.forEach((series, s) => {
        let sum = 0;
        for (let i = a; i < b; i++) {
          sum += series[i];
        }
        nv[s].push(sum / (b - a));
      });
    }
    return {t: nt, values: nv};
  };

  /**
   * A line chart of counts over time.
   * @param {HTMLElement} box - The container; its size sets the chart's.
   * @param {Object} data - {t: number[], series: [{name, color, values}]}.
   * @param {Object} opts - {unit: 'people', digits: 1, emptyText}.
   */
  PED.lineChart = function(box, data, opts) {
    opts = opts || {};
    box.textContent = '';
    const series = data.series || [];
    const W = Math.max(200, box.clientWidth);
    const legendH = series.length > 1 ? 20 : 0;
    const H = Math.max(120, box.clientHeight - legendH);
    if (series.length > 1) {
      box.append(PED.h('div', {'class': 'ped-legend'}, series.map((s) =>
        PED.h('span', {},
            PED.h('span', {'class': 'ped-swatch', 'style': {'--c': s.color}}),
            s.name))));
    }
    const root = svg('svg', {'width': W, 'height': H, 'role': 'img',
      'aria-label': opts.label || 'Line chart'});
    box.append(root);
    if (!data.t || data.t.length < 2) {
      const msg = svg('text', {'x': W / 2, 'y': H / 2, 'text-anchor': 'middle',
        'fill': PED.INK_2, 'font-size': 12});
      msg.textContent = opts.emptyText || 'Waiting for data…';
      root.append(msg);
      return;
    }
    const direct = series.length <= 4;
    const longest = Math.max(...series.map((s) => s.name.length));
    const m = {l: 34, r: direct ? Math.min(110, 18 + longest * 6.4) : 12,
      t: 8, b: 22};
    const pw = W - m.l - m.r;
    const ph = H - m.t - m.b;
    const d = thin(data.t, series.map((s) => s.values), Math.max(40, pw / 2));
    const t0 = d.t[0];
    const t1 = d.t[d.t.length - 1] || t0 + 1;
    const ymax = niceMax(Math.max(1, ...d.values.flat()));
    const x = (t) => m.l + (t1 > t0 ? (t - t0) / (t1 - t0) : 0) * pw;
    const y = (v) => m.t + ph - (v / ymax) * ph;

    ticks(ymax, 4).forEach((v) => {
      root.append(svg('line', {'x1': m.l, 'x2': m.l + pw, 'y1': y(v),
        'y2': y(v), 'stroke': v === 0 ? '#bdbdbd' : '#ececec',
        'stroke-width': 1}));
      const label = svg('text', {'x': m.l - 6, 'y': y(v) + 4,
        'text-anchor': 'end', 'fill': PED.INK_2, 'font-size': 11});
      label.textContent = PED.num(v, v % 1 ? 1 : 0);
      root.append(label);
    });
    const xticks = 5;
    for (let i = 0; i <= xticks; i++) {
      const t = t0 + (t1 - t0) * i / xticks;
      const label = svg('text', {'x': x(t), 'y': H - 6,
        'text-anchor': i === 0 ? 'start' : i === xticks ? 'end' : 'middle',
        'fill': PED.INK_2, 'font-size': 11});
      label.textContent = PED.clock(t);
      root.append(label);
    }

    series.forEach((s, si) => {
      const pts = d.t.map((t, i) => `${x(t).toFixed(1)},` +
        `${y(d.values[si][i]).toFixed(1)}`);
      root.append(svg('polyline', {'points': pts.join(' '), 'fill': 'none',
        'stroke': s.color, 'stroke-width': 2, 'stroke-linejoin': 'round',
        'stroke-linecap': 'round'}));
    });

    if (direct) {
      // End labels, nudged apart so they never overlap.
      const ends = series.map((s, si) => ({s, y: y(d.values[si].at(-1))}))
          .sort((a, b) => a.y - b.y);
      for (let i = 1; i < ends.length; i++) {
        ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 13);
      }
      const over = ends.length ? ends.at(-1).y - (m.t + ph) : 0;
      if (over > 0) {
        ends.forEach((e) => {
          e.y -= over;
        });
      }
      ends.forEach((e) => {
        root.append(svg('rect', {'x': m.l + pw + 6, 'y': e.y - 4, 'width': 8,
          'height': 8, 'rx': 2, 'fill': e.s.color}));
        const label = svg('text', {'x': m.l + pw + 18, 'y': e.y + 4,
          'fill': PED.INK, 'font-size': 11.5});
        label.textContent = e.s.name;
        root.append(label);
      });
    }

    // Hover: crosshair, a ringed dot per series, and one tooltip.
    const cross = svg('line', {'y1': m.t, 'y2': m.t + ph, 'stroke': '#9e9e9e',
      'stroke-width': 1, 'visibility': 'hidden'});
    root.append(cross);
    const dots = series.map((s) => {
      const c = svg('circle', {'r': 4, 'fill': s.color, 'stroke': '#fff',
        'stroke-width': 2, 'visibility': 'hidden'});
      root.append(c);
      return c;
    });
    const hit = svg('rect', {'x': m.l, 'y': m.t, 'width': pw, 'height': ph,
      'fill': 'transparent'});
    root.append(hit);
    const unit = opts.unit || '';
    const digits = opts.digits === undefined ? 1 : opts.digits;
    const show = (clientX, clientY) => {
      const r = root.getBoundingClientRect();
      const px = clientX - r.left;
      let i = 0;
      let best = Infinity;
      d.t.forEach((t, k) => {
        const dist = Math.abs(x(t) - px);
        if (dist < best) {
          best = dist;
          i = k;
        }
      });
      cross.setAttribute('x1', x(d.t[i]));
      cross.setAttribute('x2', x(d.t[i]));
      cross.setAttribute('visibility', 'visible');
      dots.forEach((dot, si) => {
        dot.setAttribute('cx', x(d.t[i]));
        dot.setAttribute('cy', y(d.values[si][i]));
        dot.setAttribute('visibility', 'visible');
      });
      PED.tip.show(`<div class="ped-tt-head">${PED.clock(d.t[i])}</div>` +
        series.map((s, si) => PED.tipRow(s.color, s.name,
            `${PED.num(d.values[si][i], digits)} ${unit}`)).join(''),
      clientX, clientY);
      box.dataset.hoverX = clientX;
      box.dataset.hoverY = clientY;
    };
    hit.addEventListener('mousemove', (e) => show(e.clientX, e.clientY));
    hit.addEventListener('mouseleave', () => {
      cross.setAttribute('visibility', 'hidden');
      dots.forEach((dot) => dot.setAttribute('visibility', 'hidden'));
      PED.tip.hide();
      delete box.dataset.hoverX;
    });
    // A live chart redraws under a resting pointer: keep the tooltip.
    if (box.dataset.hoverX && box.matches(':hover')) {
      show(Number(box.dataset.hoverX), Number(box.dataset.hoverY));
    }
  };

  /**
   * Horizontal bars, one per row, with the value at the bar's end.
   * @param {HTMLElement} box - The container.
   * @param {Object[]} rows - [{name, color, value, text, tip}].
   * @param {Object} opts - {max, label}.
   */
  PED.barChart = function(box, rows, opts) {
    opts = opts || {};
    box.textContent = '';
    const W = Math.max(220, box.clientWidth);
    const bar = 18;
    const gap = 12;
    const nameW = Math.min(150, 16 + Math.max(...rows.map((r) =>
      r.name.length)) * 6.6);
    const valueW = 64;
    const H = rows.length * (bar + gap) + 4;
    const root = svg('svg', {'width': W, 'height': H, 'role': 'img',
      'aria-label': opts.label || 'Bar chart'});
    box.append(root);
    const max = opts.max || Math.max(1e-9, ...rows.map((r) => r.value));
    const pw = W - nameW - valueW;
    rows.forEach((r, i) => {
      const top = i * (bar + gap) + 2;
      const name = svg('text', {'x': 0, 'y': top + bar / 2 + 4,
        'fill': PED.INK, 'font-size': 12});
      name.textContent = r.name;
      root.append(name);
      const w = Math.max(0, (r.value / max) * pw);
      // Square at the baseline, 4px round at the data end.
      const rr = Math.min(4, w / 2);
      const x0 = nameW;
      const path = `M${x0},${top}H${x0 + w - rr}` +
        `Q${x0 + w},${top} ${x0 + w},${top + rr}V${top + bar - rr}` +
        `Q${x0 + w},${top + bar} ${x0 + w - rr},${top + bar}H${x0}Z`;
      root.append(svg('path', {'d': path, 'fill': r.color}));
      const value = svg('text', {'x': x0 + w + 6, 'y': top + bar / 2 + 4,
        'fill': PED.INK, 'font-size': 12, 'font-weight': 500});
      value.textContent = r.text;
      root.append(value);
      const hit = svg('rect', {'x': 0, 'y': top - gap / 2, 'width': W,
        'height': bar + gap, 'fill': 'transparent'});
      hit.addEventListener('mousemove', (e) =>
        PED.tip.show(r.tip, e.clientX, e.clientY));
      hit.addEventListener('mouseleave', () => PED.tip.hide());
      root.append(hit);
    });
  };
})();
