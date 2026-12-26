// Adding and editing a visit: where, dates, who with, notes and photos.

import { $, esc, plural, today } from './dom.js';
import { store, cityKey } from './store.js';
import { flagFor } from './countries.js';
import { countryName, loadCities, searchLocal } from './places.js';
import { addPhoto } from './photos.js';
import { cityColor, personColor } from './palette.js';
import { filter } from './filter.js';
import { openSheet, closeSheet, configureSheet } from './sheets.js';
import { toast } from './toast.js';
import { fillPhotos } from './visit-cards.js';
import { openLightbox } from './lightbox.js';

// place: where the visit is saved now; cities: keys of the cities picked under
// "Where" (none = the country as a whole); newCities: cities found in the editor
// that aren't saved yet, by key (the picked ones are added on Save).
let editing = null; // { place, country, cities, newCities, visit, isNew, back }

/** Photos in the editor that aren't saved to a visit yet (kept by the photo clean-up). */
export const editingPhotoIds = () => editing?.visit.photos || [];

const countryOfPlace = place => (place.startsWith('country:') ? place.slice(8) : store.data.cities[place.slice(5)]?.country);

/**
 * Open the editor for a visit to `place` ("country:JP" or "city:<key>"), or a
 * new one when id is null. back() reopens wherever the editor was opened from.
 */
export function openVisitEditor(place, id, { back } = {}) {
  const existing = id ? store.visit(place, id) : null;
  editing = {
    place,
    country: countryOfPlace(place),
    cities: existing ? [...existing.cities] : place.startsWith('city:') ? [place.slice(5)] : [],
    newCities: new Map(),
    isNew: !existing,
    back,
    visit: existing
      ? { ...existing, photos: [...existing.photos] }
      : { id: 'v' + Date.now().toString(36), start: today(), end: '', note: '', photos: [], with: filter.person ? [filter.person] : [] },
  };
  editing.visit.with = [...(editing.visit.with || [])];
  $('visit-title').textContent = existing ? 'Edit visit' : 'New visit';
  $('visit-where-search').hidden = true;
  $('visit-where-input').value = '';
  $('visit-where-results').innerHTML = '';
  renderWhere();
  $('visit-start').value = editing.visit.start;
  $('visit-end').value = editing.visit.end;
  $('visit-end').min = editing.visit.start; // not the last visit's
  $('visit-note').value = editing.visit.note;
  $('visit-delete').hidden = !existing;
  $('visit-with-input').value = '';
  $('people-list').innerHTML = store.people().map(p => `<option value="${esc(p.name)}">`).join('');
  renderWith();
  renderPhotos();
  openSheet('visit');
}

function closeEditor() {
  const back = editing?.back;
  editing = null;
  closeSheet('visit');
  if (back) back();
}

// Cancel (or tapping outside) goes back to the place without saving.
configureSheet('visit', {
  dismiss() {
    const back = editing?.back;
    closeSheet('visit');
    if (back) setTimeout(back, 0);
  },
});

/* ----- Where ----- */

const pickedCityName = key => (store.data.cities[key] || editing.newCities.get(key))?.name;

/** "Vietnam", "Da Nang, Vietnam" or "Hanoi, Da Nang, Hoi An · Vietnam". */
function whereLabel() {
  const country = countryName(editing.country);
  const names = editing.cities.map(pickedCityName);
  if (!names.length) return country;
  return names.length === 1 ? `${names[0]}, ${country}` : `${names.join(', ')} · ${country}`;
}

function renderWhere() {
  const code = editing.country;
  $('visit-place').textContent = `${flagFor(code)} ${whereLabel()}`;
  const options = [
    { key: '', label: `All of ${countryName(code)}`, on: !editing.cities.length },
    ...store.citiesIn(code).map(c => ({ key: c.key, label: c.name })),
    ...[...editing.newCities].map(([key, c]) => ({ key, label: c.name })),
  ];
  const list = $('visit-where');
  list.style.setProperty('--chip', cityColor(code));
  list.innerHTML = options.map(({ key, label, on = editing.cities.includes(key) }) =>
    `<li><button type="button" class="${on ? 'selected' : ''}" data-key="${esc(key)}" aria-pressed="${on}">${on ? '<span aria-hidden="true">✓ </span>' : ''}${esc(label)}</button></li>`
  ).join('') + '<li><button type="button" class="other" id="visit-where-other">+ Another city</button></li>';
}

$('visit-where').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || !editing) return;
  if (b.id === 'visit-where-other') {
    const box = $('visit-where-search');
    box.hidden = !box.hidden;
    $('visit-where-results').innerHTML = '';
    if (!box.hidden) {
      $('visit-where-input').placeholder = `Search a city in ${countryName(editing.country)}`;
      $('visit-where-input').value = '';
      $('visit-where-input').focus();
      loadCities().catch(() => {});
    }
    return;
  }
  // Cities switch on and off; "All of ..." clears them.
  const { key } = b.dataset;
  if (!key) editing.cities = [];
  else if (editing.cities.includes(key)) editing.cities = editing.cities.filter(k => k !== key);
  else editing.cities.push(key);
  renderWhere();
  // The buttons were redrawn, so keep keyboard focus on the same one.
  [...$('visit-where').querySelectorAll('button')].find(x => x.dataset.key === key)?.focus();
});

