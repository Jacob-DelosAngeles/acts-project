/* ! pedestrian.js | Project ACTS | github.com/project-acts */

// Runs the pedestrian engine (pedestrian/engine/acts_pedestrian.py) for the
// Pedestrian Twin window. The engine prints one JSON event per line on
// stdout; live ones are forwarded to the window as they arrive, so the
// sandboxed renderer never touches files or processes itself.

const {ipcMain, app, dialog, shell, BrowserWindow} = require('electron');
const {spawn} = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const SCRIPT_NAME = 'acts_pedestrian.py';
const VIDEO_EXTENSIONS = ['mp4', 'mov', 'avi', 'mkv', 'mpg', 'mpeg', 'm4v',
  'wmv', 'webm'];
// Imports torch and probes the GPU: a cold start can take a while.
const CHECK_TIMEOUT_MS = 3 * 60 * 1000;
const PROBE_TIMEOUT_MS = 60 * 1000;
// After "stop", the engine still writes the analytics for what it saw.
const STOP_GRACE_MS = 3 * 60 * 1000;
const STDERR_LINES_KEPT = 60;

let active = null; // {proc, sender, outDir}
const checkCache = new Map(); // python path -> check result

const settingsPath = () =>
  path.join(app.getPath('userData'), 'pedestrian-settings.json');

const loadSettings = () => {
  try {
    return JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
  } catch (err) {
    return {};
  }
};

const saveSettings = (settings) => {
  fs.mkdirSync(path.dirname(settingsPath()), {recursive: true});
  fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2));
};

/** @return {string|null} The engine script, packaged or from the repo. */
function resolveScript() {
  const candidates = [
    path.join(process.resourcesPath || '', 'engine', SCRIPT_NAME),
    path.join(app.getAppPath(), '..', 'pedestrian', 'engine', SCRIPT_NAME),
  ];
  return candidates.find((c) => c && fs.existsSync(c)) || null;
}

/**
 * The Python that runs the engine: one with ultralytics, torch and OpenCV.
 * ACTS_PED_PYTHON wins, then the one chosen in the app, then a virtualenv
 * at pedestrian/.venv in the repo.
 * @return {Object} {path, source}: the interpreter found, or path null.
 */
function resolvePython() {
  const bin = process.platform === 'win32' ?
    path.join('Scripts', 'python.exe') : path.join('bin', 'python');
  const env = process.env.ACTS_PED_PYTHON;
  if (env && fs.existsSync(env)) {
    return {path: env, source: 'ACTS_PED_PYTHON'};
  }
  const chosen = loadSettings().pythonPath;
  if (chosen && fs.existsSync(chosen)) {
    return {path: chosen, source: 'chosen in the app'};
  }
  const repoVenv = path.join(
      app.getAppPath(), '..', 'pedestrian', '.venv', bin);
  if (fs.existsSync(repoVenv)) {
    return {path: repoVenv, source: 'pedestrian/.venv'};
  }
  return {path: null, source: ''};
}

const modelsDir = () => {
  const dir = path.join(app.getPath('userData'), 'pedestrian-models');
  fs.mkdirSync(dir, {recursive: true});
  return dir;
};

const runsDir = () => path.join(app.getPath('documents'), 'ACTS Pedestrian');

/**
 * Starts the engine with arguments; stdout lines arrive parsed.
 * @param {string[]} args - Engine command and its arguments.
 * @param {Function} onEvent - Called with each parsed event.
 * @return {{proc: Object, stderr: string[]}} The process and its log tail.
 */
function spawnEngine(args, onEvent) {
  const python = resolvePython().path;
  const script = resolveScript();
  if (!python) {
    throw new Error('No Python for the pedestrian engine is set up yet.');
  }
  if (!script) {
    throw new Error(`The engine script ${SCRIPT_NAME} is missing.`);
  }
  // -I: ignore PYTHON* variables and the user site, and keep the script's
  // folder off sys.path, so nothing local can shadow a library.
  const proc = spawn(python, ['-I', '-u', script, ...args], {
    cwd: modelsDir(), // the detector weights download here
    windowsHide: true,
  });
  const stderr = [];
  readline.createInterface({input: proc.stdout}).on('line', (line) => {
    if (!line.trim()) {
      return;
    }
    let event = null;
    try {
      event = JSON.parse(line);
    } catch (err) {
      stderr.push(line);
      return;
    }
    onEvent(event);
  });
  readline.createInterface({input: proc.stderr}).on('line', (line) => {
    // Progress bars redraw with carriage returns; keep the last state.
    const text = line.split('\r').pop().replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
    if (text.trim()) {
      stderr.push(text);
      if (stderr.length > STDERR_LINES_KEPT) {
        stderr.shift();
      }
    }
  });
  return {proc, stderr};
}

/**
 * Runs a short engine command and resolves with the event of one type.
 * @param {string[]} args - Engine command and its arguments.
 * @param {string} type - The event type that carries the answer.
 * @param {number} timeoutMs - Give up after this long.
 * @return {Promise<Object>} That event.
 */
function engineOnce(args, type, timeoutMs) {
  return new Promise((resolve, reject) => {
    let answer = null;
    let failure = null;
    let started;
    try {
      started = spawnEngine(args, (event) => {
        if (event.type === type) {
          answer = event;
        } else if (event.type === 'error') {
          failure = event.message;
        }
      });
    } catch (err) {
      reject(err);
      return;
    }
    const timer = setTimeout(() => started.proc.kill(), timeoutMs);
    started.proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    started.proc.on('close', (code) => {
      clearTimeout(timer);
      if (answer) {
        resolve(answer);
      } else {
        const tail = started.stderr.slice(-6).join('\n');
        reject(new Error(failure ||
          `The engine stopped (code ${code}).${tail ? '\n' + tail : ''}`));
      }
    });
  });
}

