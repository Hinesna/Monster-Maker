/* Monster Maker front end. Plain ES modules, no build step. */

/* ------------------------------ constants ------------------------------ */

const SIZES = ['Tiny', 'Small', 'Medium', 'Large', 'Huge', 'Gargantuan'];
const TYPES = ['Aberration', 'Beast', 'Celestial', 'Construct', 'Dragon', 'Elemental', 'Fey',
  'Fiend', 'Giant', 'Humanoid', 'Monstrosity', 'Undead'];
const CR_VALUES = [0, 0.125, 0.25, 0.5, ...Array.from({ length: 30 }, (_, i) => i + 1)];
const CR_LABELS = { 0: '0', 0.125: '1/8', 0.25: '1/4', 0.5: '1/2' };
const NUMERIC_FIELDS = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA', 'Health_Points', 'Armor_Class',
  'Speed', 'Saving_Throws', 'Challenge_Rating'];
const TEXT_FIELDS = ['Name', 'Size', 'Type', 'Alignment', 'Senses', 'Languages',
  'Abilities_Innate', 'Actions', 'Description'];
const USER_KEY = 'monsterMaker.displayName';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  author: '',
  monsters: [],      // filtered list shown in the Monsters tab
  allMonsters: [],   // every monster, used by the encounter picker
  encounters: [],
  draftCounts: new Map(), // monster uid -> count for the encounter being built
};

/* ------------------------------ utilities ------------------------------ */

const fmtCr = (n) => CR_LABELS[n] ?? String(n);
const fmtTotal = (n) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3))));
const fmtMod = (score) => {
  const m = Math.floor((score - 10) / 2);
  return `${score} (${m >= 0 ? '+' : ''}${m})`;
};
const fmtSigned = (n) => (n >= 0 ? `+${n}` : String(n));

function storage(action, value) {
  try {
    if (action === 'get') return localStorage.getItem(USER_KEY);
    if (action === 'set') localStorage.setItem(USER_KEY, value);
    if (action === 'remove') localStorage.removeItem(USER_KEY);
  } catch { /* storage can be blocked; the app still works without it */ }
  return null;
}

let toastTimer;
function toast(message, isError = false) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('error', isError);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

/* --------------------------------- API --------------------------------- */

class ApiError extends Error {
  constructor(message, fields) { super(message); this.fields = fields; }
}

