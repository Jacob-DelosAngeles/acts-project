/* ! plans.js | Project ACTS | Pedestrian Twin: floor plan drawing */

// A floor plan is the floor's outline seen from above, in metres, as the
// engine computed it ("started" event: extent, plan_poly). The edge
// farthest from the camera is at the top, so a plan reads the same way
// round as the camera view.

(() => {
  // Sequential blue ramp (dataviz reference, steps 100 -> 700).
  const RAMP = ['#cce3fd', '#b6d5f8', '#9dc8f7', '#84b9f3', '#6aabf1',
    '#519ced', '#338ced', '#257de0', '#2370cd', '#1b64be', '#1757ac',
    '#0f4a96', '#0e3d7e'];

  const hexA = (hex, alpha) => {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${alpha})`;
  };

  const plans = {RAMP};
  PED.plans = plans;

  plans.rampColor = (frac) => RAMP[Math.min(RAMP.length - 1,
      Math.max(0, Math.floor(frac * RAMP.length)))];

  /**
   * Sizes a canvas to its box at device resolution and fits the floor.
   * @param {HTMLCanvasElement} canvas - The plan canvas.
   * @param {Object} floor - {extent: [x0, y0, x1, y1], plan_poly}.
   * @return {Object} {ctx, s, cw, ch, px(x, y), toPlan(cx, cy)}.
   */
  plans.fit = function(canvas, floor) {
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.max(60, canvas.clientWidth);
    const ch = Math.max(60, canvas.clientHeight);
    if (canvas.width !== Math.round(cw * dpr) ||
        canvas.height !== Math.round(ch * dpr)) {
      canvas.width = Math.round(cw * dpr);
      canvas.height = Math.round(ch * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const [x0, y0, x1, y1] = floor.extent;
    const pad = 14;
    const foot = 22; // room for the scale bar
    const s = Math.min((cw - 2 * pad) / Math.max(x1 - x0, 1e-6),
        (ch - pad - foot) / Math.max(y1 - y0, 1e-6));
    const ox = (cw - s * (x1 - x0)) / 2 - s * x0;
    const oy = pad + ((ch - pad - foot) - s * (y1 - y0)) / 2 - s * y0;
    return {
      ctx, s, cw, ch,
      px: (x, y) => [ox + s * x, oy + s * y],
      toPlan: (cx, cy) => [(cx - ox) / s, (cy - oy) / s],
    };
  };

  const outline = (fit, poly) => {
    const {ctx} = fit;
    ctx.beginPath();
    poly.forEach(([x, y], i) => {
      const [px, py] = fit.px(x, y);
      if (i) {
        ctx.lineTo(px, py);
      } else {
        ctx.moveTo(px, py);
      }
    });
    ctx.closePath();
  };

  const niceStep = (span) => {
    const raw = span / 4;
    const pow = Math.pow(10, Math.floor(Math.log10(raw)));
    return [1, 2, 5, 10].map((m) => m * pow).find((v) => v >= raw);
  };

  /**
   * The empty plan: walkable outline, a metre grid and a scale bar.
   * @param {Object} fit - From plans.fit.
   * @param {Object} floor - The floor's plan geometry.
   * @param {string} color - The floor's colour.
   * @param {Object} opts - {tint: false} to leave the outline unfilled.
   */
  plans.base = function(fit, floor, color, opts) {
    opts = opts || {};
    const {ctx, cw, ch} = fit;
    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cw, ch);
    const [x0, y0, x1, y1] = floor.extent;
    const step = niceStep(Math.max(x1 - x0, y1 - y0));
    ctx.strokeStyle = '#f0f0f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) {
      const [a, b] = [fit.px(x, y0), fit.px(x, y1)];
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
    }
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) {
      const [a, b] = [fit.px(x0, y), fit.px(x1, y)];
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
    }
    ctx.stroke();
    outline(fit, floor.plan_poly);
    if (opts.tint !== false) {
      ctx.fillStyle = hexA(color, 0.07);
      ctx.fill();
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Scale bar, bottom left.
    const [sx, sy] = [12, ch - 9];
    const len = step * fit.s;
    ctx.strokeStyle = PED.INK_2;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(sx, sy - 4);
    ctx.lineTo(sx, sy);
    ctx.lineTo(sx + len, sy);
    ctx.lineTo(sx + len, sy - 4);
    ctx.stroke();
    ctx.fillStyle = PED.INK_2;
    ctx.font = '11px Roboto, sans-serif';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(`${step} m`, sx + len + 6, sy);
    ctx.textAlign = 'right';
    ctx.fillText('far side of the camera view ↑', cw - 8, 11);
    ctx.textAlign = 'left';
  };

  /**
   * Live people: short fading trails and a ringed dot each.
   * @param {Object} fit - From plans.fit.
   * @param {Object[]} people - [{id, x, y}] on this floor now.
   * @param {Map} trails - id -> [[t, x, y], ...] recent positions.
   * @param {string} color - The floor's colour.
   */
  plans.people = function(fit, people, trails, color) {
    const {ctx} = fit;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = hexA(color, 0.35);
    people.forEach((p) => {
      const trail = trails.get(p.id);
      if (!trail || trail.length < 2) {
        return;
      }
      ctx.beginPath();
      trail.forEach(([, x, y], i) => {
        const [px, py] = fit.px(x, y);
        if (i) {
          ctx.lineTo(px, py);
        } else {
          ctx.moveTo(px, py);
        }
      });
      ctx.stroke();
    });
    people.forEach((p) => {
      const [px, py] = fit.px(p.x, p.y);
      ctx.beginPath();
      ctx.arc(px, py, 5, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    });
  };

  /**
   * Heatmap cells inside the outline, on a shared scale.
   * @param {Object} fit - From plans.fit.
   * @param {Object} heat - {x0, y0, cell_m, nx, ny, grid}.
   * @param {Object} floor - The floor's plan geometry.
   * @param {number} max - The top of the colour scale.
   */
  plans.heat = function(fit, heat, floor, max) {
    const {ctx} = fit;
    ctx.save();
    outline(fit, floor.plan_poly);
    ctx.clip();
    const c = heat.cell_m * fit.s;
    for (let r = 0; r < heat.ny; r++) {
      for (let k = 0; k < heat.nx; k++) {
        const v = heat.grid[r][k];
        if (!(v > 0)) {
          continue;
        }
        const [px, py] = fit.px(heat.x0 + k * heat.cell_m,
            heat.y0 + r * heat.cell_m);
        ctx.fillStyle = plans.rampColor(v / max);
        ctx.fillRect(px, py, c + 0.5, c + 0.5);
      }
    }
    ctx.restore();
  };

  /**
   * The heat value under a canvas point.
   * @param {Object} fit - From plans.fit.
   * @param {Object} heat - The floor's heatmap.
   * @param {number} cx - Canvas x, CSS pixels.
   * @param {number} cy - Canvas y, CSS pixels.
   * @return {Object|null} {value, x, y} in metres, or null off the grid.
   */
  plans.heatAt = (fit, heat, cx, cy) => {
    const [x, y] = fit.toPlan(cx, cy);
    const k = Math.floor((x - heat.x0) / heat.cell_m);
    const r = Math.floor((y - heat.y0) / heat.cell_m);
    if (r < 0 || k < 0 || r >= heat.ny || k >= heat.nx) {
      return null;
    }
    return {value: heat.grid[r][k], x, y};
  };

  /**
   * Every tracked path on the floor, thin and translucent.
   * @param {Object} fit - From plans.fit.
   * @param {Object[]} paths - [{id, pts: [[x, y], ...]}].
   * @param {string} color - The floor's colour.
   */
  plans.paths = function(fit, paths, color) {
    const {ctx} = fit;
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = hexA(color, 0.4);
    paths.forEach((path) => {
      ctx.beginPath();
      path.pts.forEach(([x, y], i) => {
        const [px, py] = fit.px(x, y);
        if (i) {
          ctx.lineTo(px, py);
        } else {
          ctx.moveTo(px, py);
        }
      });
      ctx.stroke();
      const [ex, ey] = fit.px(...path.pts.at(-1));
      ctx.beginPath();
      ctx.arc(ex, ey, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    });
  };
})();