const status = async (recheck) => {
  const python = resolvePython();
  const result = {
    python: python.path, source: python.source,
    script: resolveScript(), runsDir: runsDir(), running: Boolean(active),
    check: null,
  };
  if (!python.path || !result.script) {
    return result;
  }
  if (recheck || !checkCache.has(python.path)) {
    try {
      checkCache.set(python.path,
          await engineOnce(['check'], 'check', CHECK_TIMEOUT_MS));
    } catch (err) {
      checkCache.set(python.path, {ok: false, missing: [], error: err.message});
    }
  }
  result.check = checkCache.get(python.path);
  return result;
};

const stamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_` +
    `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

const insideRuns = (target) => {
  const rel = path.relative(runsDir(), path.resolve(target));
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/**
 * Starts a monitoring run; events go to the window that asked.
 * @param {Object} sender - The requesting webContents.
 * @param {Object} config - The engine run config (without out_dir).
 * @return {{outDir: string}} Where the run writes its outputs.
 */
function startRun(sender, config) {
  if (active) {
    throw new Error('A run is already in progress.');
  }
  if (!config || !config.video || !fs.existsSync(config.video)) {
    throw new Error('Choose a video first.');
  }
  const stem = path.parse(config.video).name
      .replace(/[^\w.-]+/g, '_').slice(0, 60);
  const outDir = path.join(runsDir(), `${stamp()}_${stem}`);
  fs.mkdirSync(outDir, {recursive: true});
  const cfgPath = path.join(outDir, 'run-config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({...config, out_dir: outDir},
      null, 2));

  const send = (event) => {
    if (!sender.isDestroyed()) {
      sender.send('ped:event', event);
    }
  };
  let finished = false;
  const started = spawnEngine(['run', cfgPath], (event) => {
    if (event.type === 'done' || event.type === 'error') {
      finished = true;
    }
    send(event);
  });
  active = {proc: started.proc, sender, outDir, stopTimer: null};
  const onGone = () => stopRun(true);
  sender.once('destroyed', onGone);

  started.proc.on('error', (err) => {
    finished = true;
    send({type: 'error', message: err.message});
  });
  started.proc.on('close', (code) => {
    if (active && active.stopTimer) {
      clearTimeout(active.stopTimer);
    }
    active = null;
    if (!sender.isDestroyed()) {
      sender.removeListener('destroyed', onGone);
    }
    if (!finished) {
      send({type: 'error', message: `The engine stopped (code ${code}).\n` +
        started.stderr.slice(-8).join('\n')});
    }
    send({type: 'exit', code});
  });
  return {outDir};
}

/**
 * Asks the run to stop; it still writes analytics for what it processed.
 * @param {boolean} now - Kill at once (window closed / app quitting).
 */
function stopRun(now) {
  if (!active) {
    return;
  }
  const {proc} = active;
  if (now) {
    proc.kill();
    return;
  }
  try {
    proc.stdin.write('stop\n');
  } catch (err) {
    proc.kill();
    return;
  }
  active.stopTimer = setTimeout(() => proc.kill(), STOP_GRACE_MS);
}

/** Registers the Pedestrian Twin IPC handlers with the main process. */
exports.register = function() {
  ipcMain.handle('ped:status', (event, recheck) => status(Boolean(recheck)));

  ipcMain.handle('ped:choose-python', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const res = await dialog.showOpenDialog(win, {
      title: 'Choose the Python that has ultralytics installed',
      properties: ['openFile'],
      filters: process.platform === 'win32' ?
        [{name: 'Python', extensions: ['exe']}] : [],
    });
    if (res.canceled || !res.filePaths.length) {
      return status(false);
    }
    saveSettings({...loadSettings(), pythonPath: res.filePaths[0]});
    return status(true);
  });

  ipcMain.handle('ped:choose-video', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const res = await dialog.showOpenDialog(win, {
      title: 'Choose CCTV footage',
      properties: ['openFile'],
      filters: [{name: 'Video', extensions: VIDEO_EXTENSIONS}],
    });
    if (res.canceled || !res.filePaths.length) {
      return null;
    }
    const file = res.filePaths[0];
    return {path: file, name: path.basename(file),
      bytes: fs.statSync(file).size};
  });

  ipcMain.handle('ped:probe', (event, videoPath) => {
    if (typeof videoPath !== 'string' || !fs.existsSync(videoPath)) {
      throw new Error('That video no longer exists.');
    }
    return engineOnce(['probe', videoPath], 'probe', PROBE_TIMEOUT_MS);
  });

  ipcMain.handle('ped:start', (event, config) =>
    startRun(event.sender, config));
  ipcMain.handle('ped:stop', () => stopRun(false));

  // Only folders and files this feature wrote can be opened from the page.
  ipcMain.handle('ped:open-path', (event, target) => {
    if (typeof target !== 'string' || !insideRuns(target) ||
        !fs.existsSync(target)) {
      throw new Error('Not a pedestrian output.');
    }
    return shell.openPath(target);
  });

  app.on('before-quit', () => stopRun(true));
};
