/* ! results.js | Project ACTS | Pedestrian Twin: analytics after a run */

(() => {
  const S = PED.state;
  const h = PED.h;
  let redraws = []; // canvas/chart painters to repeat on resize

  const card = (title, sub, ...body) => h('section', {'class': 'ped-card'},
      h('h3', {}, title, sub ? h('span', {'class': 'ped-muted'},
          ` · ${sub}`) : null), ...body);

  const table = (head, rows) => h('div', {'class': 'ped-table-wrap'},
      h('table', {'class': 'ped-table'},
          h('thead', {}, h('tr', {}, head.map((c) => h('th', {}, c)))),
          h('tbody', {}, rows.map((r) => h('tr', {},
              r.map((c) => h('td', {}, c)))))));

  const floorName = (i, name) => [PED.swatch(i), name];

  const render = (summary) => {
    S.summary = summary;
    redraws = [];
    const root = PED.$('ped-results');
    root.textContent = '';
    const floors = summary.floors;
    const meta = summary.meta;
    const geo = S.run.floors;

    // ── Headline ───────────────────────────────────────────────────────
    const ranked = floors.map((f, i) => ({...f, i}))
        .sort((a, b) => b.share_pct - a.share_pct);
    const top = ranked[0];
    const openBtn = (label, icon, target) => h('button', {
      'class': 'ped-btn ped-btn--outline', 'type': 'button',
      'onclick': async () => {
        const err = await window.actsPedestrian.openPath(target);
        if (err) {
          PED.toast(err, true);
        }
      },
    }, h('span', {'class': 'material-icons-round'}, icon), label);
    const sep = summary.out_dir.includes('\\') ? '\\' : '/';
    const hasVideo = (summary.files || []).includes('annotated.mp4');
    const anyone = summary.totals.people_on_floors > 0;
    root.append(h('div', {'class': 'ped-res-grid'},
        h('section', {'class': 'ped-card ped-hero is-wide'},
            h('div', {'class': 'ped-hero__value'},
                anyone ? `${PED.num(top.share_pct)}%` : '0'),
            h('div', {'class': 'ped-hero__text'}, anyone ? [
              'of the time people spent on the floors in view was on ',
              h('strong', {}, top.floor), '.',
              ranked[1] ? ` Next: ${ranked[1].floor} ` +
                `(${PED.num(ranked[1].share_pct)}%).` : '',
              h('br'),
            ] : ['Nobody was tracked on the outlined floors. Check the ' +
              'outlines trace the floor where feet are.', h('br')],
            `${PED.clock(summary.totals.analysed_sec)} of footage · ` +
            `${PED.num(summary.totals.people_on_floors)} people tracked ` +
            `on floors (${PED.num(summary.totals.raw_track_ids)} track ` +
            `IDs in all) · ${PED.num(meta.frames_processed)} frames in ` +
            `${PED.clock(meta.elapsed_sec)}`),
            h('div', {'class': 'ped-hero__actions'},
                hasVideo ? openBtn('Annotated video', 'smart_display',
                    summary.out_dir + sep + 'annotated.mp4') : null,
                openBtn('Output folder', 'folder_open', summary.out_dir)))));

    if (meta.stopped_early) {
      root.append(h('div', {'class': 'ped-note'}, 'Monitoring was stopped ' +
        `early, at ${PED.clock(meta.end_frame / meta.fps)}. These results ` +
        'cover the footage up to that point.'));
    }
    root.append(h('div', {'class': 'ped-note'}, 'People are counted by ' +
      'track ID. Someone hidden for a moment (behind a pillar or another ' +
      'shopper) can come back with a new ID and be counted twice, so ' +
      '"people tracked" is an upper bound. Person-time and people ' +
      'present at once are not affected. Use the manual check at the ' +
      'bottom to see how far off the counts are for your footage.'));

    // ── Share and time ─────────────────────────────────────────────────
    const shareBox = h('div', {'class': 'ped-chart',
      'style': {minHeight: `${floors.length * 30 + 8}px`}});
    const timeBox = h('div', {'class': 'ped-chart',
      'style': {height: '240px'}});
    root.append(h('div', {'class': 'ped-res-grid'},
        card('Share of person-time by floor', 'which floor holds people',
            shareBox),
        card('People on each floor over time', 'average present', timeBox)));
    redraws.push(() => PED.barChart(shareBox, floors.map((f, i) => ({
      name: f.floor, color: PED.floorColor(i), value: f.share_pct,
      text: `${PED.num(f.share_pct)}%`,
      tip: `<div class="ped-tt-head">${PED.esc(f.floor)}</div>` +
        PED.tipRow(PED.floorColor(i), 'Share', `${PED.num(f.share_pct, 1)}%`) +
        `<div class="ped-tt-row">Person-seconds<b>` +
        `${PED.num(f.person_seconds)}</b></div>` +
        `<div class="ped-tt-row">Present on average<b>` +
        `${PED.num(f.mean_present, 1)}</b></div>`,
    })), {max: 100, label: 'Share of person-time by floor'}));
    redraws.push(() => PED.lineChart(timeBox, {
      t: summary.series.t,
      series: floors.map((f, i) => ({name: f.floor, color: PED.floorColor(i),
        values: summary.series.present[i]})),
    }, {unit: 'people', digits: 1,
      label: 'People on each floor over time'}));

    // ── Floor table (also the table view of both charts) ───────────────
    root.append(h('div', {'class': 'ped-res-grid'}, h('div',
        {'class': 'is-wide'}, card('Floors', 'the numbers behind the charts',
            table(['Floor', 'Area m²', 'People', 'Visits', 'Person-s',
              'Share', 'Avg present', 'Most at once', 'Peak per m²',
              'Median stay s', 'P90 stay s', 'Walk m/s'],
            floors.map((f, i) => [floorName(i, f.floor), PED.num(f.area_m2),
              PED.num(f.unique_people), PED.num(f.visits),
              PED.num(f.person_seconds), `${PED.num(f.share_pct, 1)}%`,
              PED.num(f.mean_present, 2), PED.num(f.peak_present),
              PED.num(f.peak_density_per_m2, 3),
              PED.num(f.median_dwell_sec, 1), PED.num(f.p90_dwell_sec, 1),
              PED.num(f.median_walk_speed_ms, 2)]))))));

    // ── Heatmaps and paths, one small multiple per floor ───────────────
    // One colour scale for all floors, topped at the 95th percentile of
    // occupied cells: a single crowded spot would otherwise wash out the
    // rest. Busier cells show in the darkest step; hover gives the value.
    const occupied = summary.heatmaps.flatMap((m) => m.grid.flat())
        .filter((v) => v > 0).sort((a, b) => a - b);
    const heatMax = occupied.length ?
      Math.max(1e-9, occupied[Math.floor(0.95 * (occupied.length - 1))]) : 1;
    const capped = occupied.length && occupied.at(-1) > heatMax;
    const heatRow = h('div', {'class': 'ped-smalls'});
    const pathRow = h('div', {'class': 'ped-smalls'});
    summary.heatmaps.forEach((heat, i) => {
      const hc = h('canvas', {'aria-label': `${heat.floor} heatmap`});
      const pc = h('canvas', {'aria-label': `${heat.floor} walking paths`});
      heatRow.append(h('div', {'class': 'ped-small'},
          h('h4', {}, PED.swatch(i), heat.floor), hc));
      const paths = summary.trajectories[i] || [];
      pathRow.append(h('div', {'class': 'ped-small'},
          h('h4', {}, PED.swatch(i), heat.floor, h('span',
              {'class': 'ped-muted'}, ` · ${paths.length} ` +
              `path${paths.length === 1 ? '' : 's'}`)), pc));
      let fit = null;
      redraws.push(() => {
        fit = PED.plans.fit(hc, geo[i]);
        PED.plans.base(fit, geo[i], PED.floorColor(i), {tint: false});
        PED.plans.heat(fit, heat, geo[i], heatMax);
        const pf = PED.plans.fit(pc, geo[i]);
        PED.plans.base(pf, geo[i], PED.floorColor(i));
        PED.plans.paths(pf, paths, PED.floorColor(i));
      });
      hc.addEventListener('mousemove', (e) => {
        if (!fit) {
          return;
        }
        const r = hc.getBoundingClientRect();
        const hit = PED.plans.heatAt(fit, heat, e.clientX - r.left,
            e.clientY - r.top);
        if (!hit) {
          PED.tip.hide();
          return;
        }
        PED.tip.show(`<div class="ped-tt-head">${PED.esc(heat.floor)} · ` +
          `${PED.num(hit.x, 1)} m, ${PED.num(hit.y, 1)} m</div>` +
          `<div class="ped-tt-row">Person-seconds per m²<b>` +
          `${PED.num(hit.value, 2)}</b></div>`, e.clientX, e.clientY);
      });
      hc.addEventListener('mouseleave', () => PED.tip.hide());
    });
    root.append(h('div', {'class': 'ped-res-grid'},
        h('div', {'class': 'is-wide'}, card('Where people spend time',
            'person-seconds per m², one scale for every floor', heatRow,
            h('div', {'class': 'ped-heat-legend'}, '0',
                h('span', {'class': 'ped-heat-legend__bar'}),
                `${capped ? '≥ ' : ''}${PED.num(heatMax, 1)} ` +
                'person-seconds per m²'))),
        h('div', {'class': 'is-wide'}, card('Walking paths',
            'each line is one tracked person; the dot is where they were ' +
            'last seen', pathRow))));

    // ── Movement between floors, zones, lines ──────────────────────────
    const tr = summary.transitions;
    const moved = tr.matrix.flat().some((v) => v > 0);
    const grid = [];
    grid.push(card('Moves between floors', 'from row to column',
        table(['From \\ to', ...tr.floors], tr.matrix.map((row, i) =>
          [floorName(i, tr.floors[i]), ...row.map((v) => PED.num(v))])),
        moved ? null : h('p', {'class': 'ped-muted'}, 'No one was seen ' +
          'changing floors. That usually happens on escalators or stairs ' +
          'out of view, and a person on an escalator stands on neither ' +
          'outline.')));
    if (summary.lines.length) {
      grid.push(card('Counting lines', 'forward is the arrow\'s direction',
          table(['Line', 'Forward', 'Back', 'Total'], summary.lines.map(
              (l) => [l.line, PED.num(l.forward), PED.num(l.backward),
                PED.num(l.total)]))));
    }
    if (summary.zones.length) {
      grid.push(card('Zones', 'visits of a second or more',
          table(['Zone', 'Floor', 'Area m²', 'Visits', 'People',
            'Median stay s', '90th pct stay s'], summary.zones.map((z) =>
            [z.zone, z.floor || '–', PED.num(z.area_m2, 1), PED.num(z.visits),
              PED.num(z.unique_people), PED.num(z.median_dwell_sec, 1),
              PED.num(z.p90_dwell_sec, 1)]))));
      const od = summary.zone_od;
      if (od.zones.length > 1) {
        grid.push(card('Moves between zones', 'from row to column',
            table(['From \\ to', ...od.zones], od.matrix.map((row, i) =>
              [od.zones[i], ...row.map((v) => PED.num(v))]))));
      }
    }
    root.append(h('div', {'class': 'ped-res-grid'}, grid));

    // ── Manual check ───────────────────────────────────────────────────
    const checks = [
      ...floors.map((f, i) => ({label: floorName(i, f.floor),
        engine: f.unique_people, what: 'people'})),
      ...summary.lines.map((l) => ({label: l.line, engine: l.total,
        what: 'crossings'})),
    ];
    const rows = checks.map((c) => {
      const out = h('span', {}, '–');
      const input = h('input', {
        'type': 'number', 'min': '0', 'step': '1',
        'aria-label': `Your count for ${c.label}`,
        'oninput': () => {
          const mine = parseFloat(input.value);
          if (!(mine >= 0)) {
            out.textContent = '–';
            return;
          }
          const diff = c.engine - mine;
          out.textContent = mine > 0 ?
            `${diff >= 0 ? '+' : ''}${PED.num(diff)} ` +
            `(${diff >= 0 ? '+' : ''}${PED.num(100 * diff / mine, 0)}%)` :
            `${diff >= 0 ? '+' : ''}${PED.num(diff)}`;
        },
      });
      return [c.label, c.what, PED.num(c.engine), input, out];
    });
    root.append(h('div', {'class': 'ped-res-grid'}, h('div',
        {'class': 'is-wide'}, card('Manual check', 'count a stretch of the ' +
          'footage yourself and compare', table(['Floor or line', 'Counts',
          'Engine', 'Your count', 'Engine minus yours'], rows)))));

    // ── Files ──────────────────────────────────────────────────────────
    root.append(h('div', {'class': 'ped-res-grid'}, h('div',
        {'class': 'is-wide'}, card('Saved files', summary.out_dir,
            h('ul', {'class': 'ped-files'},
                (summary.files || []).map((f) => h('li', {}, f)))))));

    PED.$('ped-view-results').scrollTop = 0;
    requestAnimationFrame(paint);
  };

  const paint = () => {
    if (PED.$('ped-view-results').classList.contains('is-active')) {
      redraws.forEach((fn) => fn());
    }
  };

  new ResizeObserver(() => paint()).observe(PED.$('ped-view-results'));
  PED.on('view', (name) => {
    if (name === 'results') {
      requestAnimationFrame(paint);
    }
  });

  PED.results = {render};
})();
