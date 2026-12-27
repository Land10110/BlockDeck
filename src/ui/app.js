'use strict';
const $ = (id) => document.getElementById(id);
async function call(...a) {
  const r = await window.deck.call(...a);
  if (r.ok) return r.value;
  throw Object.assign(new Error(r.error), { code: r.code });
}

/** Build DOM. Text always goes in as text, so player chat and mod pages can never inject markup. */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && k !== 'list' && typeof v !== 'object') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter((x) => x != null && x !== false));
  return el;
}
const svg = (tag, attrs) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const gb = (mb) => `${(mb / 1024).toFixed(mb % 1024 ? 1 : 0)} GB`;
const size = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
const when = (t) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const count = (n) => Intl.NumberFormat('en', { notation: 'compact' }).format(n);
const since = (t) => { const m = Math.floor((Date.now() - t) / 60000); return m < 1 ? 'under a minute' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const link = (url, text) => h('a', { href: url, onclick: (e) => { e.preventDefault(); call('link', url); } }, text);
const STATE = { offline: 'Off', starting: 'Starting', running: 'On', stopping: 'Stopping', crashed: 'Crashed', installing: 'Setting up', broken: 'Setup failed' };

const app = { servers: new Map(), machine: null, types: null, tunnel: null, page: 'home', id: null, tab: 'console', hooks: {}, net: new Map() };
const cur = () => app.servers.get(app.id);

function toast(text, bad) { const box = $('toasts'); for (const x of [...box.children]) if (x.textContent === text) x.remove(); while (box.childElementCount > 1) box.firstChild.remove(); const t = h('div', { class: `toast${bad ? ' bad' : ''}` }, text); $('toasts').append(t); setTimeout(() => t.remove(), bad ? 9000 : 4500); }
/** Run an action from a button: disable it meanwhile, and show any error in plain words. */
async function act(btn, fn) {
  if (btn) btn.disabled = true;
  try { return await fn(); }
  catch (e) {
    if (e.code === 'EULA') return eulaDialog();
    if (e.code === 'PORT') return ask('That port is taken', `${e.message} It may be another Minecraft server. BlockDeck can move this server to a free port and start it.`, 'Use a free port', async () => { const id = app.id, p = await call('useFreePort', id); toast(`Now on port ${p}.`); await network(id); await call('start', id); });
    if (e.code === 'LEFTOVER') return ask('This server is still running from last time', 'BlockDeck was closed while the server was on. Stop that copy and start fresh?', 'Stop it and start', async () => { await call('killLeftover', app.id); await call('start', app.id); });
    toast(e.message, true);
  } finally { if (btn) btn.disabled = false; }
}
function dialog(...kids) { const d = $('dialog'); d.replaceChildren(h('div', { class: 'stack' }, ...kids)); d.showModal(); return () => d.close(); }
function ask(title, text, yes, fn, bad) {
  const close = dialog(h('h2', null, title), h('p', { class: 'soft' }, text), h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), h('button', { class: `btn ${bad ? 'bad' : 'go'}`, onclick: () => { close(); act(null, fn); } }, yes)));
}
function eulaDialog() {
  const id = app.id, box = h('input', { type: 'checkbox', onchange: () => (ok.disabled = !box.checked) });
  const ok = h('button', { class: 'btn go', disabled: true, onclick: () => { close(); act(null, async () => { await call('acceptEula', id); await call('start', id); }); } }, 'Accept and start');
  const close = dialog(h('h2', null, 'Accept the Minecraft EULA'), h('p', { class: 'soft' }, 'Mojang asks everyone who runs a server to accept their license first.'), h('label', { class: 'check' }, box, h('span', null, 'I have read and accept the ', link('https://aka.ms/MinecraftEULA', 'Minecraft EULA'))), h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), ok));
}

// Every server gets its own block texture, drawn from its name.
const tiles = new Map();
function tile(seed) {
  if (!tiles.has(seed)) {
    let x = 2166136261; for (const c of seed) x = Math.imul(x ^ c.codePointAt(0), 16777619) >>> 0;
    const rnd = () => ((x = Math.imul(x ^ (x >>> 15), 2246822519) + 0x6d2b79f5 >>> 0) >>> 8) / 16777216;
    const base = [[104, 144, 66], [134, 96, 67], [125, 125, 125], [162, 130, 78], [92, 219, 213], [224, 137, 90], [95, 160, 131], [151, 109, 77], [178, 76, 76], [216, 203, 155]][Math.floor(rnd() * 10)];
    const cap = rnd() < 0.5 ? [112, 178, 74] : null, c = document.createElement('canvas'); c.width = c.height = 8;
    const g = c.getContext('2d'), edge = Array.from({ length: 8 }, () => 1 + Math.floor(rnd() * 3));
    for (let py = 0; py < 8; py++) for (let px = 0; px < 8; px++) { const p = cap && py < edge[px] ? cap : base, k = 0.78 + rnd() * 0.4; g.fillStyle = `rgb(${p.map((v) => Math.min(255, Math.round(v * k))).join(',')})`; g.fillRect(px, py, 1, 1); }
    tiles.set(seed, c.toDataURL());
  }
  return h('img', { class: 'tile', src: tiles.get(seed), alt: '' });
}

// ---------- navigation ----------
function go(page, id, tab) { app.page = page; if (id !== undefined) app.id = id; if (tab) app.tab = tab; render(); }
function side() {
  $('side').replaceChildren(
    ...[...app.servers.values()].sort((a, b) => a.createdAt - b.createdAt).map((s) => h('button', { class: 'srv', 'aria-current': String(app.page === 'server' && app.id === s.id), onclick: () => go('server', s.id, app.page === 'server' ? app.tab : 'console') }, tile(s.id), h('span', null, h('b', null, s.name), h('span', { class: `state ${s.status}` }, s.status === 'running' && s.players.length ? `On, ${s.players.length} playing` : STATE[s.status])))),
    h('button', { class: `btn wide${app.servers.size ? '' : ' go'}`, onclick: () => go('new') }, 'New server'));
}
function render() {
  app.hooks = {}; side();
  if (app.page === 'server' && !cur()) app.page = 'home';
  ({ home, new: orderPage, server: serverPage })[app.page]();
}
function home() {
  const first = [...app.servers.keys()][0];
  if (first) return go('server', first, 'console');
  $('main').replaceChildren(h('div', { class: 'body' }, h('div', { class: 'hero' }, tile('blockdeck'), h('h1', null, 'Your PC is the host'), h('p', { class: 'soft' }, `Pick a version, add mods, and give friends anywhere an address to join. This PC has ${gb(app.machine.totalMb)} of RAM and ${app.machine.cores} CPU threads to work with.`), h('button', { class: 'btn go', onclick: () => go('new') }, 'Create your first server'))));
}

