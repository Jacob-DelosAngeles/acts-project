/* ! live.js | Project ACTS | Pedestrian Twin: the live monitor */

(() => {
  const S = PED.state;
  const TRAIL_SEC = 4; // how much recent path each dot drags behind it
  const BIN_SEC = 0.5; // live chart resolution

  let plans = []; // [{canvas, count, floor, index}]
  let kpis = null; // {floors: [{value, sub}], total, totalSub, lines}
  let trails = new Map(); // id -> {f, pts: [[t, x, y], ...]}
  let people = [];
  let lastT = 0;
  let series = null; // {t: [], present: [[]]} in BIN_SEC steps
  let bin = null; // {t, n, sums}
  let drawQueued = false;
  let chartAt = 0;

  const feed = PED.$('ped-feed-img');

  const reset = () => {
    trails = new Map();
    people = [];
    lastT = 0;
    series = {t: [], present: S.run.floors.map(() => [])};
    bin = null;
    feed.removeAttribute('src');
    PED.$('ped-progress-bar').style.width = '0';
  };

  const buildPlans = () => {
    const box = PED.$('ped-live-plans');
    box.textContent = '';
    plans = S.run.floors.map((floor, i) => {
      const canvas = PED.h('canvas', {'aria-label': `${floor.name} plan`});
      const count = PED.h('span', {'class': 'ped-plan__count'});
      box.append(PED.h('div', {'class': 'ped-plan',
        'style': {'--c': PED.floorColor(i)}},
      PED.h('div', {'class': 'ped-plan__head'}, PED.swatch(i), floor.name,
          count), canvas));
      return {canvas, count, floor, index: i};
    });
  };

  const buildKpis = () => {
    const box = PED.$('ped-kpis');
    box.textContent = '';
    const tile = (labelNode, sub) => {
      const value = PED.h('div', {'class': 'ped-kpi__value'}, '0');
      const subEl = PED.h('div', {'class': 'ped-kpi__sub'}, sub);
      box.append(PED.h('div', {'class': 'ped-kpi'},
          PED.h('div', {'class': 'ped-kpi__label'}, labelNode), value,
          subEl));
      return {value, sub: subEl};
    };
    kpis = {
      total: tile(['All floors now'], '0 people tracked so far'),
      floors: S.run.floors.map((f, i) => tile([PED.swatch(i), f.name],
          '0 tracked so far')),
      lines: (S.runConfig.lines || []).map((l) => tile(
          [PED.h('span', {'class': 'material-icons-round'},
              'horizontal_rule'), l.name], '0 forward · 0 back')),
    };
  };

  const onStarted = (event) => {
    S.run = event;
    reset();
    buildPlans();
    buildKpis();
    PED.$('ped-live-badge').textContent = 'Live';
    PED.$('ped-live-badge').classList.add('is-live');
    PED.$('ped-live-status').textContent = `Monitoring ${S.video.name}`;
    PED.setView('live');
    queueDraw(true);
  };

  const onTick = (event) => {
    if (!S.run) {
      return;
    }
    if (event.jpg) {
      feed.src = `data:image/jpeg;base64,${event.jpg}`;
    }
    const dur = S.probe && S.probe.duration;
    PED.$('ped-live-clock').textContent = PED.clock(event.t) +
      (dur ? ` / ${PED.clock(dur)}` : '');
    if (event.progress !== null && event.progress !== undefined) {
      PED.$('ped-progress-bar').style.width =
        `${Math.min(100, event.progress * 100).toFixed(1)}%`;
    }
    PED.$('ped-live-status').textContent =
      `Monitoring ${S.video.name} · ${PED.num(event.fps, 1)} frames/s`;

    const now = event.now.reduce((a, b) => a + b, 0);
    kpis.total.value.textContent = PED.num(now);
    kpis.total.sub.textContent = `${PED.num(event.unique_all)} tracked ` +
      `so far · ${event.off_floor} off the floors`;
    kpis.floors.forEach((k, i) => {
      k.value.textContent = PED.num(event.now[i]);
      k.sub.textContent = `${PED.num(event.unique[i])} tracked so far`;
    });
    kpis.lines.forEach((k, i) => {
      const [fwd, back] = event.lines[i] || [0, 0];
      k.value.textContent = PED.num(fwd + back);
      k.sub.textContent = `${fwd} forward · ${back} back`;
    });
    plans.forEach((p) => {
      p.count.innerHTML = `<strong>${event.now[p.index]}</strong> now`;
    });

    // Trails: recent positions per person, restarted on a floor change.
    people = event.people;
    lastT = event.t;
    people.forEach((p) => {
      let trail = trails.get(p.id);
      if (!trail || trail.f !== p.f) {
        trail = {f: p.f, pts: []};
        trails.set(p.id, trail);
      }
      trail.pts.push([event.t, p.x, p.y]);
      while (trail.pts.length && trail.pts[0][0] < event.t - TRAIL_SEC) {
        trail.pts.shift();
      }
    });
    trails.forEach((trail, id) => {
      if (!trail.pts.length || trail.pts.at(-1)[0] < event.t - TRAIL_SEC) {
        trails.delete(id);
      }
    });

    // Chart: mean people per floor in BIN_SEC steps.
    const t = Math.floor(event.t / BIN_SEC) * BIN_SEC;
    if (bin && bin.t !== t) {
      series.t.push(bin.t);
      bin.sums.forEach((sum, i) => series.present[i].push(sum / bin.n));
      bin = null;
    }
    if (!bin) {
      bin = {t, n: 0, sums: event.now.map(() => 0)};
    }
    bin.n += 1;
    event.now.forEach((v, i) => {
      bin.sums[i] += v;
    });
    queueDraw(false);
  };

  const queueDraw = (chartNow) => {
    if (chartNow) {
      chartAt = 0;
    }
    if (drawQueued) {
      return;
    }
    drawQueued = true;
    requestAnimationFrame(() => {
      drawQueued = false;
      drawPlans();
      if (performance.now() - chartAt > 500) {
        chartAt = performance.now();
        drawChart();
      }
    });
  };

  const drawPlans = () => {
    const tails = new Map();
    trails.forEach((trail, id) => tails.set(id, trail.pts));
    plans.forEach((p) => {
      const fit = PED.plans.fit(p.canvas, p.floor);
      PED.plans.base(fit, p.floor, PED.floorColor(p.index));
      PED.plans.people(fit, people.filter((q) => q.f === p.index), tails,
          PED.floorColor(p.index));
    });
  };

  const drawChart = () => {
    if (!S.run || !series) {
      return;
    }
    PED.lineChart(PED.$('ped-live-chart'), {
      t: series.t,
      series: S.run.floors.map((f, i) => ({name: f.name,
        color: PED.floorColor(i), values: series.present[i]})),
    }, {unit: 'people', digits: 1, label: 'People on each floor over time',
      emptyText: 'The chart starts after the first second of footage.'});
  };

  const onStatus = (event) => {
    PED.$('ped-live-status').textContent = event.message;
  };

  const onFinished = () => {
    PED.$('ped-live-badge').textContent = 'Ended';
    PED.$('ped-live-badge').classList.remove('is-live');
    if (bin) {
      series.t.push(bin.t);
      bin.sums.forEach((sum, i) => series.present[i].push(sum / bin.n));
      bin = null;
    }
    // Leave the last positions up, without trails, and the full chart.
    trails = new Map();
    queueDraw(true);
  };

  new ResizeObserver(() => {
    if (S.run) {
      queueDraw(true);
    }
  }).observe(PED.$('ped-view-live'));
  PED.on('view', (name) => {
    if (name === 'live' && S.run) {
      queueDraw(true);
    }
  });

  PED.live = {onStarted, onTick, onStatus, onFinished,
    lastT: () => lastT};
})();