let whereResults = [];
async function runWhereSearch() {
  const q = $('visit-where-input').value.trim();
  const out = $('visit-where-results');
  if (!q || !editing) { out.innerHTML = ''; return; }
  try { await loadCities(); } catch (e) { out.innerHTML = `<li class="none">Couldn't load the cities list.</li>`; return; }
  if (q !== $('visit-where-input').value.trim() || !editing) return; // typed on meanwhile
  whereResults = searchLocal(q, { country: editing.country, limit: 6 }).filter(r => r.type === 'city');
  out.innerHTML = whereResults.length
    ? whereResults.map((r, i) => `<li><button type="button" data-i="${i}">${esc(r.name)}</button></li>`).join('')
    : `<li class="none">No cities found in ${esc(countryName(editing.country))}.</li>`;
}
$('visit-where-input').addEventListener('input', runWhereSearch);
$('visit-where-results').addEventListener('click', e => {
  const b = e.target.closest('button[data-i]');
  if (!b || !editing) return;
  const r = whereResults[+b.dataset.i];
  const key = cityKey(r);
  if (!store.data.cities[key]) editing.newCities.set(key, { name: r.name, country: r.country, lat: r.lat, lon: r.lon });
  if (!editing.cities.includes(key)) editing.cities.push(key);
  // Leave the search open, ready for the next city.
  $('visit-where-input').value = '';
  $('visit-where-input').focus();
  $('visit-where-results').innerHTML = '';
  renderWhere();
});

/* ----- Dates ----- */

$('visit-start').addEventListener('change', e => {
  // Keep "to" from landing before "from".
  if ($('visit-end').value && $('visit-end').value < e.target.value) $('visit-end').value = e.target.value;
  $('visit-end').min = e.target.value;
});

/* ----- Who with ----- */

function renderWith() {
  $('visit-with').innerHTML = editing.visit.with.map((n, i) =>
    `<li class="chip" style="--chip:${personColor(n)}"><span>${esc(n)}</span><button data-i="${i}" aria-label="Remove ${esc(n)}">✕</button></li>`
  ).join('');
}

function addWithFromInput() {
  if (!editing) return;
  const names = $('visit-with-input').value.split(',').map(n => n.trim().replace(/\s+/g, ' ')).filter(Boolean);
  const people = store.people();
  for (const n of names) {
    // Reuse the existing spelling if it only differs in capitals.
    const known = people.find(p => p.name.toLowerCase() === n.toLowerCase());
    const name = known ? known.name : n;
    if (!editing.visit.with.some(w => w.toLowerCase() === name.toLowerCase())) editing.visit.with.push(name);
  }
  $('visit-with-input').value = '';
  renderWith();
}
$('visit-with-add').addEventListener('click', addWithFromInput);
$('visit-with-input').addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addWithFromInput(); }
});
// Picking a suggestion from the list adds it straight away.
$('visit-with-input').addEventListener('input', e => {
  if ((!e.inputType || e.inputType === 'insertReplacementText') && e.target.value.trim()) addWithFromInput();
});
$('visit-with').addEventListener('click', e => {
  const b = e.target.closest('button[data-i]');
  if (!b) return;
  editing.visit.with.splice(+b.dataset.i, 1);
  renderWith();
});

/* ----- Photos ----- */

function renderPhotos(pending = 0) {
  const grid = $('visit-photos');
  grid.innerHTML = editing.visit.photos.map((id, i) => `<li>
      <button class="view" data-i="${i}" aria-label="View photo ${i + 1}"><img data-photo="${esc(id)}" alt=""></button>
      <button class="remove" data-i="${i}" aria-label="Remove photo ${i + 1}">✕</button>
    </li>`).join('') + '<li><span class="loading"></span></li>'.repeat(pending);
  fillPhotos(grid);
}

$('visit-photo-input').addEventListener('change', async e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!editing || !files.length) return;
  const ed = editing;
  let left = files.length;
  renderPhotos(left);
  for (const f of files) {
    try {
      ed.visit.photos.push(await addPhoto(f));
    } catch (err) {
      toast(`Couldn't add ${f.name || 'a photo'}`);
    }
    left--;
    if (editing === ed) renderPhotos(left);
  }
});
$('visit-photos').addEventListener('click', e => {
  const rm = e.target.closest('button.remove');
  if (rm) { editing.visit.photos.splice(+rm.dataset.i, 1); renderPhotos(); return; }
  const view = e.target.closest('button.view');
  if (view) openLightbox(editing.visit.photos, +view.dataset.i);
});

/* ----- Save and delete ----- */

$('visit-save').addEventListener('click', () => {
  if (!editing) return;
  const v = editing.visit;
  v.start = $('visit-start').value;
  v.end = $('visit-end').value;
  if (v.start && v.end && v.end < v.start) [v.start, v.end] = [v.end, v.start];
  v.note = $('visit-note').value.trim();
  if ($('visit-with-input').value.trim()) addWithFromInput();
  const { place, country, cities, newCities, isNew } = editing;
  const before = isNew ? null : store.visit(place, v.id)?.cities || [];
  store.saveVisit(v, {
    country,
    cities,
    from: isNew ? null : place,
    newCities: [...newCities].filter(([key]) => cities.includes(key)).map(([, c]) => c),
  });
  const where = !cities.length ? `all of ${countryName(country)}`
    : cities.length === 1 ? store.data.cities[cities[0]].name : plural(cities.length, 'city', 'cities');
  // "Moved" only when it's somewhere else entirely, not when a city was added or taken off.
  const moved = !isNew && (before.length || cities.length) && !before.some(k => cities.includes(k));
  toast(isNew ? `Visit saved${cities.length ? ` to ${where}` : ''}` : moved ? `Visit moved to ${where}` : 'Changes saved');
  closeEditor();
});
$('visit-delete').addEventListener('click', () => {
  if (!editing) return;
  const snap = store.snapshot();
  store.deleteVisit(editing.place, editing.visit.id);
  toast('Visit deleted', snap);
  closeEditor();
});
