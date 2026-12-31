import { CHECKOUT_URL, FREE_BATCH, POLAR_ORG_ID } from './config.js';
import { formatBytes, outputName } from './core.js';
import { createLicense } from './license.js';
import { PRESETS } from './presets.js';
import { makeZip } from './zip.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

// Small async key-value store on top of localStorage with get(key), set(obj) and remove(key).
// Values are JSON-serialized; if the browser blocks localStorage (private mode, storage disabled),
// values live in memory for this visit instead of throwing.
const localStore = (() => {
  const STORE_KEY = 'listingfit.store';
  let data = {};
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed;
  } catch { /* storage blocked or corrupt: start empty */ }
  const save = () => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(data)); } catch { /* quota or blocked: keep in memory */ }
  };
  return {
    async get(key) {
      const copy = key in data ? JSON.parse(JSON.stringify(data[key])) : undefined;
      return copy === undefined ? {} : { [key]: copy };
    },
    async set(obj) {
      let next;
      try { next = JSON.parse(JSON.stringify(obj)); } catch { next = { ...obj }; }
      Object.assign(data, next);
      save();
    },
    async remove(key) {
      delete data[key];
      save();
    }
  };
})();

const selling = Boolean(POLAR_ORG_ID && CHECKOUT_URL);
const license = createLicense({ orgId: POLAR_ORG_ID, storage: localStore, fetch: (...a) => fetch(...a) });
let pro = false;

/** @type {{id: number, file: File, state: 'waiting'|'done'|'error', error?: string, outputs: any[], urls: string[], row: HTMLElement}[]} */
let photos = [];
let nextId = 1;
let run = 0; // Settings changes start a new run. Results from an older run are ignored.

// Settings

for (const p of PRESETS) {
  $('markets').append(el('label', { className: 'check' },
    el('input', { type: 'checkbox', value: p.id, checked: true }),
    el('span', {}, p.name, el('small', { textContent: p.note }))));
}

const clamp = (input) => {
  const n = Math.round(Number(input.value)) || Number(input.defaultValue);
  return Math.min(Number(input.max), Math.max(Number(input.min), n));
};

function chosenPresets() {
  const ids = new Set([...$('markets').querySelectorAll('input:checked')].map((i) => i.value));
  const list = PRESETS.filter((p) => ids.has(p.id));
  if (pro && $('custom-on').checked) {
    list.push({ id: 'custom', name: 'Custom', size: clamp($('custom-size')), fill: clamp($('custom-fill')) / 100,
      min: 1, good: 1, maxBytes: 20_000_000, needsWhite: false });
  }
  return list;
}

const chosenOptions = () => ({
  whiten: $('whiten').checked,
  maxBytes: $('limit-on').checked ? clamp($('limit')) * 1000 : 0
});

function syncFields() {
  $('custom-fields').hidden = !$('custom-on').checked;
  $('limit-fields').hidden = !$('limit-on').checked;
}

const settingsInputs = () => [...$('settings').querySelectorAll('input')];
const settingKey = (i) => i.id || `market-${i.value}`;

async function restoreSettings() {
  const { settings } = await localStore.get('settings');
  if (settings) for (const i of settingsInputs()) {
    const v = settings[settingKey(i)];
    if (v === undefined) continue;
    if (i.type === 'checkbox') i.checked = v; else i.value = v;
  }
  if (!pro) $('custom-on').checked = false;
  syncFields();
}

$('settings').addEventListener('submit', (e) => e.preventDefault());
$('settings').addEventListener('change', (e) => {
  if (e.target.id === 'custom-on' && e.target.checked && !pro) {
    e.target.checked = false;
    openPro();
    return;
  }
  if (e.target.type === 'number') e.target.value = clamp(e.target);
  syncFields();
  localStore.set({ settings: Object.fromEntries(settingsInputs().map((i) => [settingKey(i), i.type === 'checkbox' ? i.checked : i.value])) });
  processAll();
});

// Processing: a few workers share one queue

