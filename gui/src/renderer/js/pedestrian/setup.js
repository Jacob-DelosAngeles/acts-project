/* ! setup.js | Project ACTS | Pedestrian Twin: footage, floors, drawing */

(() => {
  const S = PED.state;
  const SETTINGS = ['ped-model', 'ped-tracker', 'ped-conf', 'ped-stride',
    'ped-pace', 'ped-blur', 'ped-save-video'];
  const MIN_POINTS = {floor: 4, zone: 3, line: 2};
  const SNAP_PX = 10; // closing click / vertex grab radius, screen pixels

  // What is being drawn: {kind, index, pts} or null.
  let draw = null;
  let hover = null; // last pointer position in video pixels
  let drag = null; // {shape, key, i} while moving a vertex
  let view = null; // image -> canvas mapping from the last render

  const canvas = PED.$('ped-canvas');
  const editable = () => S.phase === 'setup' || S.phase === 'done';

  // ── Footage ──────────────────────────────────────────────────────────

  const chooseVideo = async () => {
    const video = await window.actsPedestrian.chooseVideo();
    if (video) {
      await openVideo(video);
    }
  };

  // Reads a chosen video's still frame and restores its saved setup.
  const openVideo = async (video) => {
    PED.$('ped-video-meta').textContent = `Reading ${video.name}…`;
    let probe;
    try {
      probe = await window.actsPedestrian.probe(video.path);
    } catch (err) {
      PED.$('ped-video-meta').textContent = 'Could not read that video.';
      PED.toast(cleanError(err), true);
      return;
    }
    const img = new Image();
    img.src = `data:image/jpeg;base64,${probe.jpg}`;
    await img.decode();
    delete probe.jpg;
    Object.assign(S, {video, probe, frame: img});

    const saved = PED.loadSetup(video.path);
    S.floors = saved ? saved.floors : [];
    S.zones = saved ? saved.zones : [];
    S.lines = saved ? saved.lines : [];
    fillStrideOptions(probe.fps);
    if (saved && saved.settings) {
      Object.entries(saved.settings).forEach(([id, value]) => {
        const input = PED.$(id);
        if (!input) {
          return;
        }
        if (input.type === 'checkbox') {
          input.checked = Boolean(value);
        } else if ([...(input.options || [])].some((o) => o.value === value) ||
            !input.options) {
          input.value = value;
        }
      });
    }
    const mb = video.bytes / 1048576;
    PED.$('ped-video-meta').innerHTML =
      `<strong>${PED.esc(video.name)}</strong><br>` +
      `${probe.width}×${probe.height} · ${PED.num(probe.fps, 1)} fps · ` +
      `${probe.duration ? PED.clock(probe.duration) : 'unknown length'} · ` +
      `${PED.num(mb, mb < 10 ? 1 : 0)} MB` +
      (saved ? '<br>Restored the floors you drew for this video.' : '');
    PED.$('ped-canvas-empty').hidden = true;
    PED.$('ped-step-floors').dataset.locked = 'false';
    renderFloorCount();
    renderLists();
    PED.setView('setup');
    if (!S.floors.length) {
      setDrawBar('<strong>How many floors can you see?</strong> Pick a ' +
        'number in step 2.');
    } else {
      setDrawBar(null);
    }
    render();
    PED.fire('setup-changed');
  };

  const cleanError = (err) => String(err && err.message || err)
      .replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  PED.cleanError = cleanError;

  const fillStrideOptions = (fps) => {
    const select = PED.$('ped-stride');
    select.textContent = '';
    [1, 2, 3, 4, 5, 6, 10].filter((k) => fps / k >= 2).forEach((k) => {
      const rate = fps / k;
      select.append(PED.h('option', {value: String(k)},
          `${PED.num(rate, rate % 1 ? 1 : 0)} · ` +
          (k === 1 ? 'every frame' : `every ${k}${ordinal(k)} frame`)));
    });
    select.value = String(Math.max(1, Math.round(fps / 15)));
  };

  const ordinal = (n) => (n % 10 === 2 && n !== 12 ? 'nd' :
    n % 10 === 3 && n !== 13 ? 'rd' : 'th');

  // ── Floors ───────────────────────────────────────────────────────────

  const renderFloorCount = () => {
    const box = PED.$('ped-floor-count');
    box.textContent = '';
    for (let n = 1; n <= PED.MAX_FLOORS; n++) {
      box.append(PED.h('button', {
        'type': 'button', 'role': 'radio',
        'aria-checked': String(S.floors.length === n),
        'onclick': () => setFloorCount(n),
      }, String(n)));
    }
  };

  const setFloorCount = (n) => {
    if (!editable()) {
      return;
    }
    while (S.floors.length < n) {
      S.floors.push({name: `Floor ${S.floors.length + 1}`, poly: [],
        width_m: 20, depth_m: 10});
    }
    S.floors.length = n;
    if (draw && draw.kind === 'floor' && draw.index >= n) {
      draw = null;
    }
    renderFloorCount();
    renderLists();
    changed();
    const next = S.floors.findIndex((f) => f.poly.length < MIN_POINTS.floor);
    if (next >= 0 && !draw) {
      startDraw('floor', next);
    }
  };

  const shapeState = (poly, kind) => poly.length >= MIN_POINTS[kind] ?
    `Outlined · ${poly.length} points` : 'Not outlined yet';

  const renderLists = () => {
    const list = PED.$('ped-floor-list');
    list.textContent = '';
    S.floors.forEach((f, i) => {
      const ok = f.poly.length >= MIN_POINTS.floor;
      const drawing = draw && draw.kind === 'floor' && draw.index === i;
      const sizeInput = (key, label) => PED.h('input', {
        'type': 'number', 'min': '1', 'step': '0.5', 'value': f[key],
        'aria-label': `${f.name} ${label} in metres`,
        'oninput': (e) => {
          const v = parseFloat(e.target.value);
          if (v > 0) {
            f[key] = v;
            changed(false);
          }
        },
      });
      list.append(PED.h('li', {
        'class': `ped-floor${drawing ? ' is-drawing' : ''}`,
        'style': {'--c': PED.floorColor(i)},
      },
      PED.h('div', {'class': 'ped-floor__top'},
          PED.swatch(i),
          PED.h('input', {
            'class': 'ped-floor__name', 'value': f.name,
            'aria-label': `Name of floor ${i + 1}`,
            'oninput': (e) => {
              f.name = e.target.value.trim() || `Floor ${i + 1}`;
              changed(false);
            },
          }),
          PED.h('button', {
            'class': `ped-btn ped-btn--small ${drawing ? 'is-active' :
              'ped-btn--outline'}`,
            'type': 'button',
            'onclick': () => drawing ? finishDraw() : startDraw('floor', i),
          }, drawing ? 'Done' : ok ? 'Redraw' : 'Outline')),
      PED.h('div', {'class': `ped-floor__state${ok ? ' is-ok' : ''}`},
          drawing ? 'Drawing…' : shapeState(f.poly, 'floor')),
      PED.h('div', {
        'class': 'ped-floor__size',
        'title': 'The real width (left to right) and depth (near to far) ' +
          'of this outline. Rough is fine: it sets the plan\'s scale, ' +
          'walking speeds and densities.',
      }, 'Real size', sizeInput('width_m', 'width'), '×',
      sizeInput('depth_m', 'depth'), 'm')));
    });

    const extras = PED.$('ped-extra-list');
    extras.textContent = '';
    const row = (shape, kind, list, i) => {
      const drawing = draw && draw.kind === kind && draw.index === i;
      return PED.h('li', {},
          PED.h('span', {'class': 'material-icons-round',
            'aria-hidden': 'true'}, kind === 'zone' ? 'pentagon' :
            'horizontal_rule'),
          PED.h('input', {
            'value': shape.name, 'aria-label': `${kind} name`,
            'oninput': (e) => {
              shape.name = e.target.value.trim() || shape.name;
              changed(false);
            },
          }),
          PED.h('button', {
            'class': 'ped-iconbtn', 'type': 'button',
            'title': drawing ? 'Finish' : 'Redraw',
            'onclick': () => drawing ? finishDraw() : startDraw(kind, i),
          }, PED.h('span', {'class': 'material-icons-round'},
              drawing ? 'check' : 'edit')),
          PED.h('button', {
            'class': 'ped-iconbtn', 'type': 'button', 'title': 'Remove',
            'onclick': () => {
              if (draw && draw.kind === kind) {
                draw = null;
              }
              list.splice(i, 1);
              renderLists();
              changed();
            },
          }, PED.h('span', {'class': 'material-icons-round'}, 'delete')));
    };
    S.zones.forEach((z, i) => extras.append(row(z, 'zone', S.zones, i)));
    S.lines.forEach((l, i) => extras.append(row(l, 'line', S.lines, i)));
  };

  // ── Drawing ──────────────────────────────────────────────────────────

  const startDraw = (kind, index) => {
    if (!S.frame || !editable()) {
      return;
    }
    if (kind === 'zone' && index === undefined) {
      S.zones.push({name: `Zone ${S.zones.length + 1}`, poly: []});
      index = S.zones.length - 1;
      PED.$('ped-step-draw').querySelector('details').open = true;
    }
    if (kind === 'line' && index === undefined) {
      S.lines.push({name: `Line ${S.lines.length + 1}`, a: null, b: null});
      index = S.lines.length - 1;
      PED.$('ped-step-draw').querySelector('details').open = true;
    }
    draw = {kind, index, pts: []};
    canvas.classList.add('is-drawing');
    PED.setView('setup');
    drawHelp();
    renderLists();
    render();
  };

  const target = () => draw.kind === 'floor' ? S.floors[draw.index] :
    draw.kind === 'zone' ? S.zones[draw.index] : S.lines[draw.index];

  const finishDraw = () => {
    if (!draw) {
      return;
    }
    const shape = target();
    if (draw.pts.length >= MIN_POINTS[draw.kind]) {
      if (draw.kind === 'line') {
        shape.a = draw.pts[0];
        shape.b = draw.pts[1];
      } else {
        shape.poly = draw.pts;
      }
    } else if (draw.kind !== 'floor' && !hasGeometry(draw.kind, shape)) {
      // Abandoned new zone or line: drop the empty entry.
      (draw.kind === 'zone' ? S.zones : S.lines).splice(draw.index, 1);
    }
    const done = draw;
    draw = null;
    canvas.classList.remove('is-drawing');
    renderLists();
    changed();
    // Walk on to the next floor still to outline.
    if (done.kind === 'floor') {
      const next = S.floors.findIndex((f) =>
        f.poly.length < MIN_POINTS.floor);
      if (next >= 0) {
        startDraw('floor', next);
        return;
      }
    }
    setDrawBar(null);
    render();
  };

  const cancelDraw = () => {
    if (!draw) {
      return;
    }
    draw.pts = [];
    finishDraw();
  };

  const hasGeometry = (kind, shape) => kind === 'line' ?
    Boolean(shape.a && shape.b) : shape.poly.length >= MIN_POINTS[kind];

  const drawHelp = () => {
    if (!draw) {
      return;
    }
    const shape = target();
    const n = draw.pts.length;
    if (draw.kind === 'line') {
      setDrawBar(`<strong>${PED.esc(shape.name)}:</strong> click the two ` +
        `ends of the counting line (${n}/2). Crossings are counted ` +
        `<em>forward</em> in the arrow's direction. <kbd>Esc</kbd> cancels.`);
      return;
    }
    const what = draw.kind === 'floor' ?
      'the walkable floor (where feet touch it)' : 'the zone';
    const min = MIN_POINTS[draw.kind];
    setDrawBar(`<strong>${PED.esc(shape.name)}:</strong> click around ` +
      `${what}. ${n} point${n === 1 ? '' : 's'}` +
      (n >= min ? ' · click the first point or press <kbd>Enter</kbd> ' +
        'to close' : ` · at least ${min} needed`) +
      ' · <kbd>Backspace</kbd> or right-click undoes a point · ' +
      '<kbd>Esc</kbd> cancels.');
  };

  const setDrawBar = (html) => {
    const bar = PED.$('ped-draw-bar');
    if (html) {
      bar.innerHTML = html;
      return;
    }
    if (!S.frame) {
      bar.textContent = 'Choose a video to begin.';
    } else if (S.floors.some((f) => f.poly.length < MIN_POINTS.floor)) {
      bar.innerHTML = 'Press <strong>Outline</strong> next to a floor ' +
        'to draw it.';
    } else {
      bar.innerHTML = 'All floors outlined. Drag any point to adjust it, ' +
        'or press <strong>Start monitoring</strong>.';
    }
  };

  // Image <-> canvas coordinates (the frame is drawn "contain").
  const layout = () => {
    const dpr = window.devicePixelRatio || 1;
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    if (canvas.width !== Math.round(cw * dpr) ||
        canvas.height !== Math.round(ch * dpr)) {
      canvas.width = Math.round(cw * dpr);
      canvas.height = Math.round(ch * dpr);
    }
    const iw = S.probe.width;
    const ih = S.probe.height;
    const k = Math.min(cw / iw, ch / ih);
    const ox = (cw - iw * k) / 2;
    const oy = (ch - ih * k) / 2;
    return {dpr, cw, ch, k, ox, oy,
      toCanvas: ([u, v]) => [ox + u * k, oy + v * k],
      toImage: (x, y) => [
        Math.round(Math.min(iw, Math.max(0, (x - ox) / k)) * 10) / 10,
        Math.round(Math.min(ih, Math.max(0, (y - oy) / k)) * 10) / 10,
      ]};
  };

  const hexA = (hex, a) => {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
  };

  const tracePoly = (ctx, pts, close) => {
    ctx.beginPath();
    pts.forEach((p, i) => {
      const [x, y] = view.toCanvas(p);
      if (i) {
        ctx.lineTo(x, y);
      } else {
        ctx.moveTo(x, y);
      }
    });
    if (close) {
      ctx.closePath();
    }
  };

  const label = (ctx, text, [x, y], color) => {
    ctx.font = '500 12px Roboto, sans-serif';
    const w = ctx.measureText(text).width + 12;
    // Keep the tag on screen when its anchor is at the picture's edge.
    x = Math.max(4, Math.min(x, view.cw - w - 4));
    y = Math.max(22, Math.min(y, view.ch - 4));
    ctx.fillStyle = 'rgba(11, 20, 32, 0.78)';
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(x, y - 18, w, 18, 4) :
      ctx.rect(x, y - 18, w, 18);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillText(text, x + 6, y - 5);
    if (color) {
      ctx.fillStyle = color;
      ctx.fillRect(x, y - 18, 3, 18);
    }
  };

  const vertex = (ctx, p, color, big) => {
    const [x, y] = view.toCanvas(p);
    ctx.beginPath();
    ctx.arc(x, y, big ? 7 : 4.5, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = color;
    ctx.stroke();
  };

  const arrowLine = (ctx, a, b, name, active) => {
    const [ax, ay] = view.toCanvas(a);
    const [bx, by] = view.toCanvas(b);
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(11, 20, 32, 0.7)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
    ctx.strokeStyle = active ? '#ffd54f' : '#ffffff';
    ctx.lineWidth = 3;
    ctx.stroke();
    // Forward = the right-hand side walking from a to b, on screen.
    const len = Math.hypot(bx - ax, by - ay) || 1;
    const nx = -(by - ay) / len;
    const ny = (bx - ax) / len;
    const mx = (ax + bx) / 2;
    const my = (ay + by) / 2;
    const tip = [mx + nx * 26, my + ny * 26];
    ctx.beginPath();
    ctx.moveTo(mx, my);
    ctx.lineTo(...tip);
    ctx.moveTo(tip[0] - nx * 8 + ny * 6, tip[1] - ny * 8 - nx * 6);
    ctx.lineTo(...tip);
    ctx.lineTo(tip[0] - nx * 8 - ny * 6, tip[1] - ny * 8 + nx * 6);
    ctx.stroke();
    label(ctx, `${name} · arrow = forward`, [ax + 6, ay - 6]);
  };

  const render = () => {
    const ctx = canvas.getContext('2d');
    if (!S.frame) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    view = layout();
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    ctx.clearRect(0, 0, view.cw, view.ch);
    ctx.drawImage(S.frame, view.ox, view.oy, S.probe.width * view.k,
        S.probe.height * view.k);

    S.floors.forEach((f, i) => {
      if (draw && draw.kind === 'floor' && draw.index === i) {
        return;
      }
      if (f.poly.length < 3) {
        return;
      }
      const color = PED.floorColor(i);
      tracePoly(ctx, f.poly, true);
      ctx.fillStyle = hexA(color, 0.16);
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = color;
      ctx.stroke();
      if (editable() && !draw) {
        f.poly.forEach((p) => vertex(ctx, p, color));
      }
      const top = f.poly.reduce((a, b) => (b[1] < a[1] ? b : a));
      label(ctx, f.name, view.toCanvas(top), color);
    });
    S.zones.forEach((z, i) => {
      if ((draw && draw.kind === 'zone' && draw.index === i) ||
          z.poly.length < 3) {
        return;
      }
      tracePoly(ctx, z.poly, true);
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.setLineDash([]);
      if (editable() && !draw) {
        z.poly.forEach((p) => vertex(ctx, p, '#9e9e9e'));
      }
      label(ctx, z.name, view.toCanvas(z.poly[0]));
    });
    S.lines.forEach((l, i) => {
      if ((draw && draw.kind === 'line' && draw.index === i) ||
          !l.a || !l.b) {
        return;
      }
      arrowLine(ctx, l.a, l.b, l.name, false);
      if (editable() && !draw) {
        [l.a, l.b].forEach((p) => vertex(ctx, p, '#9e9e9e'));
      }
    });

    if (draw) {
      const color = draw.kind === 'floor' ? PED.floorColor(draw.index) :
        '#ffd54f';
      const pts = hover ? [...draw.pts, hover] : draw.pts;
      if (draw.kind === 'line') {
        if (pts.length === 2) {
          arrowLine(ctx, pts[0], pts[1], target().name, true);
        }
      } else if (pts.length >= 2) {
        tracePoly(ctx, pts, false);
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = color;
        ctx.stroke();
        if (draw.pts.length >= 3) {
          tracePoly(ctx, pts, true);
          ctx.fillStyle = hexA(color, 0.12);
          ctx.fill();
        }
      }
      draw.pts.forEach((p, i) => vertex(ctx, p, color,
          i === 0 && nearFirst()));
    }
  };

  const nearFirst = () => draw && hover && draw.kind !== 'line' &&
    draw.pts.length >= MIN_POINTS[draw.kind] &&
    dist(view.toCanvas(draw.pts[0]), view.toCanvas(hover)) <= SNAP_PX;

  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  const pointer = (e) => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  // The vertex under the pointer, for dragging.
  const grab = (cx, cy) => {
    const shapes = [
      ...S.floors.map((f) => ({shape: f, key: 'poly'})),
      ...S.zones.map((z) => ({shape: z, key: 'poly'})),
      ...S.lines.flatMap((l) => [{shape: l, key: 'a'}, {shape: l, key: 'b'}]),
    ];
    for (const s of shapes) {
      const pts = s.key === 'poly' ? s.shape.poly : [s.shape[s.key]];
      for (let i = 0; i < pts.length; i++) {
        if (pts[i] && dist(view.toCanvas(pts[i]), [cx, cy]) <= SNAP_PX) {
          return {...s, i};
        }
      }
    }
    return null;
  };

  canvas.addEventListener('mousedown', (e) => {
    if (!S.frame || !view || e.button !== 0) {
      return;
    }
    const [cx, cy] = pointer(e);
    const p = view.toImage(cx, cy);
    if (draw) {
      if (nearFirst()) {
        finishDraw();
        return;
      }
      const last = draw.pts.at(-1);
      if (last && dist(view.toCanvas(last), [cx, cy]) < 3) {
        // A double-click lands twice: close instead of adding a duplicate.
        if (draw.pts.length >= MIN_POINTS[draw.kind]) {
          finishDraw();
        }
        return;
      }
      draw.pts.push(p);
      if (draw.kind === 'line' && draw.pts.length === 2) {
        finishDraw();
        return;
      }
      drawHelp();
      render();
      return;
    }
    if (editable()) {
      drag = grab(cx, cy);
    }
  });

  canvas.addEventListener('mousemove', (e) => {
    if (!S.frame || !view) {
      return;
    }
    const [cx, cy] = pointer(e);
    hover = view.toImage(cx, cy);
    if (drag) {
      if (drag.key === 'poly') {
        drag.shape.poly[drag.i] = hover;
      } else {
        drag.shape[drag.key] = hover;
      }
      render();
      return;
    }
    canvas.style.cursor = draw ? 'crosshair' :
      editable() && grab(cx, cy) ? 'grab' : 'default';
    if (draw) {
      render();
    }
  });

  window.addEventListener('mouseup', () => {
    if (drag) {
      drag = null;
      changed();
    }
  });

  canvas.addEventListener('mouseleave', () => {
    hover = null;
    if (draw) {
      render();
    }
  });

  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (draw && draw.pts.length) {
      draw.pts.pop();
      drawHelp();
      render();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (!draw || e.target.matches('input, select, textarea')) {
      return;
    }
    if (e.key === 'Escape') {
      cancelDraw();
    } else if (e.key === 'Enter') {
      finishDraw();
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      draw.pts.pop();
      drawHelp();
      render();
    }
  });

  new ResizeObserver(() => render()).observe(PED.$('ped-canvas-wrap'));
  PED.on('view', (name) => {
    if (name === 'setup') {
      requestAnimationFrame(render);
    }
  });

  // ── Readiness & persistence ──────────────────────────────────────────

  const ready = () => Boolean(S.video) && S.floors.length > 0 &&
    S.floors.every((f) => f.poly.length >= MIN_POINTS.floor);

  const changed = (rerender) => {
    PED.saveSetup();
    if (rerender !== false) {
      render();
    }
    PED.$('ped-step-draw').dataset.locked = String(!S.floors.length);
    PED.$('ped-step-run').dataset.locked = String(!S.floors.length);
    PED.fire('setup-changed');
  };

  /** @return {Object} The engine run config for the current setup. */
  const config = () => ({
    video: S.video.path,
    floors: S.floors.map((f) => ({name: f.name, poly: f.poly,
      width_m: f.width_m, depth_m: f.depth_m})),
    zones: S.zones.filter((z) => z.poly.length >= MIN_POINTS.zone),
    lines: S.lines.filter((l) => l.a && l.b),
    model: PED.$('ped-model').value,
    tracker: PED.$('ped-tracker').value,
    conf: parseFloat(PED.$('ped-conf').value) || 0.3,
    stride: parseInt(PED.$('ped-stride').value, 10) || 1,
    pace: PED.$('ped-pace').value,
    blur_heads: PED.$('ped-blur').checked,
    save_video: PED.$('ped-save-video').checked,
  });

  SETTINGS.forEach((id) => {
    const input = PED.$(id);
    input.dataset.setting = 'true';
    input.addEventListener('change', () => PED.saveSetup());
  });
  PED.$('ped-choose-video').addEventListener('click', () => {
    if (editable()) {
      chooseVideo();
    }
  });
  PED.$('ped-add-zone').addEventListener('click', () => startDraw('zone'));
  PED.$('ped-add-line').addEventListener('click', () => startDraw('line'));
  PED.on('phase', () => {
    const lock = !editable();
    ['ped-step-video', 'ped-step-floors', 'ped-step-draw'].forEach((id) => {
      PED.$(id).dataset.locked = String(lock ||
        (id !== 'ped-step-video' && !S.video) ||
        (id === 'ped-step-draw' && !S.floors.length));
    });
    if (lock && draw) {
      cancelDraw();
    }
    render();
  });

  PED.setup = {ready, config, render, openVideo, MIN_POINTS};
})();