async function api(path, { method = 'GET', body, params } = {}) {
  const url = new URL(`/api${path}`, location.origin);
  let init = { method };
  if (method === 'GET') {
    url.searchParams.set('author', state.author);
    for (const [k, v] of Object.entries(params ?? {})) if (v !== '' && v != null) url.searchParams.set(k, v);
  } else {
    init = { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, author: state.author }) };
  }

  let res;
  try {
    res = await fetch(url, init);
  } catch {
    throw new ApiError('Network error. Check your connection and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || `Request failed (${res.status}).`, data.fields);
  return data;
}

/* ------------- Constraint Validation API: inline visual feedback ------------- */

function messageFor(el) {
  const v = el.validity;
  const label = el.dataset.label || 'This field';
  if (v.customError) return el.validationMessage;
  if (v.valueMissing) return el.dataset.requiredMsg || `${label} is required.`;
  if (v.typeMismatch) return `${label} is not valid.`;
  if (v.patternMismatch) return el.title || `${label} has an invalid format.`;
  if (v.tooShort) return `${label} must be at least ${el.minLength} characters.`;
  if (v.tooLong) return `${label} must be at most ${el.maxLength} characters.`;
  if (v.badInput) return `${label} must be a number.`;
  if (v.rangeUnderflow) return `${label} must be at least ${el.min}.`;
  if (v.rangeOverflow) return `${label} must be at most ${el.max}.`;
  if (v.stepMismatch) return `${label} must be a whole number.`;
  return el.validationMessage;
}

function errorSlot(el) {
  return el.closest('.field')?.querySelector('.field-error')
    ?? (el.dataset.errorId ? document.getElementById(el.dataset.errorId) : null);
}

function showValidity(el) {
  const message = el.validity.valid ? '' : messageFor(el);
  const slot = errorSlot(el);
  if (slot) slot.textContent = message;
  el.classList.toggle('invalid', Boolean(message));
  el.setAttribute('aria-invalid', message ? 'true' : 'false');
  if (slot && message) el.setAttribute('aria-describedby', slot.id ||= `err-${Math.random().toString(36).slice(2, 8)}`);
}

function controlsOf(form) {
  return [...form.elements].filter((el) => el.willValidate && el.name !== undefined && el.type !== 'hidden' && el.type !== 'submit' && el.type !== 'button');
}

function watchValidation(form) {
  form.addEventListener('input', (e) => {
    const el = e.target;
    if (!el.willValidate) return;
    el.setCustomValidity(''); // clears any server-supplied message
    el.dataset.touched = '1';
    showValidity(el);
  });
  form.addEventListener('focusout', (e) => {
    const el = e.target;
    if (el.willValidate && el.dataset.touched) showValidity(el);
  });
}

/** Validates every control, shows inline errors, focuses the first bad one. */
function validateForm(form) {
  let first = null;
  for (const el of controlsOf(form)) {
    showValidity(el);
    if (!el.validity.valid && !first) first = el;
  }
  if (first) (first.classList.contains('sr-only') ? $('.picker-count', form) ?? first : first).focus();
  return !first;
}

function applyServerErrors(form, error, errorBox) {
  let leftover = !error.fields || Object.keys(error.fields).length === 0;
  for (const [name, message] of Object.entries(error.fields ?? {})) {
    const el = name === 'Monsters' ? $('#enc-count-check') : form.elements[name] ?? (name === 'Prompt' ? $('#ai-prompt') : null);
    if (el?.setCustomValidity) { el.setCustomValidity(message); showValidity(el); } else leftover = true;
  }
  if (errorBox) {
    errorBox.textContent = leftover ? error.message : '';
    errorBox.hidden = !leftover;
  }
}

function resetValidation(form) {
  for (const el of controlsOf(form)) {
    el.setCustomValidity('');
    delete el.dataset.touched;
    el.classList.remove('invalid', 'ai-filled');
    el.removeAttribute('aria-invalid');
    const slot = errorSlot(el);
    if (slot) slot.textContent = '';
  }
}

/* ------------------------------ rendering ------------------------------ */

function fillOptions(select, values, labelFn = String) {
  for (const v of values) select.append(new Option(labelFn(v), v));
}

function portraitFor(img, type) {
  img.src = `images/types/${String(type).toLowerCase()}.webp`;
  img.addEventListener('error', () => { img.src = 'images/types/default.svg'; }, { once: true });
}

function renderMonsterCard(monster) {
  const node = $('#monster-template').content.firstElementChild.cloneNode(true);
  node.dataset.uid = monster.uid;
  portraitFor($('.portrait', node), monster.Type);
  $('.portrait', node).alt = `${monster.Type} portrait`;

  for (const el of $$('[data-field]', node)) {
    const key = el.dataset.field;
    const val = monster[key];
    if (key === 'Actions') {
      el.replaceChildren(...(val ?? []).map((a) => Object.assign(document.createElement('li'), { textContent: a })));
    } else if (['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'].includes(key)) {
      el.textContent = fmtMod(val);
    } else if (key === 'Challenge_Rating') {
      el.textContent = fmtCr(val);
    } else if (key === 'Saving_Throws') {
      el.textContent = fmtSigned(val ?? 0);
    } else {
      el.textContent = val ?? '';
    }
  }
  for (const row of $$('[data-row]', node)) {
    const v = monster[row.dataset.row];
    row.hidden = Array.isArray(v) ? v.length === 0 : !v;
  }

  $('[data-action="edit"]', node).addEventListener('click', () => startEditMonster(monster));
  $('[data-action="delete"]', node).addEventListener('click', () => deleteMonster(monster));
  $('[data-action="add-to-encounter"]', node).addEventListener('click', () => addToDraftEncounter(monster));
  return node;
}

function renderMonsters() {
  const list = $('#monster-list');
  list.replaceChildren(...state.monsters.map(renderMonsterCard));
  $('#monster-empty').hidden = state.monsters.length > 0 || state.allMonsters.length > 0;
  $('#monster-count').textContent = state.monsters.length ? `(${state.monsters.length})` : '';
}

function renderEncounterCard(enc) {
  const node = $('#encounter-template').content.firstElementChild.cloneNode(true);
  for (const el of $$('[data-field]', node)) {
    const key = el.dataset.field;
    if (key === 'Monsters') {
      el.replaceChildren(...enc.Monsters.map((m) => {
        const li = document.createElement('li');
        li.textContent = `${m.Count} x ${m.Name} (CR ${fmtCr(m.Challenge_Rating)})`;
        return li;
      }));
    } else if (key === 'Challenge_Rating_Total') {
      el.textContent = fmtTotal(enc[key]);
    } else {
      el.textContent = enc[key] ?? '';
    }
  }
  $('[data-action="edit"]', node).addEventListener('click', () => startEditEncounter(enc));
  $('[data-action="delete"]', node).addEventListener('click', () => deleteEncounter(enc));
  return node;
}

function renderEncounters() {
  $('#encounter-list').replaceChildren(...state.encounters.map(renderEncounterCard));
  $('#encounter-empty').hidden = state.encounters.length > 0;
  $('#encounter-count').textContent = state.encounters.length ? `(${state.encounters.length})` : '';
}

/* ------------------------------ data loading ------------------------------ */

async function loadMonsters() {
  const params = Object.fromEntries(new FormData($('#monster-filters')));
  $('#monster-loading').hidden = false;
  try {
    state.monsters = await api('/monsters', { params });
    renderMonsters();
  } catch (e) {
    toast(e.message, true);
  } finally {
    $('#monster-loading').hidden = true;
  }
}

async function loadAllMonsters() {
  try {
    state.allMonsters = await api('/monsters', { params: { sort: 'name' } });
    renderPicker();
    renderMonsters();
  } catch (e) {
    toast(e.message, true);
  }
}

async function loadEncounters() {
  try {
    state.encounters = await api('/encounters', { params: Object.fromEntries(new FormData($('#encounter-filters'))) });
    renderEncounters();
  } catch (e) {
    toast(e.message, true);
  }
}

const refreshMonsters = () => Promise.all([loadMonsters(), loadAllMonsters()]);

/* ------------------------------ monster form ------------------------------ */

const monsterForm = $('#monster-form');

function readMonsterForm({ onlyFilled = false } = {}) {
  const out = {};
  for (const name of [...TEXT_FIELDS, ...NUMERIC_FIELDS]) {
    const el = monsterForm.elements[name];
    if (el.value === '') continue;
    if (onlyFilled && isBlank(el)) continue;
    out[name] = NUMERIC_FIELDS.includes(name) ? Number(el.value) : el.value;
  }
  return out;
}

/** Empty, or a defaulted field the user never touched (Speed / Saving throws). */
function isBlank(el) {
  return el.value === '' || (el.dataset.default !== undefined && el.value === el.dataset.default && !el.dataset.touched);
}

function resetMonsterForm() {
  monsterForm.reset();
  monsterForm.elements.uid.value = '';
  resetValidation(monsterForm);
  $('#monster-form-error').hidden = true;
  $('#monster-form-title').textContent = 'Create Monster';
  $('#monster-submit').textContent = 'Save monster';
  $('#monster-cancel').hidden = true;
  $('#ai-prompt').value = '';
  $('#ai-status').textContent = '';
}

function startEditMonster(monster) {
  resetMonsterForm();
  monsterForm.elements.uid.value = monster.uid;
  for (const name of [...TEXT_FIELDS, ...NUMERIC_FIELDS]) {
    const v = monster[name];
    monsterForm.elements[name].value = Array.isArray(v) ? v.join('\n') : (v ?? '');
  }
  $('#monster-form-title').textContent = `Edit ${monster.Name}`;
  $('#monster-submit').textContent = 'Update monster';
  $('#monster-cancel').hidden = false;
  showTab('monsters');
  monsterForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
  monsterForm.elements.Name.focus({ preventScroll: true });
}

monsterForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!validateForm(monsterForm)) return;

  const uid = monsterForm.elements.uid.value;
  const btn = $('#monster-submit');
  btn.disabled = true;
  try {
    await api(uid ? '/monsters/update' : '/monsters', { method: 'POST', body: { ...readMonsterForm(), uid } });
    toast(uid ? 'Monster updated.' : 'Monster saved.');
    resetMonsterForm();
    await refreshMonsters();
    if (uid) await loadEncounters();
  } catch (err) {
    applyServerErrors(monsterForm, err, $('#monster-form-error'));
    toast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$('#monster-reset').addEventListener('click', resetMonsterForm);
$('#monster-cancel').addEventListener('click', resetMonsterForm);

async function deleteMonster(monster) {
  if (!confirm(`Delete ${monster.Name}? It will also be removed from any encounters.`)) return;
  try {
    await api('/monsters/delete', { method: 'POST', body: { uid: monster.uid } });
    state.draftCounts.delete(monster.uid);
    toast('Monster deleted.');
    if (monsterForm.elements.uid.value === monster.uid) resetMonsterForm();
    await refreshMonsters();
    await loadEncounters();
  } catch (e) {
    toast(e.message, true);
  }
}

/* ------------------------------ Gemini generate ------------------------------ */

$('#generate-btn').addEventListener('click', async () => {
  const btn = $('#generate-btn');
  const status = $('#ai-status');
  const promptEl = $('#ai-prompt');
  promptEl.setCustomValidity('');
  const prompt = promptEl.value.trim();
  const partial = readMonsterForm({ onlyFilled: true });

  if (!prompt && Object.keys(partial).length === 0) {
    promptEl.setCustomValidity('Describe the monster you want, or fill in a field first.');
    showValidity(promptEl);
    promptEl.focus();
    return;
  }
  showValidity(promptEl);

  btn.disabled = true;
  status.textContent = 'Summoning...';
  try {
    const result = await api('/generate', { method: 'POST', body: { prompt, partial } });
    let filled = 0;
    for (const [name, value] of Object.entries(result)) {
      const el = monsterForm.elements[name];
      if (!el || !isBlank(el)) continue;
      el.value = Array.isArray(value) ? value.join('\n') : value;
      if (el.value === '') continue; // e.g. a select option that does not exist
      el.classList.add('ai-filled');
      el.setCustomValidity('');
      showValidity(el);
      filled += 1;
    }
    status.textContent = filled ? `Filled ${filled} field${filled === 1 ? '' : 's'}. Review, tweak, then save.` : 'Nothing left to fill in.';
  } catch (err) {
    status.textContent = '';
    applyServerErrors(monsterForm, err);
    toast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$('#ai-prompt').addEventListener('input', (e) => { e.target.setCustomValidity(''); showValidity(e.target); });

/* ------------------------------ monster filters ------------------------------ */

const filterForm = $('#monster-filters');
function validateFilters() {
  const min = filterForm.elements.minCr;
  const max = filterForm.elements.maxCr;
  max.setCustomValidity(min.value !== '' && max.value !== '' && Number(min.value) > Number(max.value) ? 'Max CR must be at least Min CR.' : '');
  showValidity(max);
  return filterForm.checkValidity();
}
const reloadFiltered = () => { if (validateFilters()) loadMonsters(); };
filterForm.addEventListener('input', debounce(reloadFiltered, 300));
filterForm.addEventListener('change', reloadFiltered);
filterForm.addEventListener('submit', (e) => e.preventDefault());

const encFilterForm = $('#encounter-filters');
encFilterForm.addEventListener('input', debounce(loadEncounters, 300));
encFilterForm.addEventListener('change', loadEncounters);
encFilterForm.addEventListener('submit', (e) => e.preventDefault());

/* ------------------------------ encounters ------------------------------ */

const encounterForm = $('#encounter-form');

function draftTotals() {
  let total = 0;
  let count = 0;
  for (const m of state.allMonsters) {
    const n = state.draftCounts.get(m.uid) ?? 0;
    total += m.Challenge_Rating * n;
    count += n;
  }
  return { total, count };
}

function updateDraftSummary() {
  const { total, count } = draftTotals();
  $('#enc-total').textContent = fmtTotal(total);
  const check = $('#enc-count-check');
  check.value = count ? String(count) : '';
  check.setCustomValidity('');
  if (check.dataset.touched) showValidity(check);
}

function renderPicker() {
  const list = $('#picker-list');
  list.replaceChildren(...state.allMonsters.map((m) => {
    const row = $('#picker-template').content.firstElementChild.cloneNode(true);
    portraitFor($('.thumb', row), m.Type);
    $('[data-field="Name"]', row).textContent = m.Name;
    $('[data-field="Challenge_Rating"]', row).textContent = fmtCr(m.Challenge_Rating);
    const input = $('.picker-count', row);
    input.value = state.draftCounts.get(m.uid) ?? 0;
    input.setAttribute('aria-label', `Number of ${m.Name}`);
    input.addEventListener('input', () => {
      const n = Math.max(0, Math.min(99, Math.trunc(Number(input.value) || 0)));
      if (n) state.draftCounts.set(m.uid, n); else state.draftCounts.delete(m.uid);
      $('#enc-count-check').dataset.touched = '1';
      updateDraftSummary();
    });
    return row;
  }));
  $('#picker-empty').hidden = state.allMonsters.length > 0;
  updateDraftSummary();
}

function resetEncounterForm() {
  encounterForm.reset();
  encounterForm.elements.uid.value = '';
  state.draftCounts.clear();
  resetValidation(encounterForm);
  $('#encounter-form-error').hidden = true;
  $('#encounter-form-title').textContent = 'Create Encounter';
  $('#encounter-submit').textContent = 'Save encounter';
  $('#encounter-cancel').hidden = true;
  renderPicker();
}

function startEditEncounter(enc) {
  resetEncounterForm();
  encounterForm.elements.uid.value = enc.uid;
  encounterForm.elements.Encounter_Name.value = enc.Encounter_Name;
  for (const m of enc.Monsters) state.draftCounts.set(m.Monster_uid, m.Count);
  $('#encounter-form-title').textContent = `Edit ${enc.Encounter_Name}`;
  $('#encounter-submit').textContent = 'Update encounter';
  $('#encounter-cancel').hidden = false;
  showTab('encounters');
  renderPicker();
  encounterForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function addToDraftEncounter(monster) {
  state.draftCounts.set(monster.uid, Math.min(99, (state.draftCounts.get(monster.uid) ?? 0) + 1));
  renderPicker();
  toast(`${monster.Name} added to the encounter draft (x${state.draftCounts.get(monster.uid)}).`);
}

encounterForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#enc-count-check').dataset.touched = '1';
  if (!validateForm(encounterForm)) return;

  const uid = encounterForm.elements.uid.value;
  const Monsters = [...state.draftCounts].map(([Monster_uid, Count]) => ({ Monster_uid, Count }));
  const btn = $('#encounter-submit');
  btn.disabled = true;
  try {
    await api(uid ? '/encounters/update' : '/encounters', {
      method: 'POST',
      body: { uid, Encounter_Name: encounterForm.elements.Encounter_Name.value, Monsters },
    });
    toast(uid ? 'Encounter updated.' : 'Encounter saved.');
    resetEncounterForm();
    await loadEncounters();
  } catch (err) {
    applyServerErrors(encounterForm, err, $('#encounter-form-error'));
    toast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$('#encounter-reset').addEventListener('click', resetEncounterForm);
$('#encounter-cancel').addEventListener('click', resetEncounterForm);

async function deleteEncounter(enc) {
  if (!confirm(`Delete the encounter "${enc.Encounter_Name}"?`)) return;
  try {
    await api('/encounters/delete', { method: 'POST', body: { uid: enc.uid } });
    toast('Encounter deleted.');
    if (encounterForm.elements.uid.value === enc.uid) resetEncounterForm();
    await loadEncounters();
  } catch (e) {
    toast(e.message, true);
  }
}

/* --------------------------------- tabs --------------------------------- */

function showTab(name) {
  for (const t of ['monsters', 'encounters']) {
    const selected = t === name;
    $(`#tab-${t}`).setAttribute('aria-selected', String(selected));
    $(`#view-${t}`).hidden = !selected;
  }
  if (name === 'encounters') { loadEncounters(); renderPicker(); }
}
$('#tab-monsters').addEventListener('click', () => showTab('monsters'));
$('#tab-encounters').addEventListener('click', () => showTab('encounters'));

/* --------------------------------- login --------------------------------- */

const loginDialog = $('#login-dialog');
const loginForm = $('#login-form');
const nameInput = $('#display-name');

loginDialog.addEventListener('cancel', (e) => e.preventDefault()); // a name is required; Esc must not skip it

function openLogin() {
  nameInput.value = state.author;
  resetValidation(loginForm);
  if (!loginDialog.open) loginDialog.showModal();
  nameInput.focus();
}

async function enterApp(name) {
  const changed = name !== state.author;
  state.author = name;
  $('#current-user').textContent = name;
  if (changed) {
    state.monsters = []; state.allMonsters = []; state.encounters = [];
    resetMonsterForm();
    resetEncounterForm();
    renderMonsters();
    renderEncounters();
  }
  await Promise.all([refreshMonsters(), loadEncounters()]);
}

watchValidation(loginForm);
loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  nameInput.value = nameInput.value.trim();
  if (!validateForm(loginForm)) return;
  const name = nameInput.value;
  storage('set', name);
  loginDialog.close();
  await enterApp(name);
});

$('#switch-user').addEventListener('click', openLogin);

/* --------------------------------- init --------------------------------- */

fillOptions($('#f-Size'), SIZES);
fillOptions($('#f-Type'), TYPES);
fillOptions($('#f-Challenge_Rating'), CR_VALUES, fmtCr);
fillOptions($('#flt-size'), SIZES);
fillOptions($('#flt-type'), TYPES);

for (const name of ['Speed', 'Saving_Throws']) {
  monsterForm.elements[name].dataset.default = monsterForm.elements[name].defaultValue;
}
watchValidation(monsterForm);
watchValidation(encounterForm);
$('#enc-count-check').dataset.errorId = 'enc-picker-error';

const saved = storage('get');
if (saved && /^[A-Za-z0-9_-]{2,24}$/.test(saved)) enterApp(saved);
else openLogin();
