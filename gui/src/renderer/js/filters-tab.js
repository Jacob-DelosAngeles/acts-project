/* ! filters-tab.js | Project ACTS | github.com/project-acts */

// The tab strip is rebuilt from the Data Choice Set file on every upload
// (events/upload.js), so clicks are handled by delegation on the strip
// rather than by onclick attributes on each button.

/**
 * Shows one tab panel of the Filters & Map Layers card and marks its button.
 * @param {string} tabId - The id of the .tabcontent element to show.
 */
function activateFilterTab(tabId) {
  const strip = document.getElementById('acts-filter-tabs');
  if (!strip || !document.getElementById(tabId)) {
    return;
  }
  for (const panel of document.querySelectorAll(
      '#acts-filters-container .tabcontent')) {
    panel.classList.toggle('is-active', panel.id === tabId);
  }
  for (const button of strip.querySelectorAll('.tablinks')) {
    const isActive = button.dataset.tab === tabId;
    button.classList.toggle('active', isActive);
    button.setAttribute('aria-selected', String(isActive));
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const strip = document.getElementById('acts-filter-tabs');
  if (!strip) {
    return;
  }
  strip.addEventListener('click', (event) => {
    const button = event.target.closest('.tablinks');
    if (button && strip.contains(button)) {
      activateFilterTab(button.dataset.tab);
    }
  });
});