// ---------- order page ----------
const ABOUT = {
  paper: 'Fast and smooth. Add plugins; friends join with normal Minecraft.', fabric: 'Light mods. Friends often need the same mods.', neoforge: 'Big modern mods. Friends need the same mods.',
  forge: 'Big mods, including older versions. Friends need the same mods.', purpur: 'Paper with many extra switches to play with.', vanilla: 'Exactly what Mojang ships. No mods or plugins.',
};
const EDITIONS = [{ key: 'java', title: 'Java', text: 'For friends on a computer: Windows, Mac or Linux. Has mods and plugins.' }, { key: 'bedrock', title: 'Bedrock', text: 'For friends on phones, tablets and Minecraft for Windows. No Java mods.' }];
const PLANS = [['Small', 2048, 2, '1 to 5 friends, no mods'], ['Medium', 4096, 4, 'Up to 15 friends, or a few mods'], ['Large', 8192, 6, 'Mod packs or a busy server']];
function radio(list, pick, get) {
  const g = h('div', { class: 'cards', role: 'radiogroup' });
  const draw = () => [...g.children].forEach((c, i) => { const on = get() === list[i].key; c.setAttribute('aria-checked', String(on)); c.tabIndex = on || (i === 0 && !list.some((l) => l.key === get())) ? 0 : -1; });
  g.append(...list.map((l) => h('button', { class: 'card', role: 'radio', type: 'button', onclick: () => { pick(l.key); draw(); } }, h('b', null, l.title), h('small', null, l.text))));
  g.addEventListener('keydown', (e) => { const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!d) return; e.preventDefault(); const i = [...g.children].indexOf(document.activeElement), n = g.children[(i + d + list.length) % list.length]; n.click(); n.focus(); });
  g.draw = draw; draw(); return g;
}
function slider(label, min, max, step, value, fmt, on) {
  const out = h('span', { class: 'soft' }, fmt(value)), r = h('input', { type: 'range', min, max, step, value, oninput: () => { out.textContent = fmt(+r.value); on(+r.value); } });
  r.value = value;
  const f = h('label', { class: 'field' }, h('span', { class: 'row' }, h('span', { class: 'grow' }, label), out), r);
  f.set = (v) => { r.value = v; out.textContent = fmt(+r.value); }; return f;
}
const select = (opts, value, on) => { const s = h('select', { onchange: () => on(s.value) }, opts.map(([v, t]) => h('option', { value: v }, t))); s.value = value; return s; };
const field = (label, input, help) => h('label', { class: 'field' }, h('span', null, label), input, help && h('span', { class: 'faint' }, help));

async function fillVersions(sel, type, keep) {
  sel.disabled = true; sel.replaceChildren(h('option', { value: '' }, 'Loading versions'));
  try {
    const list = await call('versions', type);
    sel.replaceChildren(...list.map((v) => h('option', { value: v.id }, v.early ? `${v.id} (early build)` : type === 'bedrock' ? v.id.replace(/^1\.(\d+\.\d+)\..*/, '$1') + ` (server ${v.id})` : v.id)));
    if (list.some((v) => v.id === keep)) sel.value = keep;
    sel.disabled = false;
  } catch (e) { sel.replaceChildren(h('option', { value: '' }, 'Could not load versions')); toast(e.message, true); }
}
function orderPage() {
  const m = app.machine, cap = (mb) => Math.min(mb, m.maxServerMb);
  const o = { name: '', type: 'paper', version: '', memoryMb: cap(4096), cores: Math.min(4, m.cores), gamemode: 'survival', difficulty: 'normal', maxPlayers: 10, seed: '', whitelist: false, eula: false };
  const sum = h('aside', { class: 'box summary' }), note = h('p', { class: 'faint' }), isB = () => o.type === 'bedrock'; let javaType = 'paper';
  const plan = () => PLANS.find(([, mb, c]) => cap(mb) === o.memoryMb && Math.min(c, m.cores) === o.cores)?.[0] || null;
  const create = h('button', { class: 'btn go wide', onclick: () => act(create, async () => { const v = await call('create', o); app.servers.set(v.id, v); go('server', v.id, 'console'); }) }, 'Create server');
  const draw = () => {
    for (const e of javaOnly) e.hidden = isB(); for (const e of bedrockOnly) e.hidden = !isB();
    create.disabled = !(o.name.trim() && o.version && o.eula);
    sum.replaceChildren(h('h2', null, o.name.trim() || 'Your server'), h('dl', null, ...[['Type', app.types[o.type].name], ['Version', o.version || 'Loading'], ['RAM', isB() ? 'As needed' : gb(o.memoryMb)], ['CPU', `${o.cores} of ${m.cores} threads`], ['Players', o.maxPlayers]].flatMap(([a, b]) => [h('dt', null, a), h('dd', null, String(b))])),
      h('div', { class: 'total' }, h('span', null, 'Per month'), h('span', null, '$0')), h('p', { class: 'faint' }, 'Runs on this PC. Friends can play while it is on.'), create,
      create.disabled && h('p', { class: 'faint', style: 'margin-top:8px' }, !o.name.trim() ? 'Give it a name to continue.' : !o.version ? 'Pick a version to continue.' : 'Accept the EULA to continue.'));
  };
  const ver = h('select', { onchange: () => { o.version = ver.value; draw(); about(); } });
  const about = async () => { note.textContent = ''; const at = o.version; const t = at && await call('versionNote', o.type, at).catch(() => null); if (o.version === at) note.textContent = t || ''; };
  const load = async () => { const type = o.type, keep = o.version; o.version = ''; draw(); await fillVersions(ver, type, keep); if (o.type === type) { o.version = ver.value; draw(); about(); } };
  const ram = slider('RAM', 1024, m.maxServerMb, 512, o.memoryMb, gb, (v) => { o.memoryMb = v; plans.draw(); draw(); }), cpu = slider('CPU threads', 1, m.cores, 1, o.cores, String, (v) => { o.cores = v; plans.draw(); draw(); });
  const plans = radio(PLANS.map(([t, mb, c, x]) => ({ key: t, title: t, text: `${gb(cap(mb))}, ${Math.min(c, m.cores)} threads. ${x}` })), (k) => { const p = PLANS.find((q) => q[0] === k); o.memoryMb = cap(p[1]); o.cores = Math.min(p[2], m.cores); ram.set(o.memoryMb); cpu.set(o.cores); draw(); }, plan);
  const typeBox = h('section', { class: 'section' }, h('h2', null, 'Type'), radio(Object.keys(ABOUT).map((k) => ({ key: k, title: app.types[k].name, text: ABOUT[k] })), (k) => { o.type = javaType = k; load(); }, () => o.type));
  const sameVersion = h('p', { class: 'faint' }, 'Friends need this same version in their Minecraft launcher.'), newest = h('p', { class: 'faint' }, 'Phones update Minecraft by themselves, so the newest version is almost always right. BlockDeck tells you when a new one comes out.');
  const privacy = h('span', null, ' and the ', link('https://go.microsoft.com/fwlink/?LinkId=521839', 'Microsoft Privacy Statement')), noRam = h('p', { class: 'faint' }, 'Bedrock takes only the memory it needs, often well under 2 GB, so there is nothing to set.');
  const javaOnly = [typeBox, plans, ram, sameVersion], bedrockOnly = [newest, privacy, noRam];
  const name = h('input', { type: 'text', maxLength: 40, placeholder: 'Weekend survival', oninput: () => { o.name = name.value; draw(); } });
  const eula = h('input', { type: 'checkbox', onchange: () => { o.eula = eula.checked; draw(); } }), wl = h('input', { type: 'checkbox', onchange: () => (o.whitelist = wl.checked) });
  const max = h('input', { type: 'number', min: 1, max: 500, value: 10, oninput: () => { o.maxPlayers = +max.value || 10; draw(); } }), seed = h('input', { type: 'text', maxLength: 100, placeholder: 'Random', oninput: () => (o.seed = seed.value) });
  $('main').replaceChildren(h('div', { class: 'body' }, h('div', { class: 'order' }, h('div', { class: 'steps' },
    h('h1', null, 'New server'),
    field('Server name', name),
    h('section', { class: 'section' }, h('h2', null, 'Edition'), radio(EDITIONS, (k) => { o.type = k === 'bedrock' ? k : javaType; load(); }, () => (isB() ? 'bedrock' : 'java')), h('p', { class: 'faint' }, 'Java and Bedrock players cannot join each other, so pick the one your friends have.')),
    typeBox,
    h('section', { class: 'section' }, h('h2', null, 'Minecraft version'), h('div', { style: 'max-width:280px' }, ver), sameVersion, newest, note),
    h('section', { class: 'section' }, h('h2', null, 'Specs'), plans, h('div', { class: 'two' }, ram, cpu), noRam, h('p', { class: 'faint' }, `${m.cpu}. BlockDeck keeps 3 GB back so Windows stays usable.`)),
    h('section', { class: 'section' }, h('h2', null, 'World'), h('div', { class: 'two' }, field('Game mode', select([['survival', 'Survival'], ['creative', 'Creative'], ['adventure', 'Adventure']], 'survival', (v) => (o.gamemode = v))), field('Difficulty', select([['peaceful', 'Peaceful'], ['easy', 'Easy'], ['normal', 'Normal'], ['hard', 'Hard']], 'normal', (v) => (o.difficulty = v))), field('Most players at once', max), field('World seed', seed)),
      h('label', { class: 'check' }, wl, h('span', null, 'Only people I invite can join ', h('span', { class: 'faint' }, '(whitelist; you add names on the Players tab)')))),
    h('label', { class: 'check' }, eula, h('span', null, 'I have read and accept the ', link('https://aka.ms/MinecraftEULA', 'Minecraft EULA'), privacy, '. Mojang requires this to run a server.'))), sum)));
  draw(); load(); name.focus();
}

