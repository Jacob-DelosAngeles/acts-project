/* ! app.js | Project ACTS | Pedestrian Twin: engine, start/stop, events */

(() => {
  const S = PED.state;
  const api = window.actsPedestrian;
  let engine = null; // last status from the main process
  let gotDone = false;

  if (!api) {
    PED.$('ped-engine-label').textContent = 'Open this page from ACTS';
    PED.toast('This page needs the ACTS desktop app.', true, 60000);
    return;
  }

  // ── Engine status ────────────────────────────────────────────────────

  const engineOk = () => Boolean(engine && engine.check && engine.check.ok);

  const showEngine = (status) => {
    engine = status;
    const button = PED.$('ped-engine');
    const label = PED.$('ped-engine-label');
    button.dataset.ok = String(engineOk());
    if (!status.python) {
      label.textContent = 'Set up the engine: choose Python';
    } else if (!status.script) {
      label.textContent = 'Engine script missing';
    } else if (!engineOk()) {
      label.textContent = 'Engine needs attention';
    } else {
      const c = status.check;
      label.textContent = `Engine ready · ${c.cuda ?
        c.gpu.replace(/^NVIDIA (GeForce )?/, '') : 'CPU only'}`;
    }
    updateStart();
  };

  const explainEngine = () => {
    if (!engine) {
      return;
    }
    if (engineOk()) {
      const c = engine.check;
      PED.toast(`Python ${c.python} (${engine.source})\n${engine.python}\n` +
        `ultralytics ${c.ultralytics} · torch ${c.torch} · OpenCV ` +
        `${c.cv2}\n${c.cuda ? `GPU: ${c.gpu}` : 'No GPU: detection runs ' +
        'on the CPU and is much slower.'}\nOutputs go to ${engine.runsDir}`,
      false, 9000);
      return;
    }
    if (engine.check && !engine.check.ok) {
      PED.toast(`This Python can't run the engine.\n` +
        (engine.check.missing.length ? `Missing: ` +
          `${engine.check.missing.join(', ')}` : engine.check.error || '') +
        `\nChoose a Python that has ultralytics installed.`, true);
    }
    choosePython();
  };

  const choosePython = async () => {
    PED.$('ped-engine-label').textContent = 'Checking the engine…';
    try {
      showEngine(await api.choosePython());
    } catch (err) {
      PED.toast(PED.cleanError(err), true);
    }
  };

  PED.$('ped-engine').addEventListener('click', explainEngine);

  // ── Start & stop ─────────────────────────────────────────────────────

  const updateStart = () => {
    const button = PED.$('ped-start');
    const hint = PED.$('ped-start-hint');
    const idle = S.phase === 'setup' || S.phase === 'done';
    let why = '';
    if (!S.video) {
      why = 'Choose a video and outline every floor to start.';
    } else if (!S.floors.length) {
      why = 'Say how many floors are in view (step 2).';
    } else if (!PED.setup.ready()) {
      const left = S.floors.filter((f) => f.poly.length <
        PED.setup.MIN_POINTS.floor).map((f) => f.name);
      why = `Outline ${left.join(', ')} to start.`;
    } else if (!engine) {
      why = 'Checking the engine…';
    } else if (!engineOk()) {
      why = 'The engine is not set up: use the button at the top right.';
    }
    button.disabled = Boolean(why) || !idle;
    hint.textContent = idle ? why ||
      'Detection, tracking and the floor plans run live; the analytics ' +
      'follow when the footage ends or you stop.' :
      S.phase === 'live' ? 'Stopping keeps everything seen so far.' :
      'Working out the analytics…';
  };

  const start = async () => {
    const config = PED.setup.config();
    S.runConfig = config;
    S.summary = null;
    gotDone = false;
    PED.$('ped-start').classList.add('hidden');
    PED.$('ped-stop').classList.remove('hidden');
    PED.$('ped-stop').disabled = false;
    document.querySelector('.ped-tab[data-view="results"]').disabled = true;
    PED.setPhase('live');
    PED.$('ped-live-status').textContent = 'Starting the engine…';
    PED.$('ped-live-badge').textContent = 'Starting';
    PED.setView('live');
    try {
      const res = await api.start(config);
      S.outDir = res.outDir;
    } catch (err) {
      PED.toast(PED.cleanError(err), true);
      finish();
      PED.setPhase('setup');
    }
  };

  const stop = async () => {
    PED.$('ped-stop').disabled = true;
    PED.$('ped-live-status').textContent =
      'Stopping… the analytics still run on what was seen.';
    PED.setPhase('analysing');
    await api.stop();
  };

  const finish = () => {
    PED.$('ped-start').classList.remove('hidden');
    PED.$('ped-stop').classList.add('hidden');
    updateStart();
  };

  PED.$('ped-start').addEventListener('click', start);
  PED.$('ped-stop').addEventListener('click', stop);

  // ── Engine events ────────────────────────────────────────────────────

  api.onEvent((event) => {
    switch (event.type) {
      case 'started':
        PED.live.onStarted(event);
        break;
      case 'tick':
        PED.live.onTick(event);
        break;
      case 'status':
        PED.live.onStatus(event);
        if (/^Detection done/.test(event.message)) {
          PED.setPhase('analysing');
          PED.live.onFinished();
        }
        break;
      case 'done':
        gotDone = true;
        PED.live.onFinished();
        PED.results.render(event.summary);
        PED.setPhase('done');
        document.querySelector('.ped-tab[data-view="results"]')
            .disabled = false;
        PED.$('ped-live-status').textContent = 'Finished. The results are ' +
          'in the Results tab.';
        PED.setView('results');
        break;
      case 'error':
        PED.toast(`The engine stopped: ${event.message}`, true, 15000);
        PED.$('ped-live-status').textContent = event.message;
        if (S.run) {
          PED.live.onFinished();
        }
        break;
      case 'exit':
        if (!gotDone) {
          PED.setPhase(S.summary ? 'done' : 'setup');
        }
        finish();
        break;
      default:
        break;
    }
  });

  // ── Tabs ─────────────────────────────────────────────────────────────

  document.querySelectorAll('.ped-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      if (!tab.disabled) {
        PED.setView(tab.dataset.view);
      }
    });
  });

  PED.on('setup-changed', updateStart);
  PED.on('phase', updateStart);

  api.status(false).then(showEngine).catch((err) => {
    PED.$('ped-engine-label').textContent = 'Engine unavailable';
    PED.toast(PED.cleanError(err), true);
  });
  updateStart();
})();