const workers = Array.from({ length: Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1)) }, () => {
  const w = { thread: new Worker('worker.js', { type: 'module' }), job: null };
  w.thread.onmessage = ({ data }) => { const job = w.job; w.job = null; finish(job, data); pump(); };
  w.thread.onerror = () => { const job = w.job; w.job = null; if (job) finish(job, { error: 'This photo could not be processed.' }); pump(); };
  return w;
});
let queue = [];

function pump() {
  for (const w of workers) {
    if (w.job || !queue.length) continue;
    w.job = queue.shift();
    w.thread.postMessage({ id: w.job.photo.id, file: w.job.photo.file, presets: w.job.presets, options: w.job.options });
  }
}

function finish(job, data) {
  if (!job || job.run !== run || !photos.includes(job.photo)) return;
  const { photo } = job;
  photo.state = data.error ? 'error' : 'done';
  photo.error = data.error;
  photo.source = data.source;
  photo.outputs = (data.outputs || []).map((o) => ({ ...o, preset: job.presets.find((p) => p.id === o.preset) }));
  nameOutputs();
  drawRow(photo);
  drawSummary();
}

function processAll() {
  run++;
  queue = [];
  const presets = chosenPresets();
  for (const p of photos) {
    p.state = presets.length ? 'waiting' : 'error';
    p.error = presets.length ? undefined : 'Choose at least one marketplace on the left.';
    p.outputs = [];
    drawRow(p);
    if (presets.length) queue.push({ run, photo: p, presets, options: chosenOptions() });
  }
  drawSummary();
  pump();
}

// Names depend on the order of the list, not on which photo finished first.
function nameOutputs() {
  const used = new Set();
  for (const p of photos) for (const o of p.outputs) o.name = outputName(p.file.name, o.preset, o.w, o.h, used);
}

function addFiles(list) {
  let files = [...list];
  if (!files.length) return;
  $('notice').textContent = '';
  if (!pro) {
    const room = Math.max(0, FREE_BATCH - photos.length);
    if (files.length > room) {
      const left = files.length - room;
      files = files.slice(0, room);
      const say = `Free works on ${FREE_BATCH} photos at a time, so ${left} ${left === 1 ? 'was' : 'were'} left out. Clear these when you're done and add the rest`;
      $('notice').textContent = `${say}${selling ? ', or get Pro for no limit.' : '.'}`;
    }
  }
  const presets = chosenPresets();
  for (const file of files) {
    const photo = { id: nextId++, file, outputs: [], urls: [], row: el('li'),
      state: presets.length ? 'waiting' : 'error', error: 'Choose at least one marketplace on the left.' };
    photos.push(photo);
    $('rows').append(photo.row);
    drawRow(photo);
    if (presets.length) queue.push({ run, photo, presets, options: chosenOptions() });
  }
  drawSummary();
  pump();
}

// Drawing

function drawRow(photo) {
  photo.urls.forEach(URL.revokeObjectURL);
  photo.urls = [];
  const title = el('h3', {}, photo.file.name);
  if (photo.source) title.append(el('span', { textContent: `  ${photo.source.w} × ${photo.source.h} px, ${formatBytes(photo.file.size)}` }));
  if (photo.state === 'waiting') return photo.row.replaceChildren(title, el('p', { className: 'working', textContent: 'Working…' }));
  if (photo.state === 'error') return photo.row.replaceChildren(title, el('p', { className: 'error', textContent: photo.error }));

  const sheet = el('div', { className: 'sheet' });
  for (const o of photo.outputs) {
    const url = URL.createObjectURL(o.blob);
    photo.urls.push(url);
    const shot = el('div', { className: 'shot' }, el('img', { src: url, alt: `${photo.file.name} prepared for ${o.preset.name}` }));
    if (o.framed) {
      shot.classList.add('framed');
      shot.style.setProperty('--inset', `${((1 - o.preset.fill) / 2) * 100}%`);
    }
    const save = el('a', { className: 'button quiet', href: url, textContent: 'Download' });
    save.dataset.output = o.preset.id;
    save.download = '';
    save.addEventListener('click', () => { save.download = o.name; });
    save.setAttribute('aria-label', `Download ${photo.file.name} for ${o.preset.name}`);
    sheet.append(el('figure', {}, shot,
      el('figcaption', {}, el('b', { textContent: o.preset.name }),
        el('span', { className: 'facts', textContent: `${o.w} × ${o.h} px, ${formatBytes(o.blob.size)}` }),
        el('span', { className: `verdict ${o.level}`, textContent: o.text })),
      save));
  }
  photo.row.replaceChildren(title, sheet);
}