// ---------- server page ----------
const TABS = { console: 'Console', players: 'Players', addons: 'Mods', world: 'Play worldwide', files: 'Files', backups: 'Backups', settings: 'Settings' };
function serverPage() {
  const top = h('header', { class: 'head' }), banner = h('div'), body = h('div', { class: 'body' });
  $('main').replaceChildren(top, banner, body);
  const draw = () => {
    const s = cur(); if (!s) return go('home');
    const busy = ['starting', 'running', 'stopping'].includes(s.status), b = (t, c, fn, dis) => { const x = h('button', { class: `btn ${c}`, disabled: dis, onclick: () => act(x, fn) }, t); return x; };
    const buttons = s.status === 'installing' ? [] : s.status === 'broken' ? [b('Try setup again', 'go', () => call('install', s.id))] : busy ? [
      b('Restart', '', () => call('restart', s.id), s.status !== 'running'),
      s.status === 'stopping' ? h('button', { class: 'btn bad', onclick: () => ask('Force stop the server?', 'Use this only if it is stuck. The last few minutes of building may be lost.', 'Force stop', () => call('kill', s.id), true) }, 'Force stop') : h('button', { class: 'btn', onclick: () => act(null, () => call('stop', s.id)) }, 'Stop')] : [b('Start', 'go', () => call('start', s.id))];
    const net = app.net.get(s.id), a = net && bestAddress(net);
    const focused = document.activeElement?.closest?.('.tabs') ? app.tab : null;
    top.replaceChildren(h('div', { class: 'top' }, tile(s.id), h('div', { class: 'grow' }, h('h1', null, s.name), h('div', { class: 'meta' }, h('span', { class: `state ${s.status}` }, STATE[s.status]), h('span', { class: 'soft' }, `${s.typeName} ${s.version}`), a && h('button', { class: 'btn small mono', title: `Copy address (${a.who})`, onclick: () => copy(a.text) }, a.text))), h('div', { class: 'row' }, buttons)),
      h('div', { class: 'tabs', role: 'tablist' }, Object.entries(TABS).filter(([k]) => k !== 'addons' || s.addons).map(([k, t]) => h('button', { role: 'tab', id: `tab-${k}`, 'aria-selected': String(app.tab === k), onclick: () => { app.tab = k; open(); draw(); } }, k === 'addons' && s.addons === 'plugins' ? 'Plugins' : t))));
    if (focused) $(`tab-${focused}`)?.focus();
    const news = s.update && !s.progress && !s.hint;
    banner.className = s.progress || s.hint || news ? `banner${s.hint && !s.progress ? ' bad' : ''}` : '';
    banner.replaceChildren(...(s.progress ? [h('p', null, s.progress.text + (s.progress.pct != null ? `, ${Math.round(s.progress.pct * 100)}%` : '')), h('div', { class: `bar${s.progress.pct == null ? ' wait' : ''}`, style: 'width:240px' }, h('i', { style: s.progress.pct != null ? `width:${s.progress.pct * 100}%` : '' }))] : s.hint ? [h('p', null, s.hint)] : news ? [...(!s.bedrock ? [h('p', null, `Minecraft ${s.update} is ready for ${s.typeName}.`), h('button', { class: 'btn small', onclick: (e) => act(e.target, () => versionDialog(s, s.type, s.update)) }, 'See what changes'), h('button', { class: 'btn small', onclick: () => act(null, () => call('hideUpdate', s.id)) }, 'Hide')] : [h('p', null, `Bedrock ${s.update} is out. Friends whose game has updated cannot join until you update too.`), h('button', { class: 'btn small', onclick: () => ask(`Update to Bedrock ${s.update}?`, 'A backup is made first. If the server is on, it goes off for about a minute.', 'Update', () => call('updateBedrock', s.id)) }, 'Update')])] : []));
  };
  const open = () => { app.hooks = { server: app.hooks.head, head: draw }; body.className = 'body'; body.replaceChildren(); if (app.tab === 'addons' && !cur().addons) app.tab = 'console'; ({ console: consoleTab, players, addons, world, files, backups, settings })[app.tab](body); };
  draw(); open(); network(app.id).then(draw).catch(() => {});
  app.hooks.head = draw;
}
/** Show what a version change does to the mods before doing it. */
async function versionDialog(s, type, version) {
  const p = s.bedrock ? null : await call('versionPlan', s.id, { type, version }), word = s.addons || 'mods', off = p ? [...p.missing, ...p.unknown] : [];
  const row = (t, l, cls) => l.length ? h('p', null, h('b', null, t), ' ', h('span', { class: cls }, l.join(', '))) : null;
  const older = cmp(version, s.version) < 0;
  const go = h('button', { class: 'btn go', onclick: () => { close(); act(null, async () => { const r = await call('changeVersion', s.id, { type, version }); toast(r.off.length ? `Now on ${version}. Turned off for now: ${r.off.join(', ')}.` : `Now on ${version}. Press Start.`, !!r.off.length); }); } }, `Change to ${version}`);
  const close = dialog(h('h2', null, `${app.types[type].name} ${s.version} to ${version}`), h('p', { class: 'soft' }, 'A backup is made first, and the server goes off while it changes. Friends need the same version in their launcher.'),
    older && h('p', { class: 'tag', style: 'white-space:normal' }, 'This is an older version. Worlds often break when they go back, so keep the backup.'),
    p && row(`These ${word} update with it:`, p.ready, 'soft'), row(`No ${version} release yet, so they get turned off:`, p?.missing || [], 'tag'), row(`Not from Modrinth, so BlockDeck cannot check them. They get turned off:`, p?.unknown || [], 'tag'),
    off.length > 0 && h('p', { class: 'faint' }, 'Nothing is deleted. If your world needs one of these, stay on this version.'),
    h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => close() }, 'Stay here'), go));
}
const cmp = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 4; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
async function network(id) { const n = await call('network', id); app.net.set(id, n); return n; }
const withPort = (host, port) => (port === (cur()?.bedrock ? 19132 : 25565) ? host : `${host}:${port}`);
const split = (a) => { const i = a.lastIndexOf(':'); return i < 0 ? [a, cur()?.bedrock ? '19132' : '25565'] : [a.slice(0, i), a.slice(i + 1)]; };
function bestAddress(n) {
  if (n.tunnelAddress) return { text: n.tunnelAddress, who: 'anyone in the world', far: true };
  if (n.upnpWanted && n.publicIp) return { text: withPort(n.publicIp, n.port), who: 'anyone in the world', far: true };
  return { text: withPort(n.lan, n.port), who: 'people on your Wi-Fi' };
}
function copy(t) { call('copy', t); toast(`Copied ${t}`); }

