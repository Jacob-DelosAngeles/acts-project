/* ! core.js | Project ACTS | Pedestrian Twin: shared state and helpers */

/* eslint no-unused-vars: off */

const PED = {
  // The dataviz categorical palette in its fixed order: a floor keeps its
  // colour in the camera view, on its plan and in every chart.
  FLOOR_COLORS: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac',
    '#008a17'],
  MAX_FLOORS: 6,
  INK: '#191919',
  INK_2: '#666666',
  GRID: '#d9d9d9',

  state: {
    video: null, // {path, name, bytes}
    probe: null, // {width, height, fps, frames, duration}
    frame: null, // HTMLImageElement: the still the floors are drawn on
    floors: [], // [{name, poly: [[u, v], ...], width_m, depth_m}]
    zones: [], // [{name, poly}]
    lines: [], // [{name, a: [u, v], b: [u, v]}]
    phase: 'setup', // setup | live | analysing | done
    run: null, // the engine's "started" event
    summary: null, // the engine's analytics, from "done"
    outDir: null,
  },
};

PED.$ = (id) => document.getElementById(id);

/**
 * Builds an element.
 * @param {string} tag - Tag name.
 * @param {Object} attrs - Attributes; "class", "style", "dataset" and on*
 *     handlers are understood.
 * @param {...(Node|string)} children - Child nodes or text.
 * @return {HTMLElement} The element.
 */
PED.h = function(tag, attrs, ...children) {
  const node = document.createElement(tag);
  Object.entries(attrs || {}).forEach(([key, value]) => {
    if (value === null || value === undefined || value === false) {
      return;
    }
    if (key === 'class') {
      node.className = value;
    } else if (key === 'style') {
      // Custom properties (--c) need setProperty; Object.assign skips them.
      Object.entries(value).forEach(([prop, v]) => {
        if (prop.startsWith('--')) {
          node.style.setProperty(prop, v);
        } else {
          node.style[prop] = v;
        }
      });
    } else if (key === 'dataset') {
      Object.assign(node.dataset, value);
    } else if (key.startsWith('on')) {
      node.addEventListener(key.slice(2), value);
    } else {
      node.setAttribute(key, value === true ? '' : value);
    }
  });
  children.flat().forEach((child) => {
    if (child !== null && child !== undefined && child !== false) {
      node.append(child instanceof Node ? child : String(child));
    }
  });
  return node;
};

PED.floorColor = (i) => PED.FLOOR_COLORS[i % PED.FLOOR_COLORS.length];

PED.swatch = (i) => PED.h('span', {
  'class': 'ped-swatch', 'style': {'--c': PED.floorColor(i)},
  'aria-hidden': 'true',
});

PED.esc = (text) => String(text).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;',
}[c]));

PED.clock = (sec) => {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
};

PED.num = (value, digits) => {
  if (value === null || value === undefined || !isFinite(value)) {
    return '–';
  }
  return Number(value).toLocaleString(undefined, {
    minimumFractionDigits: digits || 0, maximumFractionDigits: digits || 0,
  });
};

// ── Toast & tooltip ────────────────────────────────────────────────────

let toastTimer = null;
PED.toast = (message, isError, ms) => {
  const node = PED.$('ped-toast');
  node.textContent = message;
  node.classList.toggle('is-error', Boolean(isError));
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    node.hidden = true;
  }, ms || (isError ? 9000 : 4000));
};

PED.tip = {
  show(html, x, y) {
    const node = PED.$('ped-tooltip');
    node.innerHTML = html;
    node.hidden = false;
    const r = node.getBoundingClientRect();
    const left = x + 14 + r.width > window.innerWidth ? x - r.width - 14 :
      x + 14;
    const top = Math.min(y + 14, window.innerHeight - r.height - 6);
    node.style.left = `${Math.max(4, left)}px`;
    node.style.top = `${Math.max(4, top)}px`;
  },
  hide() {
    PED.$('ped-tooltip').hidden = true;
  },
};

// A tooltip row: colour swatch, name, value.
PED.tipRow = (color, name, value) =>
  `<div class="ped-tt-row"><span class="ped-swatch" ` +
  `style="--c:${color}"></span>${PED.esc(name)}<b>${value}</b></div>`;

// ── Views ──────────────────────────────────────────────────────────────

PED.setView = (name) => {
  document.querySelectorAll('.ped-tab').forEach((tab) => {
    const on = tab.dataset.view === name;
    tab.classList.toggle('is-active', on);
    tab.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('.ped-view').forEach((view) => {
    view.classList.toggle('is-active', view.id === `ped-view-${name}`);
  });
  PED.fire('view', name);
};

PED.setPhase = (phase) => {
  PED.state.phase = phase;
  const pill = PED.$('ped-state');
  pill.dataset.state = phase === 'setup' ? 'idle' : phase;
  pill.textContent = {setup: 'Idle', live: 'Live', analysing: 'Analysing',
    done: 'Done'}[phase];
  PED.fire('phase', phase);
};

// ── A tiny event bus between the page's modules ────────────────────────

const listeners = {};
PED.on = (name, fn) => {
  (listeners[name] = listeners[name] || []).push(fn);
};
PED.fire = (name, payload) => {
  (listeners[name] || []).forEach((fn) => fn(payload));
};

// ── Remembering a video's setup ────────────────────────────────────────

const SETUP_KEY = 'acts-ped-setup:';

PED.saveSetup = () => {
  const s = PED.state;
  if (!s.video) {
    return;
  }
  const settings = {};
  document.querySelectorAll('[data-setting]').forEach((input) => {
    settings[input.id] = input.type === 'checkbox' ? input.checked :
      input.value;
  });
  localStorage.setItem(SETUP_KEY + s.video.path, JSON.stringify({
    floors: s.floors, zones: s.zones, lines: s.lines, settings,
  }));
};

PED.loadSetup = (videoPath) => {
  try {
    return JSON.parse(localStorage.getItem(SETUP_KEY + videoPath));
  } catch (err) {
    return null;
  }
};
