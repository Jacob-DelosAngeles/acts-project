/* ! events/upload.js | Project ACTS | github.com/project-acts */

document.addEventListener('DOMContentLoaded', () => {
  openUploadInputDialogOnUploadButtonClick();
  openFileInputWindowOnFileButtonClick();

  showUploadInputDialogOnFreshStart();

  uploadInputFileOnSubmit2();
});

/** Opens the upload dialog when the upload-input button is clicked. */
function openUploadInputDialogOnUploadButtonClick() {
  // Show upload dialog when upload input buttin is clicked
  ACTS.ui.uploadInputButton.on('click', () => {
    ACTS.ui.mdc.uploadInputDialog.open();
  });
}

/** Opens the Inputs page when the file-input button is clicked. */
function openFileInputWindowOnFileButtonClick() {
  // Show upload dialog when upload input buttin is clicked
  ACTS.ui.inputFileButton.on('click', () => {
    window.open(ACTS.pages.INPUTS_PAGE_FILE);
  });
}

/** Shows the upload dialog on first launch, or restores the last file's UI. */
function showUploadInputDialogOnFreshStart() {
  // Try to retrieve the previous input file
  // force an upload if there's no input file yet
  const inputFile = localStorage.getItem(ACTS.store.INPUT_FILE_KEY);
  if (inputFile == null) {
    ACTS.ui.mdc.uploadInputDialog.open();
  } else {
    ACTS.ui.inputFileButtonLabel.text(inputFile);
    ACTS.ui.inputFileButton.removeClass('hidden');
    ACTS.ui.animationCard.removeClass('hidden');
    ACTS.ui.runModelButton.removeClass('hidden');

    // window.open(ACTS.pages.INPUTS_PAGE_FILE);
  }
}


/** Wires the survey/OD/choice-set upload form's submit handler. */
function uploadInputFileOnSubmit2() {
  ACTS.ui.uploadInputForm.upload = () => {
    const file = ACTS.ui.uploadInputFile.prop('files')[0]; // Survey Input
    const fileOd = ACTS.ui.uploadInputODFile.prop('files')[0]; // OD
    // Choice Set
    const fileChoice = ACTS.ui.uploadInputChoiceFile.prop('files')[0];

    // --- Basic validation ---
    if (!file || !fileOd || !fileChoice) {
      ACTS.ui.statusSnackbar.labelText = 'Please upload Survey Input, ' +
        'Origin-Destination, and Data Choice Set files.';
      ACTS.ui.statusSnackbar.open();
      document.getElementById('acts-animation-stop').click();
      return;
    }

    // Stop any running animation + reset heatmap
    document.getElementById('acts-animation-stop').click();
    tempHeatmap = '';
    $('#cbk-heatmap').prop('checked', false);

    // --- Blob URLs for local animation ---
    const surveyBlobUrl = URL.createObjectURL(file);
    const odBlobUrl = URL.createObjectURL(fileOd);

    // for ACTS.map.animate()
    localStorage.setItem('SURVEY_FILE_URL', surveyBlobUrl);
    localStorage.setItem('OD_FILE_URL', odBlobUrl);

    // --- Keep filenames for label / legacy ---
    localStorage.setItem(ACTS.store.INPUT_FILE_KEY, file.name);
    localStorage.setItem(ACTS.store.OD_FILE_KEY, fileOd.name);
    localStorage.setItem(ACTS.store.CHOICE_FILE_KEY, fileChoice.name);

    // --- UI updates ---
    ACTS.ui.inputFileButtonLabel.text(file.name);
    ACTS.ui.inputFileButton.removeClass('hidden');
    ACTS.ui.animationCard.removeClass('hidden');
    ACTS.ui.runModelButton.removeClass('hidden');

    ACTS.ui.statusSnackbar.labelText =
        'Files selected. Building filters and animation data...';
    ACTS.ui.statusSnackbar.open();

    // --- 1) Parse Survey for headers → build filters with choice set ---
    Papa.parse(file, {
      header: true,
      preview: 1,
      complete: function(surveyResult) {
        const metaFields =
            (surveyResult.meta && surveyResult.meta.fields) || [];
        const surveyHeaders = metaFields
            .map((h) => (h || '').trim())
            .filter((h) => h !== '');

        updateChoiceSetFilters2(fileChoice, surveyHeaders);
      },
      error: function(err) {
        console.error('Error parsing Survey Input file:', err);
        ACTS.ui.statusSnackbar.labelText = 'Error reading Survey Input file.';
        ACTS.ui.statusSnackbar.open();
      },
    });

    // --- 2) Build animation data (if you still use getData) ---
    const odObjectUrl = odBlobUrl; // reuse the same blob URL
    getData(odObjectUrl);

    // --- 3) Upload Survey file to backend (model run pipeline) ---
    // POST multipart/form-data to Flask's /inputs/upload (field name "file").
    // Best-effort: the map animation above already works from local blobs, so
    // a failure here (e.g. storage not yet configured) must not block the UI.
    const formData = new FormData();
    formData.append('file', file);

    console.log('Uploading input file to backend ...');
    fetch(ACTS.apis.UPLOAD_INPUTS_ENDPOINT, {method: 'POST', body: formData})
        .then((response) => {
          console.log('Uploading input file ... done!');
          localStorage.removeItem(ACTS.store.LOCAL_FILE_KEY);

          // Optional: keep your "Uploaded" snackbar
          ACTS.ui.statusSnackbar.labelText = `Uploaded "${file.name}"`;
          ACTS.ui.statusSnackbar.open();
        })
        .catch((error) => {
          console.error('Uploading input file ... failed!');
          console.log('API Response:', error);
        // Animation will still work locally even if this fails
        });
  };

  ACTS.ui.mdc.uploadInputDialog.listen('MDCDialog:closing', (event) => {
    if (event.detail.action === 'upload') {
      ACTS.ui.uploadInputForm.upload();
    }
  });
}