function drawSummary() {
  $('results').hidden = !photos.length;
  document.body.classList.toggle('compact', photos.length > 0);
  const waiting = photos.filter((p) => p.state === 'waiting').length;
  const outputs = photos.flatMap((p) => p.outputs);
  const ready = outputs.filter((o) => o.level === 'ok').length;
  $('summary').textContent = waiting
    ? `Working on ${waiting} of ${photos.length} ${photos.length === 1 ? 'photo' : 'photos'}`
    : outputs.length ? `${ready} of ${outputs.length} files ready to upload` : 'No files made yet';
  $('zip').disabled = waiting > 0 || !outputs.length;
}

// Input

$('files').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
$('drop').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('files').click(); }
});
addEventListener('dragover', (e) => { e.preventDefault(); $('drop').classList.add('over'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
addEventListener('drop', (e) => { e.preventDefault(); $('drop').classList.remove('over'); addFiles(e.dataTransfer.files); });
addEventListener('paste', (e) => { if (e.clipboardData.files.length) addFiles(e.clipboardData.files); });

$('clear').addEventListener('click', () => {
  run++;
  queue = [];
  photos.flatMap((p) => p.urls).forEach(URL.revokeObjectURL);
  photos = [];
  $('rows').replaceChildren();
  $('notice').textContent = '';
  drawSummary();
});

$('zip').addEventListener('click', async () => {
  $('zip').disabled = true;
  try {
    const files = photos.flatMap((p) => p.outputs.map((o) => ({ name: `${o.preset.id}/${o.name}`, blob: o.blob })));
    const url = URL.createObjectURL(await makeZip(files));
    el('a', { href: url, download: 'listingfit.zip' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    $('notice').textContent = e.message;
  } finally {
    drawSummary();
  }
});

// Pro

function openPro() {
  $('pro-message').textContent = '';
  $('pro').showModal();
}

function drawPro() {
  $('open-pro').hidden = !selling && !pro;
  $('open-pro').textContent = pro ? 'Pro' : 'Get Pro';
  $('custom-box').hidden = !selling && !pro;
  $('pro-buy').hidden = pro;
  $('pro-owned').hidden = !pro;
  $('drop-hint').textContent = pro ? 'or click to choose them' : `or click to choose them, ${FREE_BATCH} at a time`;
}

document.querySelector('.free-count').textContent = FREE_BATCH;
if (selling) $('buy').href = CHECKOUT_URL;
$('open-pro').addEventListener('click', openPro);
$('close-pro').addEventListener('click', () => $('pro').close());

async function licenseAction(button, action) {
  button.disabled = true;
  $('pro-message').textContent = '';
  try {
    await action();
    pro = await license.isPro();
    if (!pro) { $('custom-on').checked = false; syncFields(); }
    $('notice').textContent = '';
    drawPro();
  } catch (e) {
    $('pro-message').textContent = e.message;
  } finally {
    button.disabled = false;
  }
}

$('activate').addEventListener('submit', (e) => {
  e.preventDefault();
  licenseAction(e.submitter, async () => { await license.activate($('key').value); $('key').value = ''; });
});
$('deactivate').addEventListener('click', (e) => licenseAction(e.target, () => license.deactivate()));

pro = selling && await license.isPro();
drawPro();
await restoreSettings();
document.body.dataset.ready = '';
