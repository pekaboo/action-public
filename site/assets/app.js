// Renders collect-tvbox-issue-urls/issue-urls.json and aggregate-app-sources/merged-source.json.
// All remote text is inserted with textContent; no data is ever parsed as HTML.
const DATA = {
  tvbox: 'collect-tvbox-issue-urls/issue-urls.json',
  state: 'collect-tvbox-issue-urls/state.json',
  apps: 'aggregate-app-sources/merged-source.json',
};
const RAW = 'https://raw.githubusercontent.com/pekaboo/action-public-dist/main/';
const KINDS = [
  { id: 'json', label: '.json', test: u => /\.json$/i.test(u.pathname) },
  { id: 'm3u', label: '.m3u', test: u => /\.m3u8?$/i.test(u.pathname) },
  { id: 'txt', label: '.txt', test: u => /\.txt$/i.test(u.pathname) },
  { id: 'github', label: 'GitHub', test: u => /(^|\.)github\.com$|^raw\.githubusercontent\.com$|cdn\.jsdelivr\.net$|^gh-proxy\.(com|org)$/.test(u.hostname) },
];

const h = (tag, attrs = {}, ...children) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
};

async function getJson(path) {
  const response = await fetch(path, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}

function kindOf(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return 'other'; }
  return KINDS.find(k => k.test(parsed))?.id ?? 'other';
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function copyButton(text, label = 'Copy') {
  const button = h('button', { type: 'button', class: 'btn sm', 'aria-label': `${label} ${text}` }, label);
  button.addEventListener('click', async () => {
    button.textContent = await copy(text) ? 'Copied' : 'Copy failed';
    setTimeout(() => { button.textContent = label; }, 1200);
  });
  return button;
}

document.querySelectorAll('[data-copy]').forEach(button => {
  button.addEventListener('click', async () => {
    const text = document.getElementById(button.dataset.copy).textContent;
    button.textContent = await copy(text) ? 'Copied' : 'Copy failed';
    setTimeout(() => { button.textContent = 'Copy'; }, 1200);
  });
});

/* ---- header ---- */
const header = document.querySelector('header.site');
const solid = () => header.classList.toggle('solid', scrollY > 40);
addEventListener('scroll', solid, { passive: true });
solid();

/* ---- TVBox ---- */
const tvbox = { items: [], kind: 'all', q: '' };

function renderTvbox() {
  const q = tvbox.q.toLowerCase();
  const items = tvbox.items.filter(({ url, name, kind }) =>
    (tvbox.kind === 'all' || kind === tvbox.kind) &&
    (!q || url.toLowerCase().includes(q) || name.toLowerCase().includes(q)));
  const list = document.getElementById('list-tvbox');
  list.replaceChildren(...items.map(({ url, name, kind }) => h('div', { class: 'row' },
    h('div', { class: 'nm' }, name,
      h('small', {},
        h('span', { class: `tag ${url.startsWith('http:') ? 'http' : ''}` }, url.startsWith('http:') ? 'http' : 'https'),
        kind !== 'other' && h('span', { class: `tag ${kind === 'github' ? 'gh' : ''}` }, KINDS.find(k => k.id === kind).label),
        hostOf(url))),
    h('a', { class: 'url', href: url, target: '_blank', rel: 'noopener noreferrer nofollow' }, url),
    h('div', { class: 'act' }, copyButton(url, 'Copy')))));
  document.getElementById('count-tvbox').textContent = `${items.length} of ${tvbox.items.length} URLs`;
}

function renderChips() {
  const counts = { all: tvbox.items.length };
  for (const { kind } of tvbox.items) counts[kind] = (counts[kind] ?? 0) + 1;
  const chips = [{ id: 'all', label: 'All' }, ...KINDS, { id: 'other', label: 'Other' }];
  const group = document.getElementById('chips-tvbox');
  group.replaceChildren(...chips.filter(c => counts[c.id]).map(c => {
    const chip = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(c.id === tvbox.kind) }, `${c.label} ${counts[c.id]}`);
    chip.addEventListener('click', () => { tvbox.kind = c.id; renderChips(); renderTvbox(); });
    return chip;
  }));
}