/**
 * Groups the Data Choice Set rows into sections of variables.
 *
 * A section row has a Variable Code but no Category (e.g. "Travel
 * Characteristics"); each one becomes a tab. A variable row has both, and
 * the rows under it with only a Category are its choices. Variables that
 * are not columns of the Survey Input file are dropped, and so are sections
 * left with no variables. Codes are compared without spaces or brackets,
 * so "MODE (FM)" matches the survey column "MODEFM"; that is also the name
 * the filter checkbox looks agents up by (see buildVariableFilter).
 * @param {Object[]} rows - Parsed Data Choice Set rows.
 * @param {Set<string>} surveyHeaderSet - Survey Input column names, as
 *     returned by cleanVariableCode.
 * @return {{title: string, variables: {code: string, choices: string[]}[]}[]}
 *     The sections in file order.
 */
function groupChoiceSetSections(rows, surveyHeaderSet) {
  const sections = [];
  let section = null;
  let variable = null;

  for (const row of rows) {
    const category = (row['Category'] || '').trim();
    const variableCode = (row['Variable Code'] || '').trim();

    if (category === '') {
      if (variableCode !== '') {
        section = {title: variableCode, variables: []};
        sections.push(section);
        variable = null;
      }
      continue; // blank spacer row
    }

    if (variableCode !== '') {
      if (!surveyHeaderSet.has(cleanVariableCode(variableCode))) {
        variable = null; // not in the survey: skip it and its choices
        continue;
      }
      if (!section) {
        // Variables listed before any section row still get a tab.
        section = {title: 'Variables', variables: []};
        sections.push(section);
      }
      variable = {code: variableCode, choices: []};
      section.variables.push(variable);
    }

    if (variable) {
      variable.choices.push(category);
    }
  }

  return sections.filter((s) => s.variables.length > 0);
}

/**
 * A variable code without spaces or brackets: "ACT (FM)" -> "ACTFM".
 * @param {string} code - A Variable Code or survey column name.
 * @return {string} The cleaned code.
 */
function cleanVariableCode(code) {
  return (code || '').replace(/[\s()]/g, '');
}