function consoleTab(body) {
  const s = cur(), id = s.id; body.classList.add('flush');
  const lines = h('div', { class: 'lines', role: 'log', tabIndex: 0, 'aria-label': 'Server console' }), jump = h('button', { class: 'btn small jump', hidden: true, onclick: () => { stick = true; bottom(); } }, 'Jump to latest');
  let stick = true, last = 0; const bottom = () => { lines.scrollTop = lines.scrollHeight; jump.hidden = true; };
  lines.addEventListener('scroll', () => { stick = lines.scrollHeight - lines.scrollTop - lines.clientHeight < 40; if (stick) jump.hidden = true; });
  const add = (list) => {
    const f = document.createDocumentFragment();
    for (const l of list) if (l.n > last) { last = l.n; f.append(h('div', { class: l.k }, l.t)); }
    if (!f.childNodes.length) return;
    lines.querySelector('.empty')?.remove(); lines.append(f);
    while (lines.childElementCount > 2000) lines.firstChild.remove();
    stick ? bottom() : (jump.hidden = false);
  };
  const past = []; let at = 0;
  const input = h('input', { type: 'text', spellcheck: false, 'aria-label': 'Command', onkeydown: (e) => {
    if (e.key === 'Enter' && input.value.trim()) { const c = input.value; act(null, async () => { await call('command', id, c); past.push(c); at = past.length; input.value = ''; stick = true; }); }
    else if (e.key === 'ArrowUp' && at > 0) { e.preventDefault(); input.value = past[--at]; } else if (e.key === 'ArrowDown') { e.preventDefault(); at = Math.min(past.length, at + 1); input.value = past[at] || ''; }
  } });
  const cpu = vital('CPU', (p) => `${Math.round(p.cpu)}%`, (p) => p.cpu, () => 100, () => `of ${cur().cores} threads`), ram = vital('Memory', (p) => gb1(p.mb), (p) => p.mb, () => (cur().bedrock ? 2048 : cur().memoryMb * 1.25), () => (cur().bedrock ? 'takes what it needs' : `${gb(cur().memoryMb)} for the game`));
  const who = h('div', { class: 'num' }), up = h('div', { class: 'num' }), names = h('div', { class: 'faint' });
  const live = () => { const c = cur(); if (!c) return; const on = ['starting', 'running', 'stopping'].includes(c.status); input.disabled = !on; input.placeholder = on ? 'Type a command, for example: time set day' : 'Start the server to send commands'; who.textContent = c.players.length; names.textContent = c.players.map((p) => p.name).join(', ') || 'Nobody yet'; up.textContent = c.startedAt ? since(c.startedAt) : 'Off'; if (!on) { cpu.clear(); ram.clear(); } };
  body.append(h('div', { class: 'console' }, h('div', { class: 'lineswrap' }, lines, jump), h('div', { class: 'prompt' }, input)), h('aside', { class: 'vitals' }, cpu.el, ram.el, h('div', { class: 'vital' }, h('h3', null, 'Players'), who, names), h('div', { class: 'vital' }, h('h3', null, 'On for'), up)));
  lines.append(h('div', { class: 'empty' }, 'Nothing here yet. Press Start and the server will talk to you here.'));
  live(); const timer = setInterval(() => (body.contains(up) ? live() : clearInterval(timer)), 15000);
  const head = app.hooks.head; app.hooks.server = () => { head?.(); live(); };
  app.hooks.log = (sid, l) => sid === id && add(l); app.hooks.stats = (sid, p) => { if (sid === id) { cpu.push(p); ram.push(p); } };
  call('log', id).then((l) => { const early = last; if (early) { lines.replaceChildren(); last = 0; } add(l); }); call('stats', id).then((l) => { if (cur()?.startedAt) l.forEach((p) => { cpu.push(p); ram.push(p); }); });
}
const gb1 = (mb) => (mb < 1000 ? `${mb} MB` : `${(mb / 1024).toFixed(1)} GB`);
/** A number with its last five minutes as a line. Hover reads any point. */
function vital(title, fmt, val, max, of) {
  const num = h('div', { class: 'num' }, 'Off'), sub = h('div', { class: 'of' }), tip = h('div', { class: 'tip', hidden: true }), s = svg('svg', { viewBox: '0 0 150 46', preserveAspectRatio: 'none', role: 'img', 'aria-label': `${title}, last five minutes` });
  const area = svg('path', { fill: '#45ad8b', 'fill-opacity': '.14' }), line = svg('path', { fill: 'none', stroke: '#45ad8b', 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round' }), base = svg('path', { d: 'M0 45.5H150', stroke: '#383d48', 'vector-effect': 'non-scaling-stroke' }), hair = svg('path', { stroke: '#8d909b', 'vector-effect': 'non-scaling-stroke' });
  s.append(base, area, line, hair); let pts = [];
  const X = (i) => 150 - (pts.length - 1 - i), Y = (p) => 45 - Math.min(1, val(p) / max()) * 42;
  const draw = () => { const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(i)} ${Y(p).toFixed(1)}`).join(''); line.setAttribute('d', d); area.setAttribute('d', pts.length > 1 ? `${d}V45H${X(0)}Z` : ''); };
  const wrap = h('div', { class: 'spark', onpointermove: (e) => { if (!pts.length) return; const r = wrap.getBoundingClientRect(), i = Math.max(0, Math.min(pts.length - 1, Math.round((e.clientX - r.left) / r.width * 150) - 150 + pts.length - 1)); hair.setAttribute('d', `M${X(i)} 0V45`); tip.hidden = false; tip.replaceChildren(h('b', null, fmt(pts[i])), h('span', { class: 'faint' }, ` ${new Date(pts[i].at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`)); tip.style.left = `${Math.min(r.width - tip.offsetWidth, Math.max(0, X(i) / 150 * r.width - tip.offsetWidth / 2))}px`; }, onpointerleave: () => { tip.hidden = true; hair.setAttribute('d', ''); } }, s, tip);
  return { el: h('div', { class: 'vital' }, h('h3', null, title), num, sub, wrap), push(p) { pts.push(p); if (pts.length > 150) pts.shift(); num.textContent = fmt(p); sub.textContent = of(); draw(); }, clear() { pts = []; num.textContent = 'Off'; sub.textContent = ''; draw(); } };
}

function players(body) {
  if (cur().bedrock) return bedrockPlayers(body);
  const id = app.id, online = h('div', { class: 'items' }), lists = h('div', { class: 'two' }), name = h('input', { type: 'text', maxLength: 30, placeholder: 'Player name', spellcheck: false, style: 'max-width:240px' });
  const run = async (cmd, n, done) => { if (!/^[A-Za-z0-9_.*]{1,20}$/.test(n)) throw new Error('Type a Minecraft player name first.'); await call('command', id, cmd.replace('%', n)); toast(done.replace('%', n)); setTimeout(saved, 900); };
  const cmdBtn = (label, cmd, done, cls = '') => { const b = h('button', { class: `btn small ${cls}`, onclick: () => act(b, () => run(cmd, name.value.trim(), done)) }, label); return b; };
  const draw = () => { const s = cur(); online.replaceChildren(...(s.players.length ? s.players.map((p) => h('div', { class: 'item' }, h('div', { class: 'grow' }, h('b', null, p.name), h('div', { class: 'faint' }, `Here for ${since(p.since)}`)), ...[['Make admin', 'op %', '% is now an admin'], ['Kick', 'kick %', 'Kicked %'], ['Ban', 'ban %', 'Banned %']].map(([t, c, d]) => h('button', { class: `btn small${t === 'Ban' ? ' bad' : ''}`, onclick: () => (t === 'Ban' ? ask(`Ban ${p.name}?`, 'They cannot come back until you unban them.', 'Ban', () => run(c, p.name, d), true) : act(null, () => run(c, p.name, d))) }, t)))) : [h('div', { class: 'none' }, s.status === 'running' ? 'Nobody is playing right now.' : 'Start the server to see who is playing.')])); };
  const saved = async () => {
    const read = async (f) => { try { return JSON.parse(await call('fileRead', id, f)).map((x) => x.name).filter(Boolean); } catch { return []; } };
    const all = await Promise.all(['ops.json', 'whitelist.json', 'banned-players.json'].map(read));
    lists.replaceChildren(...[['Admins', 'deop %', 'Remove', '% is no longer an admin'], ['Invited (whitelist)', 'whitelist remove %', 'Remove', 'Removed %'], ['Banned', 'pardon %', 'Unban', 'Unbanned %']].map(([t, c, l, d], i) => h('section', { class: 'section' }, h('h2', null, t), h('div', { class: 'items' }, all[i].length ? all[i].map((n) => h('div', { class: 'item' }, h('span', { class: 'grow' }, n), h('button', { class: 'btn small', onclick: () => act(null, () => run(c, n, d)) }, l))) : h('div', { class: 'none' }, 'Empty')))));
  };
  body.append(h('div', { class: 'stack' }, h('section', { class: 'section' }, h('h2', null, 'Playing now'), online), h('section', { class: 'section' }, h('h2', null, 'Manage a player'), h('div', { class: 'row' }, name, cmdBtn('Invite', 'whitelist add %', 'Invited %'), cur().crossplay && (() => { const b = h('button', { class: 'btn small', onclick: () => act(b, async () => { const n = name.value.trim().replace(/^\./, '').replace(/ /g, '_'); if (!/^[\p{L}\p{N}_#]{1,30}$/u.test(n)) throw new Error('Type their Xbox gamertag first.'); await call('command', id, `fwhitelist add ${n}`); toast(`Inviting ${n}. The console says if it worked.`); setTimeout(saved, 2500); }) }, 'Invite Bedrock'); return b; })(), cmdBtn('Make admin', 'op %', '% is now an admin'), cmdBtn('Ban', 'ban %', 'Banned %', 'bad')), h('p', { class: 'faint' }, 'The server has to be on for these. Admins can run every command, so only pick people you trust.')), lists));
  draw(); saved(); const head = app.hooks.head; app.hooks.server = () => { head?.(); draw(); };
}

function bedrockPlayers(body) {
  const id = app.id, online = h('div', { class: 'items' }), lists = h('div', { class: 'two' }), name = h('input', { type: 'text', maxLength: 40, placeholder: 'Xbox gamertag', spellcheck: false, style: 'max-width:240px' });
  const saved = async () => {
    const p = await call('people', id), box = (t, l, none) => h('section', { class: 'section' }, h('h2', null, t), h('div', { class: 'items' }, l.length ? l : h('div', { class: 'none' }, none)));
    lists.replaceChildren(box('Admins', p.admins.map((a) => h('div', { class: 'item' }, h('span', { class: 'grow' }, a.name), h('button', { class: 'btn small', onclick: () => act(null, async () => { await call('setAdmin', id, a.xuid, false); await saved(); }) }, 'Remove'))), 'Empty'),
      box('Invited', p.invited.map((a) => h('div', { class: 'item' }, h('span', { class: 'grow' }, a.name), h('button', { class: 'btn small', onclick: () => act(null, async () => { await call('invite', id, a.name, false); await saved(); }) }, 'Remove'))), 'Empty'));
  };
  const quote = (n) => `"${n.replace(/"/g, '')}"`;
  const draw = () => { const s = cur(); online.replaceChildren(...(s.players.length ? s.players.map((p) => h('div', { class: 'item' }, h('div', { class: 'grow' }, h('b', null, p.name), h('div', { class: 'faint' }, `Here for ${since(p.since)}`)), h('button', { class: 'btn small', onclick: () => act(null, async () => { await call('command', id, `op ${quote(p.name)}`); toast(`${p.name} is now an admin`); setTimeout(saved, 900); }) }, 'Make admin'), h('button', { class: 'btn small bad', onclick: () => act(null, async () => { await call('command', id, `kick ${quote(p.name)}`); toast(`Kicked ${p.name}`); }) }, 'Kick'))) : [h('div', { class: 'none' }, s.status === 'running' ? 'Nobody is playing right now.' : 'Start the server to see who is playing.')])); };
  const add = h('button', { class: 'btn small', onclick: () => act(add, async () => { const n = name.value.trim(); if (!n) throw new Error('Type a gamertag first.'); await call('invite', id, n, true); name.value = ''; await saved(); toast(`Invited ${n}`); }) }, 'Invite');
  body.append(h('div', { class: 'stack' }, h('section', { class: 'section' }, h('h2', null, 'Playing now'), online), h('section', { class: 'section' }, h('h2', null, 'Invite a player'), h('div', { class: 'row' }, name, add), h('p', { class: 'faint' }, 'Invites only matter while "Only invited players can join" is on in Settings. Bedrock has no ban button: to keep someone out, turn that on and remove them here. Commands like time and give also need "Allow commands" in Settings.')), lists));
  draw(); act(null, saved); const head = app.hooks.head; app.hooks.server = () => { head?.(); draw(); };
}

function addons(body) {
  const id = app.id, word = cur().addons, one = word.slice(0, -1), mine = h('div', { class: 'items' }), found = h('div', { class: 'items' }), more = h('button', { class: 'btn', hidden: true, onclick: () => search(true) }, 'Show more');
  let offset = 0, have = new Set(), seq = 0;
  const pic = (u) => (u && u.startsWith('https://cdn.modrinth.com/') ? h('img', { src: u, alt: '', loading: 'lazy' }) : h('span', { class: 'ph' }));
  const restart = () => cur().startedAt && toast('Restart the server to use the change.');
  const list = async () => {
    const l = await call('mods', id); have = new Set(l.map((m) => m.projectId).filter(Boolean));
    mine.replaceChildren(...(l.length ? l.map((m) => h('div', { class: `item${m.enabled ? '' : ' off'}` }, pic(m.icon), h('div', { class: 'grow' }, h('b', null, m.name), h('div', { class: 'faint' }, [m.version, size(m.size)].filter(Boolean).join(', '), m.clientToo && h('span', { class: 'tag' }, '  Players need it too'))),
      h('button', { class: 'btn small', onclick: (e) => act(e.target, async () => { await call('modToggle', id, m.file, !m.enabled); await list(); restart(); }) }, m.enabled ? 'Turn off' : 'Turn on'), h('button', { class: 'btn small bad', onclick: (e) => act(e.target, async () => { await call('modRemove', id, m.file); await list(); restart(); }) }, 'Remove'))) : [h('div', { class: 'none' }, `No ${word} yet. Search below, or drop .jar files here.`)]));
  };
  const search = async (next) => {
    const my = ++seq; offset = next ? offset + 20 : 0; if (!next) found.style.opacity = '.5';
    try {
      const r = await call('modSearch', id, q.value.trim(), offset); if (my !== seq) return;
      const rows = r.hits.map((x) => { const b = h('button', { class: 'btn small', disabled: have.has(x.id), onclick: () => act(b, async () => { b.textContent = 'Adding'; try { const y = await call('modInstall', id, x.id); toast(`Added ${y.added.join(', ')}`); if (y.missing.length) toast(`Could not find a matching version of: ${y.missing.join(', ')}`, true); have.add(x.id); await list(); restart(); } finally { b.textContent = have.has(x.id) ? 'Added' : 'Add'; setTimeout(() => (b.disabled = have.has(x.id))); } }) }, have.has(x.id) ? 'Added' : 'Add'); return h('div', { class: 'item' }, pic(x.icon), h('div', { class: 'grow' }, link(`https://modrinth.com/${one}/${x.slug}`, x.title), h('span', { class: 'faint' }, `  by ${x.author}, ${count(x.downloads)} downloads`), h('p', { class: 'soft' }, x.description), x.clientToo && h('span', { class: 'tag' }, 'Players need it too')), b); });
      if (next) found.append(...rows); else found.replaceChildren(...(rows.length ? rows : [h('div', { class: 'none' }, `No ${word} match that for ${cur().version}.`)]));
      more.hidden = offset + 20 >= r.total;
    } catch (e) { if (my === seq) found.replaceChildren(h('div', { class: 'none' }, e.message)); } finally { found.style.opacity = ''; }
  };
  let wait; const q = h('input', { type: 'search', placeholder: `Search ${word} for ${cur().typeName} ${cur().version}`, oninput: () => { clearTimeout(wait); wait = setTimeout(search, 350); } });
  const upd = h('button', { class: 'btn small', onclick: () => act(upd, async () => { const u = await call('modUpdates', id); if (!u.length) return toast('Everything is up to date.'); ask(`Update ${u.length} ${u.length > 1 ? word : one}?`, u.map((x) => `${x.name} to ${x.version}`).join(', '), 'Update', async () => { for (const x of u) await call('modInstall', id, x.projectId); await list(); toast('Updated.'); restart(); }); }) }, 'Check for updates');
  body.append(h('div', { class: 'stack' }, h('section', { class: 'section' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, `Your ${word}`), upd, h('button', { class: 'btn small', onclick: (e) => act(e.target, async () => { if ((await call('modPick', id)).length) { await list(); restart(); } }) }, 'Add .jar file')), mine), h('section', { class: 'section' }, h('h2', null, `Find ${word}`), q, found, h('div', null, more), h('p', { class: 'faint' }, 'From modrinth.com. Only versions that match your server are shown, and anything a mod depends on is added with it.'))));
  body.ondragover = (e) => { e.preventDefault(); body.classList.add('drop'); }; body.ondragleave = () => body.classList.remove('drop');
  body.ondrop = (e) => { e.preventDefault(); body.classList.remove('drop'); if (app.tab !== 'addons') return; const f = [...e.dataTransfer.files].map((x) => window.deck.pathOf(x)); act(null, async () => { await call('modAdd', id, f); await list(); restart(); }); };
  list().then(() => search()).catch((e) => toast(e.message, true));
}

function world(body) {
  const id = app.id, el = h('div', { class: 'stack' }); body.append(el); let result = null, busy = false;
  const B = (text, cls, fn) => { const b = h('button', { class: `btn ${cls}`, onclick: () => act(b, async () => { try { await fn(); } finally { await refresh(); } }) }, text); return b; };
  const refresh = async () => { if (app.id !== id || app.tab !== 'world' || busy) return; busy = true; try { const n = await network(id); if (!cur().bedrock) cross = await call('crossplay', id); if (app.id !== id || app.tab !== 'world') return; draw(n); app.hooks.head?.(); } finally { busy = false; } };
  let cross = null, crossTest = null;
  const crossBox = (n, s, t) => {
    if (s.bedrock) return null;
    const c = cross, addr = n.crossAddress, two = (k, v, i) => h('div', { class: 'addr' }, h('span', { style: 'width:70px' }, k), h('span', { class: 'mono grow' }, v), h('button', { class: `btn${i ? '' : ' go'}`, onclick: () => copy(v) }, 'Copy'));
    const test = h('button', { class: 'btn', disabled: s.status !== 'running', onclick: () => act(test, async () => { crossTest = 'Checking'; draw(n); const r = await call('checkOnline', addr, true); crossTest = r.online ? `It works. Phones can see your server (${r.version}).` : 'Not visible yet. Give it a minute after starting, then try again.'; draw(n); }) }, 'Test from the internet');
    return h('section', { class: 'box section' }, h('h2', null, 'Bedrock friends on this server (crossplay)'),
      !c ? h('p', { class: 'soft' }, 'Checking what this server supports.')
      : !c.on ? [h('p', { class: 'soft' }, 'Friends on phones, tablets and Minecraft for Windows play together with your Java friends. They do not need to own Java.'), c.ok ? h('div', null, B('Turn on crossplay', 'go', async () => { const r = await call('crossplayOn', id); toast(`Added ${r.added.join(', ')}.${r.needsRestart ? ' Restart the server to use it.' : ''}`); })) : h('p', { class: 'tag', style: 'white-space:normal' }, c.why)]
      : [addr ? [two('Address', addr, 0), two('Port', '19132', 1), h('p', { class: 'soft' }, 'In Minecraft on the phone: Play, Servers, Add Server, then fill in both.'), h('div', { class: 'row' }, test, h('span', { class: 'soft' }, crossTest || (s.status !== 'running' ? 'Start the server to test it.' : '')))]
        : t.phase === 'none' ? h('p', { class: 'soft' }, 'Connect playit.gg above to let Bedrock friends join from anywhere.')
        : h('div', null, B('Get a Bedrock address', 'go', () => call('crossplayOpen', id))),
        c.needsRestart && h('div', { class: 'row' }, h('span', { class: 'tag' }, 'Restart the server to finish.'), h('button', { class: 'btn small', onclick: (e) => act(e.target, () => call('restart', id)) }, 'Restart now')),
        c.clientMods.length > 0 && h('p', { class: 'tag', style: 'white-space:normal' }, `Bedrock friends cannot see things added by: ${c.clientMods.join(', ')}. They may not be able to join.`),
        h('p', { class: 'faint' }, `At home: ${n.lan}, port ${c.port}. Their names start with a dot, like .Steve. Whitelist on? Invite them on the Players tab with Invite Bedrock.`),
        h('div', null, h('button', { class: 'btn small', disabled: s.status !== 'offline' && s.status !== 'crashed', onclick: () => ask('Turn off crossplay?', 'Geyser and Floodgate go to the Recycle Bin. Bedrock friends can no longer join.', 'Turn off', async () => { await call('crossplayOff', id); refresh(); }, true) }, 'Turn off crossplay'))]);
  };
  const draw = (n) => {
    const s = cur(), a = bestAddress(n), t = n.tunnel, claiming = ['downloading', 'claiming'].includes(t.phase);
    const check = h('button', { class: 'btn', disabled: s.status !== 'running', onclick: () => act(check, async () => { result = 'Asking a server on the internet to look for yours'; draw(n); const r = await call('checkOnline', a.text, s.bedrock); result = r.online ? `It works. The internet can see your server${r.version ? ` (${r.version})` : ''}.` : 'Not visible yet. A new address can take a few minutes, so try again shortly.'; draw(n); }) }, 'Test from the internet');
    el.replaceChildren(
      h('section', { class: 'box section' }, h('h2', null, a.far ? 'Friends anywhere can join with' : 'Not worldwide yet'), a.far ? (s.bedrock ? h('div', { class: 'section' }, ...[['Address', split(a.text)[0]], ['Port', split(a.text)[1]]].map(([k, v], i) => h('div', { class: 'addr' }, h('span', { style: 'width:70px' }, k), h('span', { class: 'mono grow' }, v), h('button', { class: `btn${i ? '' : ' go'}`, onclick: () => copy(v) }, 'Copy')))) : h('div', { class: 'addr' }, h('span', { class: 'mono grow' }, a.text), h('button', { class: 'btn go', onclick: () => copy(a.text) }, 'Copy'))) : h('p', { class: 'soft' }, 'Only people on your Wi-Fi can join right now. Pick one of the two ways below.'),
        a.far && h('p', { class: 'soft' }, s.bedrock ? 'In Minecraft: Play, Servers, Add Server, then fill in both. The first time, the game asks if they trust this server.' : 'In Minecraft: Multiplayer, Add Server, paste the address.'), s.bedrock && h('p', { class: 'faint' }, 'Works on phones, tablets and Minecraft for Windows. Xbox, PlayStation and Switch cannot type in an address; at your home they may see the server by themselves in the list of nearby worlds.'), a.far && h('div', { class: 'row' }, check, h('span', { class: 'soft' }, result || (s.status !== 'running' ? 'Start the server to test it.' : '')))),
      h('section', { class: 'box section' }, h('h2', null, 'playit.gg tunnel (recommended)'), h('p', { class: 'soft' }, 'Free, needs no router changes, and keeps your home address private. Works with every internet provider.'),
        t.error && h('p', { class: 'tag', style: 'white-space:normal' }, t.error),
        claiming ? [h('p', null, t.phase === 'downloading' ? 'Getting the playit.gg helper' : 'Your browser opened playit.gg. Sign in or continue as a guest there, and approve BlockDeck. This page updates by itself.'), h('div', { class: 'row' }, t.claimUrl && h('button', { class: 'btn', onclick: () => call('link', t.claimUrl) }, 'Open the page again'), B('Cancel', '', () => call('tunnelCancel')))]
          : n.tunnelAddress ? [h('p', null, h('span', { class: `state ${t.phase === 'online' ? 'running' : 'starting'}` }, t.phase === 'online' ? 'Connected' : s.startedAt ? 'Connecting' : 'Connects when the server starts')), t.guest && h('p', { class: 'faint' }, 'You are using a guest account. Add an email on playit.gg so you do not lose this address.')]
          : t.phase === 'none' ? h('div', { class: 'row' }, B('Connect playit.gg', 'go', async () => { await call('tunnelConnect'); await call('tunnelOpen', id); }))
          : [h('div', { class: 'row' }, B('Get a public address', 'go', () => call('tunnelOpen', id)), h('button', { class: 'btn', onclick: () => call('link', 'https://playit.gg/account/tunnels') }, 'Open playit.gg')), t.approve ? h('p', { class: 'tag', style: 'white-space:normal' }, 'playit.gg wants you to approve this address. Press Open playit.gg, approve the new tunnel, then come back.') : t.pending ? h('p', { class: 'soft' }, 'playit.gg is preparing your address.') : null],
        t.phase !== 'none' && !claiming && h('div', null, h('button', { class: 'btn small', onclick: () => ask('Unlink playit.gg from this PC?', 'Your servers lose their public address here. You can link it again later.', 'Unlink', async () => { await call('tunnelUnlink'); refresh(); }, true) }, 'Unlink playit.gg'))),
      crossBox(n, s, t),
      h('section', { class: 'box section' }, h('h2', null, 'Open a port on your router'), h('p', { class: 'soft' }, `Slightly faster, but shows your home IP address to players. BlockDeck opens port ${n.port} while the server is on and closes it after. If Windows asks to let the server through the firewall, choose Allow.`),
        h('div', { class: 'row' }, n.upnpWanted ? B('Turn off', '', () => call('upnpOff', id)) : B('Open the port for me', '', async () => { const r = await call('upnpOn', id); toast(`${r.router} is ready.`); }), n.upnpWanted && h('span', { class: `state ${n.upnpOpen ? 'running' : ''}` }, n.upnpOpen ? 'Port open' : 'Opens when the server starts'))),
      h('section', { class: 'box section' }, h('h2', null, 'At home'), ...[['Same Wi-Fi', withPort(n.lan, n.port)], ['This PC', withPort(s.bedrock ? '127.0.0.1' : 'localhost', n.port)]].map(([k, v]) => h('div', { class: 'row' }, h('span', { style: 'width:110px' }, k), h('span', { class: 'mono grow' }, v), h('button', { class: 'btn small', onclick: () => copy(v) }, 'Copy')))),
      h('p', { class: 'faint' }, 'Once your server is public, strangers can find it. Turn on the whitelist in Settings so only invited friends get in.'));
  };
  const head = app.hooks.head; app.hooks.tunnel = refresh; app.hooks.server = () => { head?.(); refresh(); }; refresh();
}

function files(body) {
  const id = app.id, el = h('div', { class: 'stack' }); body.append(el);
  const show = async (rel) => {
    const list = await call('files', id, rel), parts = rel ? rel.split('/') : [];
    el.replaceChildren(h('div', { class: 'row' }, h('div', { class: 'grow row mono' }, h('button', { class: 'btn small', onclick: () => show('') }, 'server'), parts.map((p, i) => [' / ', h('button', { class: 'btn small', onclick: () => show(parts.slice(0, i + 1).join('/')) }, p)])), h('button', { class: 'btn small', onclick: () => call('openFolder', id, rel) }, 'Open in Windows')),
      h('div', { class: 'items' }, list.length ? list.map((f) => { const p = rel ? `${rel}/${f.name}` : f.name; return h('div', { class: 'item' }, h('span', { class: 'mono grow' }, f.dir ? `${f.name}/` : f.name), h('span', { class: 'faint' }, f.dir ? '' : size(f.size)), (f.dir || f.text) && h('button', { class: 'btn small', onclick: () => act(null, () => (f.dir ? show(p) : edit(p, rel))) }, f.dir ? 'Open' : 'Edit')); }) : h('div', { class: 'none' }, 'This folder is empty.')));
  };
  const edit = async (p, back) => {
    const start = await call('fileRead', id, p), ta = h('textarea', { class: 'editor', spellcheck: false, 'aria-label': p }); ta.value = start;
    const save = h('button', { class: 'btn go', onclick: () => act(save, async () => { await call('fileWrite', id, p, ta.value); toast(`Saved ${p}`); show(back); }) }, 'Save');
    el.replaceChildren(h('h2', { class: 'mono' }, p), ta, h('div', { class: 'row' }, save, h('button', { class: 'btn', onclick: () => (ta.value !== start ? ask('Throw away your changes?', p, 'Throw away', () => show(back), true) : show(back)) }, 'Back')), h('p', { class: 'faint' }, 'Stop the server before editing its settings files, or it may write over your changes.'));
  };
  act(null, () => show(''));
}

function backups(body) {
  const id = app.id, el = h('div', { class: 'items' });
  const list = async () => { const l = await call('backups', id); el.replaceChildren(...(l.length ? l.map((b) => h('div', { class: 'item' }, h('div', { class: 'grow' }, h('b', null, when(b.at)), h('div', { class: 'faint' }, [size(b.size), b.auto && 'automatic', b.safety && 'made before a big change'].filter(Boolean).join(', '))), h('button', { class: 'btn small', onclick: () => ask('Go back to this backup?', `The world returns to ${when(b.at)}. What you have now is backed up first.`, 'Restore', async () => { await call('backupRestore', id, b.file); await list(); toast('Backup restored.'); }) }, 'Restore'), h('button', { class: 'btn small bad', onclick: () => ask('Delete this backup?', 'It goes to the Recycle Bin.', 'Delete', async () => { await call('backupRemove', id, b.file); await list(); }, true) }, 'Delete'))) : [h('div', { class: 'none' }, 'No backups yet. Make one before adding mods or changing version.')])); };
  const now = h('button', { class: 'btn go', onclick: () => act(now, async () => { now.textContent = 'Backing up'; try { await call('backupNow', id); await list(); toast('Backup saved.'); } finally { now.textContent = 'Back up now'; } }) }, 'Back up now');
  body.append(h('div', { class: 'stack' }, h('div', { class: 'row' }, now, h('button', { class: 'btn', onclick: () => call('backupFolder', id) }, 'Open folder')), h('div', { style: 'max-width:300px' }, field('Automatic backups while the server is on', select([['0', 'Off'], ['1', 'Every hour'], ['6', 'Every 6 hours'], ['12', 'Every 12 hours'], ['24', 'Every day']], String(cur().backupHours), (v) => act(null, () => call('update', id, { config: { backupHours: +v } }))), 'Keeps the newest 10.')), el));
  act(null, list);
}

const PROPS = [['motd', 'Message in the server list', 'text'], ['max-players', 'Most players at once', 'number', 1, 500], ['gamemode', 'Game mode', ['survival', 'creative', 'adventure', 'spectator']], ['difficulty', 'Difficulty', ['peaceful', 'easy', 'normal', 'hard']], ['view-distance', 'View distance (chunks)', 'number', 3, 32], ['simulation-distance', 'Simulation distance (chunks)', 'number', 3, 32], ['server-port', 'Port', 'number', 1024, 65535], ['spawn-protection', 'Protected blocks around spawn', 'number', 0, 1000],
  ['white-list', 'Only invited players can join', 'bool'], ['hardcore', 'Hardcore', 'bool'], ['pvp', 'Players can hurt each other', 'bool'], ['allow-flight', 'Allow flying (some mods need this)', 'bool'], ['enable-command-block', 'Command blocks', 'bool'], ['online-mode', 'Check that players own Minecraft', 'bool']];
const B_PROPS = [['server-name', 'Name players see', 'text'], ['max-players', 'Most players at once', 'number', 1, 200], ['gamemode', 'Game mode', ['survival', 'creative', 'adventure']], ['difficulty', 'Difficulty', ['peaceful', 'easy', 'normal', 'hard']], ['default-player-permission-level', 'New players are', ['visitor', 'member', 'operator']], ['view-distance', 'View distance (chunks)', 'number', 5, 96], ['tick-distance', 'Simulation distance (chunks)', 'number', 4, 12], ['player-idle-timeout', 'Kick after idle minutes (0 is never)', 'number', 0, 1440], ['server-port', 'Port', 'number', 1024, 65535],
  ['allow-list', 'Only invited players can join', 'bool'], ['allow-cheats', 'Allow commands (turns off achievements)', 'bool'], ['online-mode', 'Check Xbox accounts', 'bool']];
const ALWAYS = new Set(['motd', 'max-players', 'gamemode', 'difficulty', 'server-port', 'white-list', 'online-mode']);
async function settings(body) {
  const s = cur(), id = s.id, m = app.machine, p = await call('props', id).catch(() => ({})); if (app.id !== id || app.tab !== 'settings') return;
  const cfg = {}, ch = {}, name = h('input', { type: 'text', maxLength: 40, value: s.name, oninput: () => (cfg.name = name.value) }), auto = h('input', { type: 'checkbox', checked: s.autoRestart, onchange: () => (cfg.autoRestart = auto.checked) });
  const text = [], checks = [];
  for (const [k, label, kind, lo, hi] of s.bedrock ? B_PROPS : PROPS) {
    if (!(k in p) && !ALWAYS.has(k)) continue;
    if (kind === 'bool') {
      const c = h('input', { type: 'checkbox', checked: p[k] === 'true', onchange: () => { ch[k] = c.checked; if (k === 'white-list') ch['enforce-whitelist'] = c.checked; if (k === 'online-mode' && !c.checked && !s.bedrock) toast('With this off, anyone can join using any name, including an admin\'s. Use the whitelist only with this on.', true); } });
      checks.push(h('label', { class: 'check' }, c, h('span', null, label)));
    } else if (Array.isArray(kind)) text.push(field(label, select(kind.map((v) => [v, v[0].toUpperCase() + v.slice(1)]), p[k] || kind[0], (v) => (ch[k] = v))));
    else { const i = h('input', { type: kind, min: lo, max: hi, value: p[k] ?? '', oninput: () => { if (kind === 'text') ch[k] = i.value; else if (i.value !== '') ch[k] = String(Math.min(hi, Math.max(k === 'server-port' ? 0 : lo, Math.round(+i.value)))); } }); text.push(field(label, i)); }
  }
  const save = h('button', { class: 'btn go', onclick: () => act(save, async () => { const r = await call('update', id, { config: cfg, properties: ch }); toast(r.needsRestart ? 'Saved. Restart the server to use the new settings.' : 'Saved.'); network(id); }) }, 'Save settings');
  let type = s.type, version = s.version; const ver = h('select', { onchange: () => (version = ver.value) }); const types = select(Object.entries(app.types).filter(([, t]) => !!t.bedrock === s.bedrock).map(([k, t]) => [k, t.name]), type, async (v) => { type = v; await fillVersions(ver, v, version); version = ver.value; });
  const swap = h('button', { class: 'btn', onclick: () => { if (type === s.type && version === s.version) return act(swap, () => call('install', id)); if (version) act(swap, () => versionDialog(cur(), type, version)); } }, 'Change or reinstall');
  fillVersions(ver, type, version);
  body.append(h('div', { class: 'stack' },
    h('section', { class: 'section' }, h('h2', null, 'Specs'), field('Server name', name), h('div', { class: 'two' }, !s.bedrock && slider('RAM', 1024, m.maxServerMb, 512, s.memoryMb, gb, (v) => (cfg.memoryMb = v)), slider('CPU threads', 1, m.cores, 1, s.cores, String, (v) => (cfg.cores = v))), h('label', { class: 'check' }, auto, h('span', null, 'Start again by itself after a crash'))),
    h('section', { class: 'section' }, h('h2', null, 'Game'), h('div', { class: 'two' }, text), h('div', { class: 'two' }, checks), !('view-distance' in p) && !s.bedrock && h('p', { class: 'faint' }, 'More settings appear after the server has started once.')), h('div', null, save),
    h('section', { class: 'box section' }, h('h2', null, 'Version'), h('div', { class: 'two' }, field('Type', types), field('Minecraft version', ver)), h('p', { class: 'faint' }, s.bedrock ? `Now: Bedrock ${s.version}. Friends need the same version, so keep this on the newest.` : `Now: ${s.typeName} ${s.version}, build ${s.build || 'unknown'}, Java ${s.javaMajor || '?'}. Reinstalling the same version gets the newest build.`), h('div', null, swap)),
    h('section', { class: 'section' }, h('h2', null, 'Delete server'), h('p', { class: 'soft' }, 'The world and settings go to the Recycle Bin. Backups stay.'), h('div', null, h('button', { class: 'btn bad', onclick: () => ask(`Delete ${s.name}?`, 'The server folder goes to the Recycle Bin.', 'Delete server', () => call('remove', id), true) }, 'Delete server')))));
}

// ---------- events ----------
window.deck.on((name, a, b) => {
  if (name === 'server') { app.servers.set(a.id, a); side(); if (app.id === a.id && app.page === 'server') (app.hooks.server || app.hooks.head)?.(); }
  else if (name === 'removed') { app.servers.delete(a); app.net.delete(a); if (app.id === a) { app.id = null; go('home'); } else side(); }
  else if (name === 'log') app.hooks.log?.(a, b); else if (name === 'stats') app.hooks.stats?.(a, b);
  else if (name === 'tunnel' || name === 'network') { if (a) app.tunnel = a; if (app.page === 'server') (app.hooks.tunnel || (() => network(app.id).then(() => app.hooks.head?.()).catch(() => {})))(); }
  else if (name === 'quitting') dialog(h('h2', null, 'Saving and stopping your servers'), h('div', { class: 'bar wait' }, h('i')));
});
window.addEventListener('dragover', (e) => e.preventDefault()); window.addEventListener('drop', (e) => e.preventDefault());
call('boot').then((b) => { Object.assign(app, { machine: b.machine, types: b.types, tunnel: b.tunnel }); for (const s of b.servers) app.servers.set(s.id, s); render(); }).catch((e) => toast(e.message, true));
