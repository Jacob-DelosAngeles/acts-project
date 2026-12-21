/* ! collapsible.js | Project ACTS | github.com/project-acts */

// Open/closed and normal/wide state of the Filters & Map Layers card. The
// card opens by itself once filters are built (events/upload.js), so a
// first-time user sees the filters without having to discover the header.

/**
 * Opens or closes the Filters & Map Layers card.
 * @param {boolean} open - True to show the filters, false to collapse.
 */
function setFiltersCardOpen(open) {
  const card = document.getElementById('acts-filters-container');
  const toggle = document.getElementById('acts-filters-toggle');
  if (!card || !toggle) {
    return;
  }
  card.classList.toggle('is-open', open);
  toggle.setAttribute('aria-expanded', String(open));
}

/**
 * Switches the card between its normal and wide sizes.
 * @param {boolean} wide - True for the wide layout.
 */
function setFiltersCardWide(wide) {
  const card = document.getElementById('acts-filters-container');
  const button = document.getElementById('acts-filters-size');
  if (!card || !button) {
    return;
  }
  card.classList.toggle('is-wide', wide);
  const label = wide ? 'Shrink panel' : 'Enlarge panel';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.querySelector('.material-icons-round').textContent =
      wide ? 'close_fullscreen' : 'open_in_full';
}

document.addEventListener('DOMContentLoaded', () => {
  const card = document.getElementById('acts-filters-container');
  const toggle = document.getElementById('acts-filters-toggle');
  const size = document.getElementById('acts-filters-size');
  if (!card || !toggle || !size) {
    return;
  }

  toggle.addEventListener('click', () => {
    setFiltersCardOpen(!card.classList.contains('is-open'));
  });

  size.addEventListener('click', () => {
    const wide = !card.classList.contains('is-wide');
    setFiltersCardWide(wide);
    // Enlarging a collapsed card would do nothing visible; open it too.
    if (wide) {
      setFiltersCardOpen(true);
    }
  });
});