/**
 * Renders one variable and its choice checkboxes. The checkbox names
 * ("<code>-<index>") are what nested-checkbox.js matches agents against.
 * @param {{code: string, choices: string[]}} variable - The variable.
 * @return {HTMLUListElement} The variable's list element.
 */
function buildVariableFilter(variable) {
  const ulMain = document.createElement('ul');
  ulMain.classList.add('checkbox-main');

  const liMain = document.createElement('li');
  ulMain.appendChild(liMain);

  const labelMain = document.createElement('label');
  labelMain.classList.add('checkbox-main');
  labelMain.innerText = variable.code;
  liMain.appendChild(labelMain);

  const ulSub = document.createElement('ul');
  ulSub.classList.add('checkbox-sub');
  liMain.appendChild(ulSub);

  const cleanedVar = cleanVariableCode(variable.code);
  variable.choices.forEach((choice, index) => {
    const liSub = document.createElement('li');
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.classList.add('subOption');
    input.name = cleanedVar + '-' + index;
    label.appendChild(input);
    label.appendChild(document.createTextNode(' ' + choice));
    liSub.appendChild(label);
    ulSub.appendChild(liSub);
  });

  return ulMain;
}

/**
 * Rebuilds the filter tabs of the Filters & Map Layers card from the Data
 * Choice Set file: one tab per section row, holding the section's variables
 * that are also Survey Input columns. The Mapping tab is fixed and stays
 * last. Opens the card when done.
 * @param {File} choiceFile - The uploaded Data Choice Set file.
 * @param {string[]} surveyHeaders - Column headers from the Survey Input file.
 */
function updateChoiceSetFilters2(choiceFile, surveyHeaders) {
  const surveyHeaderSet = new Set(
      (surveyHeaders || []).map(cleanVariableCode),
  );

  Papa.parse(choiceFile, {
    header: true,
    complete: function(choiceSet) {
      const sections =
          groupChoiceSetSections(choiceSet.data || [], surveyHeaderSet);

      const strip = document.getElementById('acts-filter-tabs');
      const panels = document.getElementById('acts-filter-panels');
      const mappingButton = strip.querySelector('[data-tab="Mapping"]');

      // Drop the tabs built from the previous upload.
      strip.querySelectorAll('.tablinks[data-dynamic]')
          .forEach((button) => button.remove());
      panels.innerHTML = '';

      if (sections.length === 0) {
        sections.push({title: 'Filters', variables: [], empty: true});
      }

      sections.forEach((section, index) => {
        const tabId = 'acts-filter-tab-' + index;

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'tablinks';
        button.setAttribute('role', 'tab');
        button.dataset.tab = tabId;
        button.dataset.dynamic = 'true';
        button.textContent = section.title;
        strip.insertBefore(button, mappingButton);

        const panel = document.createElement('div');
        panel.id = tabId;
        panel.className = 'tabcontent';
        panel.setAttribute('role', 'tabpanel');
        const container = document.createElement('div');
        container.className = 'filters-checkbox-container';
        panel.appendChild(container);
        panels.appendChild(panel);

        if (section.empty) {
          const note = document.createElement('p');
          note.className = 'acts-filters-empty';
          note.textContent = 'No variable in the Data Choice Set file ' +
              'matches a column of the Survey Input file, so there is ' +
              'nothing to filter by. Check that the Variable Code column ' +
              'uses the same names as the survey headers.';
          container.appendChild(note);
          return;
        }
        section.variables.forEach((variable) => {
          container.appendChild(buildVariableFilter(variable));
        });
      });

      activateFilterTab('acts-filter-tab-0');
      setFiltersCardOpen(true);

      if (typeof updateCheckboxes === 'function') {
        updateCheckboxes();
      }

      console.log('Filter tabs built from Data Choice Set sections:',
          sections.map((s) => s.title));
    },

    error: function(err) {
      console.error('Error parsing Choice Set file:', err);
      ACTS.ui.statusSnackbar.labelText = 'Error reading Data Choice Set file.';
      ACTS.ui.statusSnackbar.open();
    },
  });
}