document.getElementById('q-tvbox').addEventListener('input', event => { tvbox.q = event.target.value.trim(); renderTvbox(); });

/* ---- Apps ---- */
const apps = { items: [], q: '' };

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
}

function renderApps() {
  const q = apps.q.toLowerCase();
  const items = apps.items.filter(app => !q ||
    [app.name, app.developerName, app.bundleIdentifier, app.subtitle, app.localizedDescription]
      .some(value => typeof value === 'string' && value.toLowerCase().includes(q)));
  const list = document.getElementById('list-apps');
  list.replaceChildren(...items.map(app => {
    const description = app.localizedDescription || app.subtitle || '';
    const details = [
      app.developerName && ['by ', app.developerName],
      app.bundleIdentifier && [app.bundleIdentifier],
      app.version && [`v${app.version}`],
      app.versionDate && [formatDate(app.versionDate)],
    ].filter(Boolean);
    return h('article', { class: 'app' },
      h('div', { class: 'top' },
        typeof app.iconURL === 'string' && /^https?:/i.test(app.iconURL)
          ? h('img', { src: app.iconURL, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : null,
        h('div', { class: 't' }, h('b', {}, app.name), details[0] && h('span', {}, details[0][1]))),
      description && h('p', { class: 'desc' }, description),
      h('div', { class: 'meta' }, details.slice(1).map(([v]) => h('span', {}, v))),
      h('div', { class: 'foot' },
        h('a', { class: 'btn sm', href: app.downloadURL, target: '_blank', rel: 'noopener noreferrer nofollow' }, 'Download'),
        copyButton(app.downloadURL, 'Copy link')));
  }));
  document.getElementById('count-apps').textContent = `${items.length} of ${apps.items.length} apps`;
}

document.getElementById('q-apps').addEventListener('input', event => { apps.q = event.target.value.trim(); renderApps(); });

/* ---- load ---- */
function state(container, message) {
  document.getElementById(container).replaceChildren(h('div', { class: 'state', role: 'status' }, message));
}

async function loadTvbox() {
  try {
    const data = await getJson(DATA.tvbox);
    tvbox.items = (data.urls ?? []).filter(item => typeof item?.url === 'string').map(item => ({
      url: item.url, name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : hostOf(item.url), kind: kindOf(item.url),
    }));
    renderChips();
    renderTvbox();
    document.getElementById('s-urls').textContent = tvbox.items.length.toLocaleString();
    document.getElementById('s-https').textContent = `${Math.round(100 * tvbox.items.filter(i => i.url.startsWith('https:')).length / Math.max(1, tvbox.items.length))}%`;
    document.getElementById('hero-cap').textContent = `${tvbox.items.length.toLocaleString()} TVBox URLs · Updated daily`;
  } catch (error) {
    state('list-tvbox', `TVBox list unavailable: ${error.message}`);
  }
  try {
    const { lastSuccessfulStart } = await getJson(DATA.state);
    document.getElementById('s-updated').textContent = lastSuccessfulStart ? lastSuccessfulStart.slice(0, 10) : '—';
  } catch { /* the collection date is informational */ }
}

async function loadApps() {
  try {
    const data = await getJson(DATA.apps);
    apps.items = (data.apps ?? []).filter(app => typeof app?.name === 'string' && typeof app?.downloadURL === 'string');
    renderApps();
    document.getElementById('s-apps').textContent = apps.items.length.toLocaleString();
  } catch (error) {
    state('list-apps', `App source unavailable: ${error.message}`);
  }
}

document.getElementById('url-tvbox').textContent = RAW + DATA.tvbox;
document.getElementById('url-apps').textContent = RAW + DATA.apps;
loadTvbox();
loadApps();
