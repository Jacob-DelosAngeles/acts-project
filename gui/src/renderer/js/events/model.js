/* ! events/model.js | Project ACTS | github.com/project-acts */

document.addEventListener('DOMContentLoaded', () => {
  runModelOnModelButtonClick();
});

/**
 * Wires the "Run Model" button: POST the uploaded survey CSV straight to the
 * API's /models/run, stash the returned model summaries, then open the
 * Outputs page to render them. No cloud storage is involved — the CSV goes
 * from the local blob directly to the server.
 */
function runModelOnModelButtonClick() {
  let running = false;

  ACTS.ui.runModelButton.on('click', async () => {
    // A second click while the models fit would start a second run.
    if (running) {
      return;
    }

    const surveyUrl = localStorage.getItem('SURVEY_FILE_URL');
    if (!surveyUrl) {
      ACTS.ui.statusSnackbar.labelText =
          'Please upload a Survey Input file first.';
      ACTS.ui.statusSnackbar.open();
      return;
    }

    running = true;
    const progress = startRunProgress();
    let useLocal = false;

    try {
      // Prefer the bundled engine: it fits the models on this machine's
      // CPU, which is several times faster than the hosted API and keeps
      // the survey data on the user's machine. Fall back to the API if no
      // engine shipped with this build (e.g. running from source).
      useLocal = Boolean(window.actsEngine) &&
          await window.actsEngine.isAvailable();
      progress.setDetail(useLocal ?
          'Fitting on this computer. Usually about half a minute.' :
          'Fitting on the server. This can take a couple of minutes.');

      const blob = await (await fetch(surveyUrl)).blob();
      const payload = useLocal ?
          await window.actsEngine.runModels(await blob.text()) :
          await runModelsOnServer(blob);

      localStorage.setItem(
          ACTS.store.MODEL_RESULTS_KEY,
          JSON.stringify(payload.results || {}),
      );

      progress.finish('Models done. Opening the outputs…');
      window.open(ACTS.pages.OUTPUTS_PAGE_FILE);
    } catch (err) {
      console.error('Model run failed:', err);
      progress.close();
      ACTS.ui.statusSnackbar.labelText = useLocal ?
          'Model run failed. Please check the input data and try again.' :
          'Model run failed. Check your connection and try again.';
      ACTS.ui.statusSnackbar.open();
    } finally {
      running = false;
    }
  });
}

/**
 * Shows the model-run progress panel with a running clock, and turns the
 * Run Model button into a disabled "Running..." state until the run ends.
 * The engine reports no intermediate progress, so the bar is indeterminate
 * and the clock is the proof that work is still going on.
 * @return {{setDetail: Function, finish: Function, close: Function}}
 *     Controls for the panel.
 */
function startRunProgress() {
  const panel = document.getElementById('acts-run-progress');
  const title = panel.querySelector('.acts-run-progress__title');
  const detail = document.getElementById('acts-run-progress-detail');
  const elapsed = document.getElementById('acts-run-progress-elapsed');
  const button = ACTS.ui.runModelButton;
  const label = button.find('.mdc-fab__label');
  const icon = button.find('.mdc-fab__icon');
  const originalLabel = label.text();
  const originalIcon = icon.text();
  const startedAt = Date.now();

  const tick = () => {
    const seconds = Math.floor((Date.now() - startedAt) / 1000);
    const minutes = Math.floor(seconds / 60);
    elapsed.textContent =
        minutes + ':' + String(seconds % 60).padStart(2, '0');
  };

  panel.classList.remove('hidden', 'is-done');
  title.textContent = 'Running models…';
  detail.textContent = 'Starting…';
  tick();
  const timer = setInterval(tick, 1000);

  button.prop('disabled', true);
  label.text('Running…');
  icon.text('hourglass_top');

  const restoreButton = () => {
    button.prop('disabled', false);
    label.text(originalLabel);
    icon.text(originalIcon);
  };

  return {
    setDetail(text) {
      detail.textContent = text;
    },
    finish(text) {
      clearInterval(timer);
      restoreButton();
      panel.classList.add('is-done');
      title.textContent = 'Done';
      detail.textContent = text;
      setTimeout(() => panel.classList.add('hidden'), 4000);
    },
    close() {
      clearInterval(timer);
      restoreButton();
      panel.classList.add('hidden');
    },
  };
}

/**
 * Fits the models via the hosted API (fallback when no local engine exists).
 * @param {Blob} blob - The survey CSV.
 * @return {Promise<Object>} The API's results payload.
 */
async function runModelsOnServer(blob) {
  const formData = new FormData();
  formData.append('file', blob, 'survey.csv');

  const response = await fetch(ACTS.apis.RUN_MODELS_ENDPOINT, {
    method: 'POST',
    body: formData,
  });
  if (!response.ok) {
    throw new Error('Server responded ' + response.status);
  }

  return response.json();
}

document.getElementById('acts-animation-start')
    .addEventListener('click', () => {
      ACTS.map.labels.setOpacity(0);
      // ACTS.map.animate();
      ACTS.map.animate_2();
      $('#acts-animation-start').hide();
      setTimeout(() => {
        $('#acts-animation-stop').show();
      }, 10000);


      localStorage.setItem('run', true);
    });

document.getElementById('acts-animation-stop').addEventListener('click', () => {
  const map_ = ACTS.map;
  for (const [, marker] of agentMarkers) {
    map_.container.removeLayer(marker);
  }

  for (ctrl of controls) {
    // ctrl.removeFrom(map_);
    // console.log(controls)
    map_.container.removeControl(ctrl);
  }
  agentMarkers.clear();
  agents = [];
  controls = [];
  ACTS.map.labels.setOpacity(1);
  $('#acts-animation-start').show();
  $('#acts-animation-stop').hide();
  localStorage.setItem('run', false);

  Object.entries(lineRoutes).forEach(([key, value]) => {
    globalMap.removeControl(value);
  });

  // lineHeat.forEach((value) => {
  //     console.log(value)
  //     globalMap.removeLayer(value)
  // });
  if (tempHeatmap) {
    globalMap.removeLayer(tempHeatmap);
  }
});

document.getElementById('acts-animation-reset')
    .addEventListener('click', () => {
      $('.subOption').prop('checked', false);
      for (const [, marker] of agentMarkers) {
        marker._icon.style.display = '';
      }

      $('.desire-line-route').prop('checked', false);
      $('#cbk-heatmap').prop('checked', false);

      Object.entries(lineRoutes).forEach(([key, value]) => {
        globalMap.removeControl(value);
      });

      if (tempHeatmap) {
        globalMap.removeLayer(tempHeatmap);
      }
      tempHeatmap = '';
    });
