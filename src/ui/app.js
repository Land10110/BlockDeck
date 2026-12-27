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
const icon = (name, filled) => { const s = svg('svg', { viewBox: '0 0 256 256', class: 'i', 'aria-hidden': 'true' }); s.append(svg('path', { d: ICONS[name][filled ? 1 : 0] })); return s; };
const gb = (mb) => `${(mb / 1024).toFixed(mb % 1024 ? 1 : 0)} GB`;
const size = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
const when = (t) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const count = (n) => Intl.NumberFormat('en', { notation: 'compact' }).format(n);
const since = (t) => { const m = Math.floor((Date.now() - t) / 60000); return m < 1 ? 'under a minute' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const link = (url, text) => h('a', { href: url, onclick: (e) => { e.preventDefault(); call('link', url); } }, text);
const STATE = { offline: 'Off', starting: 'Starting', running: 'On', stopping: 'Stopping', crashed: 'Crashed', installing: 'Setting up', broken: 'Setup failed' };

const app = { servers: new Map(), machine: null, types: null, tunnel: null, page: 'home', id: null, tab: 'console', hooks: {}, net: new Map() };
const cur = () => app.servers.get(app.id);

function toast(text, bad) {
  const box = $('toasts'); for (const x of [...box.children]) if (x.textContent === text) x.remove(); while (box.childElementCount > 1) box.firstChild.remove();
  const t = h('div', { class: `toast glass${bad ? ' bad' : ''}` }, icon(bad ? 'warning' : 'check', bad), h('span', null, text)); box.append(t); Motion.rise([t]);
  setTimeout(() => { const a = Motion.run(t, [{ transform: 'none' }, { transform: 'translateY(90px) scale(.9)' }], 260, 'ease-in'); a ? (a.onfinish = () => t.remove()) : t.remove(); }, bad ? 9000 : 4200);
}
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

// Every server is a block cut out of its own world: same grass, same earth.
const skins = new Map();
function skin(seed) {
  if (skins.has(seed)) return skins.get(seed);
  let x = World.seedOf(seed) || 1; const rnd = () => ((x = Math.imul(x ^ (x >>> 15), 2246822519) + 0x6d2b79f5 >>> 0) >>> 8) / 16777216;
  const [grass, dirt] = World.biome(seed), edge = Array.from({ length: 8 }, () => 1 + Math.floor(rnd() * 3));
  const face = (side) => { const c = document.createElement('canvas'); c.width = c.height = 8; const g = c.getContext('2d'); for (let py = 0; py < 8; py++) for (let px = 0; px < 8; px++) { const p = !side || py < edge[px] ? grass : dirt, k = (.84 + rnd() * .34) * 285; g.fillStyle = `rgb(${p.map((v) => Math.min(255, Math.round(v * k))).join(',')})`; g.fillRect(px, py, 1, 1); } return c; };
  const top = face(false), side = face(true), c = document.createElement('canvas'); c.width = 168; c.height = 176; const g = c.getContext('2d'); g.imageSmoothingEnabled = false;
  const W = 78, H = 39, T = 88, cx = 84, y = 5; // three faces of a cube seen from its corner
  const put = (tex, a, b, cc, d, e, f, shade) => { g.setTransform(a / 8, b / 8, cc / 8, d / 8, e, f); g.drawImage(tex, 0, 0); if (shade) { g.fillStyle = `rgba(6,8,18,${shade})`; g.fillRect(0, 0, 8, 8); } };
  put(top, W, H, -W, H, cx, y, 0); put(side, W, H, 0, T, cx - W, y + H, .16); put(side, W, -H, 0, T, cx, y + 2 * H, .42);
  g.setTransform(1, 0, 0, 1, 0, 0); const r = { iso: c.toDataURL(), top: top.toDataURL(), side: side.toDataURL() }; skins.set(seed, r); return r;
}
const tile = (seed) => h('img', { class: 'block', src: skin(seed).iso, alt: '' });
/** The same block, turning. */
function cube(seed, big) {
  const box = h('div'), half = big ? 61 : 31, faces = [['rotateY(0)', 0], ['rotateY(90deg)', .22], ['rotateY(180deg)', 0], ['rotateY(-90deg)', .22], ['rotateX(90deg)', 0, 1], ['rotateX(-90deg)', .5]].map(([t, dark, isTop]) => { const f = h('i', { style: `transform:${t} translateZ(${half}px)` }); f.paint = (k) => { f.style.backgroundImage = `linear-gradient(rgba(6,8,18,${dark}),rgba(6,8,18,${dark})),url(${isTop ? k.top : k.side})`; }; return f; });
  box.append(...faces); const el = h('div', { class: `cube${big ? ' lg' : ''}`, 'aria-hidden': 'true' }, box); el.set = (t) => { if (el.seed === t) return; el.seed = t; const k = skin(t); faces.forEach((f) => f.paint(k)); }; el.set(seed); return el;
}
const slug = (n) => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'server';
/** Point the world behind the glass at whatever is on screen. */
function scene() { const s = app.page === 'server' && cur(); if (s) { World.use(s.id); World.set(s.status, s.players.length); } else if (app.page === 'home') { World.use('blockdeck'); World.set('home'); } }

// ---------- navigation ----------
function go(page, id, tab) { app.page = page; if (id !== undefined) app.id = id; if (tab) app.tab = tab; render(); }
const rail = { rows: new Map() };
function side() {
  if (!rail.list) { rail.mark = h('i', { class: 'mark', hidden: true }); rail.list = h('div', { class: 'rail' }, rail.mark); rail.news = h('button', { class: 'btn small wide news', hidden: true, onclick: updateDialog }, icon('sparkle', true), h('span')); rail.add = h('button', { class: 'btn wide', onclick: () => go('new') }, icon('plus'), 'New server'); $('side').append(rail.list, rail.news, rail.add, h('label', { class: 'check faint', style: 'padding:2px 6px' }, h('span', { class: 'grow' }, 'Glass and motion'), rail.fx = h('input', { type: 'checkbox', checked: !Glass.lite, onchange: () => effects(rail.fx.checked, true) }))); }
  rail.news.hidden = !app.newer; if (app.newer) rail.news.lastChild.textContent = `BlockDeck ${app.newer.version} is out`;
  const list = [...app.servers.values()].sort((a, b) => a.createdAt - b.createdAt);
  for (const [id, r] of rail.rows) if (!app.servers.has(id)) { r.el.remove(); rail.rows.delete(id); }
  for (const s of list) {
    let r = rail.rows.get(s.id);
    if (!r) { r = { name: h('b'), state: h('span') }; r.el = h('button', { class: 'srv', onclick: () => go('server', s.id, app.page === 'server' ? app.tab : 'console') }, tile(s.id), h('span', null, r.name, r.state)); rail.rows.set(s.id, r); rail.list.append(r.el); Motion.rise([r.el]); }
    r.name.textContent = s.name; r.state.className = `state ${s.status}`; r.state.textContent = s.status === 'running' && s.players.length ? `On, ${s.players.length} playing` : STATE[s.status]; r.el.setAttribute('aria-current', String(app.page === 'server' && app.id === s.id));
  }
  const on = app.page === 'server' && rail.rows.get(app.id)?.el, m = rail.mark, was = m.hidden ? null : m.getBoundingClientRect(); m.hidden = !on; 
  if (on && (m.for !== app.id || !was)) { m.for = app.id; m.style.top = `${on.offsetTop}px`; m.style.height = `${on.offsetHeight}px`; Motion.glide(m, was); } else if (on) { m.style.top = `${on.offsetTop}px`; }
}
/** Full glass, or plain panels for PCs without a graphics chip. The choice is remembered. */
function effects(on, save) { Glass.setLite(!on); World.lite(!on); if (rail.fx) rail.fx.checked = on; if (save) localStorage.setItem('glass', on ? '1' : '0'); }
function render() {
  app.hooks = {}; if (app.page === 'server' && !cur()) app.page = 'home';
  side(); scene(); $('main').scrollTop = 0;
  ({ home, new: orderPage, server: serverPage })[app.page]();
}
function home() {
  const first = [...app.servers.keys()][0];
  if (first) return go('server', first, 'console');
  $('main').replaceChildren(h('div', { class: 'hero glass' }, cube('blockdeck', true), h('h1', null, 'Your PC is the host'), h('p', { class: 'soft' }, `Pick a version, add mods, and give friends anywhere an address to join. This PC has ${gb(app.machine.totalMb)} of RAM and ${app.machine.cores} CPU threads to work with.`), h('button', { class: 'btn go big', onclick: () => go('new') }, icon('plus'), 'Create your first server')));
  Motion.rise($('main').children);
}

// ---------- order page ----------
const ABOUT = {
  paper: 'Fast and smooth. Add plugins; friends join with normal Minecraft.', fabric: 'Light mods. Friends often need the same mods.', neoforge: 'Big modern mods. Friends need the same mods.',
  forge: 'Big mods, including older versions. Friends need the same mods.', purpur: 'Paper with many extra switches to play with.', vanilla: 'Exactly what Mojang ships. No mods or plugins.',
};
const EDITIONS = [{ key: 'java', icon: 'desktop-tower', title: 'Java', text: 'For friends on a computer: Windows, Mac or Linux. Has mods and plugins.' }, { key: 'bedrock', icon: 'device-mobile', title: 'Bedrock', text: 'For friends on phones, tablets and Minecraft for Windows. No Java mods.' }, { key: 'pack', icon: 'package', title: 'Modpack', text: 'A ready-made pack with its mods set up, like Cobblemon. Java only.' }];
const PLANS = [['Small', 2048, 2, '1 to 5 friends, no mods'], ['Medium', 4096, 4, 'Up to 15 friends, or a few mods'], ['Large', 8192, 6, 'Mod packs or a busy server']];
function radio(list, pick, get) {
  const g = h('div', { class: 'cards', role: 'radiogroup' }), mark = h('i', { class: 'mark', hidden: true }), kids = () => [...g.children].slice(0, -1);
  // The outline slides to the card you pick.
  const place = (glide) => { const c = kids().find((x) => x.getAttribute('aria-checked') === 'true'), was = mark.hidden ? null : mark.getBoundingClientRect(); mark.hidden = !c; if (!c) return; Object.assign(mark.style, { left: `${c.offsetLeft}px`, top: `${c.offsetTop}px`, width: `${c.offsetWidth}px`, height: `${c.offsetHeight}px` }); if (glide) Motion.glide(mark, was, 480); };
  const draw = () => { mark.k !== get() && requestAnimationFrame(() => place(mark.k !== undefined && (mark.k = get(), true) || (mark.k = get(), false))); kids().forEach((c, i) => { const on = get() === list[i].key; c.setAttribute('aria-checked', String(on)); c.tabIndex = on || (i === 0 && !list.some((l) => l.key === get())) ? 0 : -1; }); };
  new ResizeObserver(() => place(false)).observe(g);
  g.append(...list.map((l) => h('button', { class: 'card', role: 'radio', type: 'button', onclick: () => { pick(l.key); draw(); } }, h('b', null, l.icon && icon(l.icon, true), l.title), h('small', null, l.text))), mark);
  g.addEventListener('keydown', (e) => { const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!d) return; e.preventDefault(); const i = kids().indexOf(document.activeElement), n = kids()[(i + d + list.length) % list.length]; n.click(); n.focus(); });
  g.draw = draw; draw(); return g;
}
function slider(label, min, max, step, value, fmt, on) {
  const out = h('span', { class: 'soft' }, fmt(value)), r = h('input', { type: 'range', min, max, step, value, oninput: () => { show(); on(+r.value); } });
  const show = () => { out.textContent = fmt(+r.value); r.style.setProperty('--fill', `${(r.value - min) / (max - min) * 100}%`); };
  r.value = value; show();
  const f = h('label', { class: 'field' }, h('span', { class: 'row' }, h('span', { class: 'grow' }, label), out), r);
  f.set = (v) => { r.value = v; show(); }; return f;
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
  const sum = h('aside', { class: 'glass summary' }), turning = cube('server'), title = h('h2'), facts = h('div'), note = h('p', { class: 'faint' }), isB = () => o.type === 'bedrock', isP = () => !!o.packs; let javaType = 'paper';
  const plan = () => PLANS.find(([, mb, c]) => cap(mb) === o.memoryMb && Math.min(c, m.cores) === o.cores)?.[0] || null;
  const create = h('button', { class: 'btn go wide big', onclick: () => act(create, async () => { const v = await (isP() ? call('packCreate', { ...o, pack: o.release?.id }) : call('create', o)); app.servers.set(v.id, v); go('server', v.id, 'console'); }) }, 'Create server');
  const draw = () => {
    for (const e of javaOnly) e.hidden = isB(); for (const e of bedrockOnly) e.hidden = !isB(); typeBox.hidden = isB() || isP(); verBox.hidden = isP(); packBox.hidden = !isP();
    const picked = isP() ? o.release : o.version; create.disabled = !(o.name.trim() && picked && o.eula);
    title.textContent = o.name.trim() || 'Your server'; facts.replaceChildren(h('dl', null, ...[...(isP() ? [['Pack', o.pick?.title || 'Not picked'], ['Version', o.release ? `${o.release.name} (${o.release.game})` : '']] : [['Type', app.types[o.type].name], ['Version', o.version || 'Loading']]), ['RAM', isB() ? 'As needed' : gb(o.memoryMb)], ['CPU', `${o.cores} of ${m.cores} threads`], ['Players', o.maxPlayers]].flatMap(([a, b]) => [h('dt', null, a), h('dd', null, String(b))])),
      h('div', { class: 'total' }, h('span', null, 'Per month'), h('b', null, '$0')), h('p', { class: 'faint' }, 'Runs on this PC. Friends can play while it is on.'));
    why.hidden = !create.disabled; why.replaceChildren( !o.name.trim() ? 'Give it a name to continue.' : !picked ? (isP() ? 'Pick a modpack to continue.' : 'Pick a version to continue.') : 'Accept the EULA to continue.');
    // The world behind the page is the one this name will grow.
    clearTimeout(grow); grow = setTimeout(() => { if (app.page !== 'new') return; const k = slug(o.name); turning.set(k); World.use(k); World.set('new'); }, grow ? 260 : 0);
  };
  let grow, verBox; const why = h('p', { class: 'faint', style: 'margin-top:10px' }); 
  const ver = h('select', { onchange: () => { o.version = ver.value; draw(); about(); } });
  const about = async () => { note.textContent = ''; const at = o.version; const t = at && await call('versionNote', o.type, at).catch(() => null); if (o.version === at) note.textContent = t || ''; };
  const load = async () => { const type = o.type, keep = o.version; o.version = ''; draw(); await fillVersions(ver, type, keep); if (o.type === type) { o.version = ver.value; draw(); about(); } };
  const ram = slider('RAM', 1024, m.maxServerMb, 512, o.memoryMb, gb, (v) => { o.memoryMb = v; plans.draw(); draw(); }), cpu = slider('CPU threads', 1, m.cores, 1, o.cores, String, (v) => { o.cores = v; plans.draw(); draw(); });
  const plans = radio(PLANS.map(([t, mb, c, x]) => ({ key: t, title: t, text: `${gb(cap(mb))}, ${Math.min(c, m.cores)} threads. ${x}` })), (k) => { const p = PLANS.find((q) => q[0] === k); o.memoryMb = cap(p[1]); o.cores = Math.min(p[2], m.cores); ram.set(o.memoryMb); cpu.set(o.cores); draw(); }, plan);
  const typeBox = h('section', { class: 'glass box section' }, h('h2', null, 'Type'), radio(Object.keys(ABOUT).map((k) => ({ key: k, title: app.types[k].name, text: ABOUT[k] })), (k) => { o.type = javaType = k; load(); }, () => o.type));
  const sameVersion = h('p', { class: 'faint' }, 'Friends need this same version in their Minecraft launcher.'), newest = h('p', { class: 'faint' }, 'Phones update Minecraft by themselves, so the newest version is almost always right. BlockDeck tells you when a new one comes out.');
  const privacy = h('span', null, ' and the ', link('https://go.microsoft.com/fwlink/?LinkId=521839', 'Microsoft Privacy Statement')), noRam = h('p', { class: 'faint' }, 'Bedrock takes only the memory it needs, often well under 2 GB, so there is nothing to set.');
  // Modpacks: search, pick one, pick its version.
  const hits = h('div', { class: 'items' }), rel = h('select', { onchange: () => { o.release = o.rels.find((r) => r.id === rel.value); draw(); } }), relBox = h('div', { hidden: true, style: 'max-width:380px' }, field('Pack version', rel)); let seqP = 0, waitP;
  const choose = async (p, row) => { o.pick = p; o.release = null; for (const r of hits.children) r.setAttribute('aria-pressed', String(r === row)); draw(); relBox.hidden = false; rel.disabled = true; rel.replaceChildren(h('option', { value: '' }, 'Loading versions')); try { const l = await call('packReleases', p.id); if (o.pick !== p) return; o.rels = l; rel.replaceChildren(...l.map((r) => h('option', { value: r.id }, `${r.name}, Minecraft ${r.game}${r.kind === 'release' ? '' : ` (${r.kind})`}`))); rel.disabled = !l.length; o.release = l.find((r) => r.kind === 'release') || l[0] || null; if (o.release) rel.value = o.release.id; else toast(`${p.title} has no version for Fabric, Forge or NeoForge.`, true); if (!o.name.trim()) { o.name = name.value = p.title.slice(0, 40); } draw(); } catch (e) { toast(e.message, true); } };
  const find = async () => { const my = ++seqP; try { const r = await call('packSearch', pq.value.trim(), 0); if (my !== seqP) return; Motion.fill(hits, r.hits.length ? r.hits.map((p) => { const row = h('button', { class: 'item pick', type: 'button', 'data-k': p.id, 'aria-pressed': String(o.pick?.id === p.id), onclick: () => choose(p, row) }, p.icon?.startsWith('https://cdn.modrinth.com/') ? h('img', { src: p.icon, alt: '', loading: 'lazy' }) : h('span', { class: 'ph' }), h('span', { class: 'grow' }, h('b', null, p.title), h('span', { class: 'faint' }, `  ${count(p.downloads)} downloads`), h('p', { class: 'soft' }, p.description))); return row; }) : [h('div', { class: 'none' }, 'No modpack matches that.')]); } catch (e) { hits.replaceChildren(h('div', { class: 'none' }, e.message)); } };
  const pq = h('input', { type: 'search', placeholder: 'Search modpacks, for example Cobblemon', oninput: () => { clearTimeout(waitP); waitP = setTimeout(find, 350); } });
  const packBox = h('section', { class: 'glass box section' }, h('h2', null, 'Modpack'), pq, relBox, h('div', { class: 'picklist' }, hits), h('p', { class: 'faint' }, 'From modrinth.com. Packs need plenty of memory, 6 GB or more for big ones, and friends need the same pack.'));
  const javaOnly = [plans, ram, sameVersion], bedrockOnly = [newest, privacy, noRam];
  const name = h('input', { type: 'text', maxLength: 40, placeholder: 'Weekend survival', oninput: () => { o.name = name.value; draw(); } });
  const eula = h('input', { type: 'checkbox', onchange: () => { o.eula = eula.checked; draw(); } }), wl = h('input', { type: 'checkbox', onchange: () => (o.whitelist = wl.checked) });
  const max = h('input', { type: 'number', min: 1, max: 500, value: 10, oninput: () => { o.maxPlayers = +max.value || 10; draw(); } }), seed = h('input', { type: 'text', maxLength: 100, placeholder: 'Random', oninput: () => (o.seed = seed.value) });
  sum.append(turning, title, facts, create, why);
  const steps = h('div', { class: 'steps' },
    h('div', { class: 'row titlerow' }, h('h1', { class: 'grow' }, 'New server'), h('button', { class: 'btn', onclick: (e) => act(e.currentTarget, importDialog) }, icon('tray-arrow-down'), 'Bring in a server')),
    h('section', { class: 'glass box' }, field('Server name', name)),
    h('section', { class: 'glass box section' }, h('h2', null, 'Edition'), radio(EDITIONS, (k) => { o.packs = k === 'pack'; o.type = k === 'bedrock' ? k : javaType; if (isP()) { draw(); find(); if (o.memoryMb < cap(6144)) { o.memoryMb = cap(6144); ram.set(o.memoryMb); plans.draw(); draw(); } } else load(); }, () => (isP() ? 'pack' : isB() ? 'bedrock' : 'java')), h('p', { class: 'faint' }, 'Java and Bedrock players cannot join each other, so pick the one your friends have.')),
    typeBox,
    packBox,
    verBox = h('section', { class: 'glass box section' }, h('h2', null, 'Minecraft version'), h('div', { style: 'max-width:280px' }, ver), sameVersion, newest, note),
    h('section', { class: 'glass box section' }, h('h2', null, 'Specs'), plans, h('div', { class: 'two' }, ram, cpu), noRam, h('p', { class: 'faint' }, `${m.cpu}. BlockDeck keeps 3 GB back so Windows stays usable.`)),
    h('section', { class: 'glass box section' }, h('h2', null, 'World'), h('div', { class: 'two' }, field('Game mode', select([['survival', 'Survival'], ['creative', 'Creative'], ['adventure', 'Adventure']], 'survival', (v) => (o.gamemode = v))), field('Difficulty', select([['peaceful', 'Peaceful'], ['easy', 'Easy'], ['normal', 'Normal'], ['hard', 'Hard']], 'normal', (v) => (o.difficulty = v))), field('Most players at once', max), field('World seed', seed)),
      h('label', { class: 'check' }, wl, h('span', null, 'Only people I invite can join ', h('span', { class: 'faint' }, '(whitelist; you add names on the Players tab)')))),
    h('section', { class: 'glass box' }, h('label', { class: 'check' }, eula, h('span', null, 'I have read and accept the ', link('https://aka.ms/MinecraftEULA', 'Minecraft EULA'), privacy, '. Mojang requires this to run a server.'))));
  $('main').replaceChildren(h('div', { class: 'order' }, steps, sum));
  draw(); load(); name.focus({ preventScroll: true }); Motion.rise([...steps.children, sum]);
}

// ---------- server page ----------
const TABS = { console: ['Console', 'terminal-window'], players: ['Players', 'users-three'], land: ['World', 'sun-horizon'], addons: ['Mods', 'puzzle-piece'], world: ['Worldwide', 'globe-hemisphere-west'], automate: ['Automate', 'robot'], backups: ['Backups', 'clock-counter-clockwise'], files: ['Files', 'folder-open'], settings: ['Settings', 'sliders-horizontal'] };
function serverPage() {
  const id = app.id, first = cur(), name = h('h1'), state = h('span'), kind = h('span', { class: 'soft' }), addr = h('button', { class: 'btn small mono addrbtn', hidden: true }, icon('copy'), h('span')), power = h('div', { class: 'power' }), note = h('div', { class: 'note glass', hidden: true }), body = h('div', { class: 'body' });
  const drop = h('i', { class: 'drop1' }), dock = h('div', { class: 'dock', role: 'tablist' }, h('i', { class: 'under' }), drop), tabs = new Map();
  for (const [k, [label, ic]] of Object.entries(TABS)) if (k !== 'addons' || !first.bedrock) { const b = h('button', { role: 'tab', id: `tab-${k}`, title: label, onclick: () => pick(k) }, icon(ic), icon(ic, true), h('span', { class: 'txt' }, k === 'addons' && first.addons !== 'mods' ? (first.addons ? 'Plugins' : 'Textures') : label)); b.children[0].classList.add('out'); b.children[1].classList.add('fil'); tabs.set(k, b); dock.append(b); }
  if (!tabs.has(app.tab)) app.tab = 'console'; // Bedrock has no Mods tab
  dock.addEventListener('keydown', (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return; const all = [...tabs.keys()], k = all[(all.indexOf(app.tab) + d + all.length) % all.length]; pick(k); tabs.get(k).focus(); });
  $('main').replaceChildren(h('header', { class: 'head' }, tile(id), h('div', { class: 'grow' }, name, h('div', { class: 'meta' }, state, kind, addr)), power), note, dock, body);
  Glass.lens(drop, { rim: 15, depth: 40, split: .16, also: 'saturate(1.5) brightness(.94)' });
  const mark = (glide) => { const b = tabs.get(app.tab), was = drop.getBoundingClientRect(); for (const [k, t] of tabs) { t.setAttribute('aria-selected', String(k === app.tab)); t.tabIndex = k === app.tab ? 0 : -1; } drop.style.left = `${b.offsetLeft}px`; drop.style.width = `${b.offsetWidth}px`; if (glide) Motion.glide(drop, was, 620); };
  new ResizeObserver(() => dock.isConnected && mark(false)).observe(dock);
  const pick = (k) => { if (k === app.tab) return; const all = [...tabs.keys()], way = all.indexOf(k) > all.indexOf(app.tab) ? 1 : -1; app.tab = k; mark(true); open(way); };
  let powerIs = '', noteIs = '';
  const draw = () => {
    const s = cur(); if (!s) return go('home'); if (s.id !== id || !name.isConnected) return;
    const busy = ['starting', 'running', 'stopping'].includes(s.status), b = (ic, t, c, fn, dis) => { const x = h('button', { class: `btn big ${c}`, disabled: dis, 'aria-label': t, title: c.includes('round') ? t : null, onclick: () => act(x, fn) }, icon(ic, true), !c.includes('round') && t); return x; };
    name.textContent = s.name; state.className = `state ${s.status}`; state.textContent = s.status === 'running' && s.players.length ? `On, ${s.players.length} playing` : STATE[s.status]; kind.textContent = `${s.typeName} ${s.version}`;
    const net = app.net.get(id), a = net && bestAddress(net); addr.hidden = !a; if (a) { addr.lastChild.textContent = a.text; addr.title = `Copy address (${a.who})`; addr.onclick = () => copy(a.text); }
    if (powerIs !== s.status) {
      const was = powerIs; powerIs = s.status;
      power.replaceChildren(...(s.status === 'installing' ? [] : s.status === 'broken' ? [b('arrow-clockwise', 'Try setup again', 'go', () => call('install', id))] : busy ? [
        s.status === 'running' && b('arrow-clockwise', 'Restart', 'round', () => call('restart', id)),
        s.status === 'stopping' ? h('button', { class: 'btn big bad', onclick: () => ask('Force stop the server?', 'Use this only if it is stuck. The last few minutes of building may be lost.', 'Force stop', () => call('kill', id), true) }, icon('stop', true), 'Force stop') : h('button', { class: 'btn big', onclick: () => act(null, () => call('stop', id)) }, icon('stop', true), 'Stop')] : [b('play', 'Start', 'go', () => call('start', id))]).filter(Boolean));
      for (const x of power.children) { if (!x.classList.contains('go')) Glass.lens(x, { rim: 18, depth: 52, split: .14, also: 'blur(1.5px) saturate(1.4)' }); if (was) Motion.run(x, [{ transform: 'scale(.72)' }, { transform: 'none' }], 620, Motion.SPRING); }
    }
    const news = s.update && !s.progress && !s.hint, sig = JSON.stringify([s.progress?.text, s.progress?.pct == null, s.hint, news && s.update]);
    if (sig !== noteIs) {
      const was = note.hidden; noteIs = sig; note.hidden = !(s.progress || s.hint || news); note.classList.toggle('bad', !!s.hint && !s.progress);
      note.replaceChildren(...(s.progress ? [icon('download-simple'), h('p', null, s.progress.text), note.pct = h('span', { class: 'soft' }), h('div', { class: `bar${s.progress.pct == null ? ' wait' : ''}` }, note.bar = h('i'))] : s.hint ? [icon('warning', true), h('p', null, s.hint)] : news ? [icon('sparkle', true), ...(!s.bedrock ? [h('p', null, `Minecraft ${s.update} is ready for ${s.typeName}.`), h('button', { class: 'btn small', onclick: (e) => act(e.target, () => versionDialog(s, s.type, s.update)) }, 'See what changes'), h('button', { class: 'btn small', onclick: () => act(null, () => call('hideUpdate', id)) }, 'Hide')] : [h('p', null, `Bedrock ${s.update} is out. Friends whose game has updated cannot join until you update too.`), h('button', { class: 'btn small', onclick: () => ask(`Update to Bedrock ${s.update}?`, 'A backup is made first. If the server is on, it goes off for about a minute.', 'Update', () => call('updateBedrock', id)) }, 'Update')])] : []));
      if (was && !note.hidden) Motion.rise([note]);
    }
    if (s.progress?.pct != null) { note.pct.textContent = `${Math.round(s.progress.pct * 100)}%`; note.bar.style.width = `${s.progress.pct * 100}%`; }
  };
  const open = (way = 0) => {
    app.hooks = { head: draw, server: draw }; body.className = 'body'; body.ondrop = body.ondragover = body.ondragleave = null; body.replaceChildren();
    const m = $('main'); if (m.scrollTop > dock.offsetTop - 46) m.scrollTop = dock.offsetTop - 46;
    const shown = () => { const p = body.querySelector('.stack')?.children || body.children; if (way) for (const [i, e] of [...p].entries()) Motion.run(e, [{ transform: `translateX(${way * 46}px)` }, { transform: 'none' }], 560, Motion.SOFT, Math.min(i, 5) * 34); else Motion.rise(p); };
    Promise.resolve(({ console: consoleTab, players, land, addons, world, automate, files, backups, settings })[app.tab](body)).then(() => body.isConnected && shown());
  };
  mark(false); draw(); open(); Motion.rise([$('main').firstChild, dock]); network(id).then(draw).catch(() => {});
}
/** Show what a version change does to the mods before doing it. */
async function versionDialog(s, type, version) {
  const p = s.bedrock ? null : await call('versionPlan', s.id, { type, version }), word = s.addons || 'mods', off = p ? [...p.missing, ...p.unknown] : [];
  const row = (t, l, cls) => l.length ? h('p', null, h('b', null, t), ' ', h('span', { class: cls }, l.join(', '))) : null;
  const older = cmp(version, s.version) < 0;
  const go = h('button', { class: 'btn go', onclick: () => { close(); act(null, async () => { const r = await call('changeVersion', s.id, { type, version }); toast(r.off.length ? `Now on ${version}. Turned off for now: ${r.off.join(', ')}.` : `Now on ${version}. Press Start.`, !!r.off.length); if (type !== s.type && app.page === 'server' && app.id === s.id) render(); }); } }, `Change to ${version}`);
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
  const send = () => { if (!input.value.trim()) return; const c = input.value; act(null, async () => { await call('command', id, c); past.push(c); at = past.length; input.value = ''; stick = true; }); };
  const lines = h('div', { class: 'lines', role: 'log', tabIndex: 0, 'aria-label': 'Server console' }), jump = h('button', { class: 'btn small jump', hidden: true, onclick: () => { stick = true; bottom(); } }, 'Jump to latest');
  let stick = true, last = 0; const bottom = () => { lines.scrollTop = lines.scrollHeight; jump.hidden = true; };
  lines.addEventListener('scroll', () => { stick = lines.scrollHeight - lines.scrollTop - lines.clientHeight < 40; if (stick) jump.hidden = true; });
  const add = (list) => {
    const f = document.createDocumentFragment();
    for (const l of list) if (l.n > last) { last = l.n; const e = h('div', { class: l.k }, l.t); e.l = l; if (!fits(l)) e.hidden = true; f.append(e); }
    if (!f.childNodes.length) return;
    lines.querySelector('.empty')?.remove(); lines.append(f);
    while (lines.childElementCount > 2000) lines.firstChild.remove();
    stick ? bottom() : (jump.hidden = false);
  };
  const past = []; let at = 0;
  // Find: hide every line that does not match.
  const kinds = { all: 'Everything', bad: 'Problems', chat: 'Chat' }; let kind = 'all', word = ''; const isChat = (t) => /\]: (?:System chat: )?(?:\[Not Secure\] )?(?:<[^>]+>|\[Server\]) | joined the game| left the game|Player (dis)?connected: /.test(t);
  const fits = (l) => (!word || l.t.toLowerCase().includes(word)) && (kind === 'all' || (kind === 'bad' ? l.k === 'warn' || l.k === 'error' : l.k === 'cmd' ? /^say /.test(l.t) : isChat(l.t)));
  const sift = () => { for (const e of lines.children) if (e.l) e.hidden = !fits(e.l); stick = true; bottom(); };
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' }, Object.entries(kinds).map(([k, t]) => h('button', { 'aria-pressed': String(k === kind), onclick: (e) => { kind = k; for (const b of seg.children) b.setAttribute('aria-pressed', String(b === e.currentTarget)); sift(); } }, t))), look = h('input', { type: 'search', placeholder: 'Find in console', 'aria-label': 'Find in console', oninput: () => { word = look.value.trim().toLowerCase(); sift(); } });
  const grab = h('button', { class: 'btn small round', title: 'Copy what is shown', 'aria-label': 'Copy what is shown', onclick: () => { const t = [...lines.children].filter((e) => e.l && !e.hidden).slice(-400).map((e) => e.l.t).join('\n'); call('copy', t); toast('Copied the console.'); } }, icon('copy'));
  const input = h('input', { type: 'text', spellcheck: false, 'aria-label': 'Command', onkeydown: (e) => {
    if (e.key === 'Enter') send();
    else if (e.key === 'ArrowUp' && at > 0) { e.preventDefault(); input.value = past[--at]; } else if (e.key === 'ArrowDown') { e.preventDefault(); at = Math.min(past.length, at + 1); input.value = past[at] || ''; }
  } });
  const go2 = h('button', { class: 'btn small round', 'aria-label': 'Send command', onclick: send }, icon('arrow-up'));
  const cpu = vital('CPU', (p) => `${Math.round(p.cpu)}%`, (p) => p.cpu, () => 100, () => `of ${cur().cores} threads`), ram = vital('Memory', (p) => gb1(p.mb), (p) => p.mb, () => (cur().bedrock ? 2048 : cur().memoryMb * 1.25), () => (cur().bedrock ? 'takes what it needs' : `${gb(cur().memoryMb)} for the game`));
  const who = h('div', { class: 'num' }), up = h('div', { class: 'num' }), names = h('div', { class: 'faint' });
  const live = () => { const c = cur(); if (!c) return; const on = ['starting', 'running', 'stopping'].includes(c.status); input.disabled = go2.disabled = !on; input.placeholder = on ? 'Type a command, for example: time set day' : 'Start the server to send commands'; who.textContent = c.players.length; names.textContent = c.players.map((p) => p.name).join(', ') || 'Nobody yet'; const min = c.startedAt ? Math.floor((Date.now() - c.startedAt) / 60000) : 0; up.textContent = !c.startedAt ? 'Off' : min < 60 ? `${min} min` : `${Math.floor(min / 60)}h ${min % 60}m`; if (!on) { cpu.clear(); ram.clear(); } };
  body.append(h('div', { class: 'console glass' }, h('div', { class: 'tools' }, seg, look, grab), h('div', { class: 'lineswrap' }, lines, jump), h('div', { class: 'prompt' }, input, go2)), h('aside', { class: 'vitals' }, cpu.el, ram.el, h('div', { class: 'vital glass pair' }, h('div', null, h('h3', null, 'Players'), who, names), h('div', null, h('h3', null, 'On for'), up))));
  lines.append(h('div', { class: 'empty' }, 'Nothing here yet. Press Start and the server will talk to you here.'));
  // Lag: how much of each game tick (50 ms) the server needs. Asked only while this page is open and in front.
  const lagN = h('div', { class: 'num' }, 'Off'), lagT = h('div', { class: 'faint' }), lagCard = h('div', { class: 'vital glass lag' }, icon('gauge'), h('div', { class: 'grow' }, h('h3', null, 'Lag'), lagN, lagT)); body.querySelector('.vitals').insertBefore(lagCard, body.querySelector('.pair')); lagCard.hidden = s.bedrock;
  const lag = async () => { if (!body.contains(lagCard)) return clearInterval(lagLoop); if (cur()?.status !== 'running') { lagN.textContent = 'Off'; lagT.textContent = ''; lagCard.dataset.is = ''; return; } if (document.hidden || document.body.classList.contains('idle')) return; const r = await call('lag', id).catch(() => null); if (r === false) { lagCard.hidden = true; clearInterval(lagLoop); return; } if (!r) return; const bad = r.tps < 15 ? 2 : r.tps < 19 || r.ms > 40 ? 1 : 0; lagCard.dataset.is = bad; lagN.textContent = ['Smooth', 'A bit slow', 'Lagging'][bad]; lagT.textContent = r.ms == null ? `${r.tps.toFixed(1)} of 20 ticks a second` : `${r.ms < 10 ? r.ms.toFixed(1) : Math.round(r.ms)} ms of 50 used per tick`; };
  const lagLoop = setInterval(lag, 10000); setTimeout(lag, 900);
  live(); const timer = setInterval(() => (body.contains(up) ? live() : clearInterval(timer)), 15000);
  const head = app.hooks.head; let wasOn = cur().status; app.hooks.server = () => { head?.(); live(); if (cur()?.status !== wasOn) { wasOn = cur()?.status; lag(); } };
  app.hooks.log = (sid, l) => sid === id && add(l); app.hooks.stats = (sid, p) => { if (sid === id) { cpu.push(p); ram.push(p); } };
  call('log', id).then((l) => { const early = last; if (early) { lines.replaceChildren(); last = 0; } add(l); }); call('stats', id).then((l) => { if (cur()?.startedAt) l.forEach((p) => { cpu.push(p); ram.push(p); }); });
}
const gb1 = (mb) => (mb < 1000 ? `${mb} MB` : `${(mb / 1024).toFixed(1)} GB`);
/** How full it is as liquid in a glass ball, the number beside it, and the last five minutes underneath. Hover reads any point. */
function vital(title, fmt, val, max, of) {
  const num = h('div', { class: 'num' }, 'Off'), sub = h('div', { class: 'of' }), tip = h('div', { class: 'tip', hidden: true }), s = svg('svg', { viewBox: '0 0 150 40', preserveAspectRatio: 'none', role: 'img', 'aria-label': `${title}, last five minutes` });
  const area = svg('path', { fill: '#45ad8b', 'fill-opacity': '.20' }), line = svg('path', { fill: 'none', stroke: '#45ad8b', 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round' }), base = svg('path', { d: 'M0 39.5H150', stroke: 'rgba(255,255,255,.16)', 'vector-effect': 'non-scaling-stroke' }), hair = svg('path', { stroke: '#cfcfd3', 'vector-effect': 'non-scaling-stroke' });
  s.append(base, area, line, hair); let pts = [];
  const wave = (cls) => { const w = svg('svg', { viewBox: '0 0 200 100', preserveAspectRatio: 'none', class: cls }); w.append(svg('path', { d: 'M0 7Q12.5 0 25 7T50 7T75 7T100 7T125 7T150 7T175 7T200 7V100H0Z', fill: '#45ad8b' })); return w; };
  const liquid = h('div', { class: 'liquid' }, wave('w2'), wave('w1')), orb = h('div', { class: 'orb', 'aria-hidden': 'true' }, liquid);
  const X = (i) => 150 - (pts.length - 1 - i), Y = (p) => 39 - Math.min(1, val(p) / max()) * 36;
  const draw = () => { const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(i)} ${Y(p).toFixed(1)}`).join(''), last = pts.at(-1); line.setAttribute('d', d); area.setAttribute('d', pts.length > 1 ? `${d}V39H${X(0)}Z` : ''); orb.classList.toggle('on', !!last); liquid.style.setProperty('--level', last ? 6 + Math.min(1, val(last) / max()) * 88 : 0); };
  const wrap = h('div', { class: 'spark', onpointermove: (e) => { if (!pts.length) return; const r = wrap.getBoundingClientRect(), i = Math.max(0, Math.min(pts.length - 1, Math.round((e.clientX - r.left) / r.width * 150) - 150 + pts.length - 1)); hair.setAttribute('d', `M${X(i)} 0V39`); tip.hidden = false; tip.replaceChildren(h('b', null, fmt(pts[i])), h('span', { class: 'faint' }, ` ${new Date(pts[i].at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`)); tip.style.left = `${Math.min(r.width - tip.offsetWidth, Math.max(0, X(i) / 150 * r.width - tip.offsetWidth / 2))}px`; }, onpointerleave: () => { tip.hidden = true; hair.setAttribute('d', ''); } }, s, tip);
  return { el: h('div', { class: 'vital glass' }, h('div', { class: 'topline' }, orb, h('div', null, h('h3', null, title), num, sub)), wrap), push(p) { pts.push(p); if (pts.length > 150) pts.shift(); num.textContent = fmt(p); sub.textContent = of(); draw(); }, clear() { pts = []; num.textContent = 'Off'; sub.textContent = ''; draw(); } };
}

function players(body) {
  if (cur().bedrock) return bedrockPlayers(body);
  const id = app.id, online = h('div', { class: 'items' }), lists = h('div', { class: 'two' }), name = h('input', { type: 'text', maxLength: 30, placeholder: 'Player name', spellcheck: false, style: 'max-width:240px' });
  const run = async (cmd, n, done) => { if (!/^[A-Za-z0-9_.*]{1,20}$/.test(n)) throw new Error('Type a Minecraft player name first.'); await call('command', id, cmd.replace('%', n)); toast(done.replace('%', n)); setTimeout(saved, 900); };
  const cmdBtn = (label, cmd, done, cls = '') => { const b = h('button', { class: `btn small ${cls}`, onclick: () => act(b, () => run(cmd, name.value.trim(), done)) }, label); return b; };
  const draw = () => { const s = cur(); Motion.fill(online, (s.players.length ? s.players.map((p) => h('div', { class: 'item', 'data-k': p.name }, h('div', { class: 'grow' }, h('b', null, p.name), h('div', { class: 'faint' }, `Here for ${since(p.since)}`)), h('button', { class: 'btn small', onclick: () => playerMenu(p.name) }, 'More'), ...[['Make admin', 'op %', '% is now an admin'], ['Kick', 'kick %', 'Kicked %'], ['Ban', 'ban %', 'Banned %']].map(([t, c, d]) => h('button', { class: `btn small${t === 'Ban' ? ' bad' : ''}`, onclick: () => (t === 'Ban' ? ask(`Ban ${p.name}?`, 'They cannot come back until you unban them.', 'Ban', () => run(c, p.name, d), true) : act(null, () => run(c, p.name, d))) }, t)))) : [h('div', { class: 'none' }, s.status === 'running' ? 'Nobody is playing right now.' : 'Start the server to see who is playing.')])); };
  const saved = async () => {
    const read = async (f) => { try { return JSON.parse(await call('fileRead', id, f)).map((x) => x.name).filter(Boolean); } catch { return []; } };
    const all = await Promise.all(['ops.json', 'whitelist.json', 'banned-players.json'].map(read));
    lists.replaceChildren(...[['Admins', 'deop %', 'Remove', '% is no longer an admin'], ['Invited (whitelist)', 'whitelist remove %', 'Remove', 'Removed %'], ['Banned', 'pardon %', 'Unban', 'Unbanned %']].map(([t, c, l, d], i) => h('section', { class: 'glass box section' }, h('h2', null, t), h('div', { class: 'items' }, all[i].length ? all[i].map((n) => h('div', { class: 'item' }, h('span', { class: 'grow' }, n), h('button', { class: 'btn small', onclick: () => act(null, () => run(c, n, d)) }, l))) : h('div', { class: 'none' }, 'Empty')))));
  };
  body.append(h('div', { class: 'stack' }, h('section', { class: 'glass box section' }, h('h2', null, 'Playing now'), online), h('section', { class: 'glass box section' }, h('h2', null, 'Manage a player'), h('div', { class: 'row' }, name, cmdBtn('Invite', 'whitelist add %', 'Invited %'), cur().crossplay && (() => { const b = h('button', { class: 'btn small', onclick: () => act(b, async () => { const n = name.value.trim().replace(/^\./, '').replace(/ /g, '_'); if (!/^[\p{L}\p{N}_#]{1,30}$/u.test(n)) throw new Error('Type their Xbox gamertag first.'); await call('command', id, `fwhitelist add ${n}`); toast(`Inviting ${n}. The console says if it worked.`); setTimeout(saved, 2500); }) }, 'Invite Bedrock'); return b; })(), cmdBtn('Make admin', 'op %', '% is now an admin'), cmdBtn('Ban', 'ban %', 'Banned %', 'bad')), h('p', { class: 'faint' }, 'The server has to be on for these. Admins can run every command, so only pick people you trust.')), lists));
  draw(); saved(); const head = app.hooks.head; app.hooks.server = () => { head?.(); draw(); };
}

function bedrockPlayers(body) {
  const id = app.id, online = h('div', { class: 'items' }), lists = h('div', { class: 'two' }), name = h('input', { type: 'text', maxLength: 40, placeholder: 'Xbox gamertag', spellcheck: false, style: 'max-width:240px' });
  const saved = async () => {
    const p = await call('people', id), box = (t, l, none) => h('section', { class: 'glass box section' }, h('h2', null, t), h('div', { class: 'items' }, l.length ? l : h('div', { class: 'none' }, none)));
    lists.replaceChildren(box('Admins', p.admins.map((a) => h('div', { class: 'item' }, h('span', { class: 'grow' }, a.name), h('button', { class: 'btn small', onclick: () => act(null, async () => { await call('setAdmin', id, a.xuid, false); await saved(); }) }, 'Remove'))), 'Empty'),
      box('Invited', p.invited.map((a) => h('div', { class: 'item' }, h('span', { class: 'grow' }, a.name), h('button', { class: 'btn small', onclick: () => act(null, async () => { await call('invite', id, a.name, false); await saved(); }) }, 'Remove'))), 'Empty'));
  };
  const quote = (n) => `"${n.replace(/"/g, '')}"`;
  const draw = () => { const s = cur(); Motion.fill(online, (s.players.length ? s.players.map((p) => h('div', { class: 'item', 'data-k': p.name }, h('div', { class: 'grow' }, h('b', null, p.name), h('div', { class: 'faint' }, `Here for ${since(p.since)}`)), h('button', { class: 'btn small', onclick: () => playerMenu(p.name) }, 'More'), h('button', { class: 'btn small', onclick: () => act(null, async () => { await call('command', id, `op ${quote(p.name)}`); toast(`${p.name} is now an admin`); setTimeout(saved, 900); }) }, 'Make admin'), h('button', { class: 'btn small bad', onclick: () => act(null, async () => { await call('command', id, `kick ${quote(p.name)}`); toast(`Kicked ${p.name}`); }) }, 'Kick'))) : [h('div', { class: 'none' }, s.status === 'running' ? 'Nobody is playing right now.' : 'Start the server to see who is playing.')])); };
  const add = h('button', { class: 'btn small', onclick: () => act(add, async () => { const n = name.value.trim(); if (!n) throw new Error('Type a gamertag first.'); await call('invite', id, n, true); name.value = ''; await saved(); toast(`Invited ${n}`); }) }, 'Invite');
  body.append(h('div', { class: 'stack' }, h('section', { class: 'glass box section' }, h('h2', null, 'Playing now'), online), h('section', { class: 'glass box section' }, h('h2', null, 'Invite a player'), h('div', { class: 'row' }, name, add), h('p', { class: 'faint' }, 'Invites only matter while "Only invited players can join" is on in Settings. Bedrock has no ban button: to keep someone out, turn that on and remove them here. Commands like time and give also need "Allow commands" in Settings.')), lists));
  draw(); act(null, saved); const head = app.hooks.head; app.hooks.server = () => { head?.(); draw(); };
}

/** What friends must install, as one file they can open. */
function friendBox(id) {
  const box = h('section', { class: 'glass box section', hidden: true }), modded = cur().addons === 'mods', what = h('p', { class: 'faint' }), many = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const make = (plain) => async (e) => act(e.currentTarget, async () => { const r = await call('friendPack', id, plain); if (r) toast(`Saved a pack with ${[r.mods && many(r.mods, 'mod'), r.textures && many(r.textures, 'texture pack')].filter(Boolean).join(' and ')}${r.address && !plain ? ', and your server address' : ''}. Send that file to your friends.`); });
  box.append(h('div', { class: 'row' }, icon('gift', true), h('h2', { class: 'grow' }, 'Friend pack')), h('p', { class: 'soft' }, modded ? 'Some mods must also be on your friends\' PCs, or the game drops them while joining. Make one file with the mods and texture packs, send it to them, and they open it.' : 'One file that sets up Minecraft for your friends, with your texture packs switched on.'), what,
    h('div', { class: 'row' }, h('button', { class: 'btn go', onclick: make(false) }, icon('gift', true), 'Make a friend pack'), h('button', { class: 'btn', onclick: make(true) }, 'As a .zip')),
    h('p', { class: 'faint' }, 'They open the .mrpack file with the free ', link('https://modrinth.com/app', 'Modrinth App'), ' or ', link('https://prismlauncher.org/', 'Prism Launcher'), '. It sets up the right Minecraft, everything above and your server in their list. For other launchers, send the .zip.'));
  box.load = () => call('friendInfo', id).then((f) => { if (!box.isConnected) return; box.hidden = !f.mods.length && !f.textures.length; const names = (l) => l.slice(0, 12).join(', ') + (l.length > 12 ? ` and ${l.length - 12} more` : '');
    what.replaceChildren(...[f.mods.length && h('div', null, h('b', null, `${many(f.mods.length, 'mod')}: `), names(f.mods)), f.textures.length && h('div', null, h('b', null, `${many(f.textures.length, 'texture pack')}: `), names(f.textures)), f.skip.length && h('div', null, `Not needed by friends: ${f.skip.slice(0, 6).join(', ')}`), f.pack && h('div', null, 'This server runs ', link(`https://modrinth.com/modpack/${f.pack.slug}`, `${f.pack.title} ${f.pack.version}`), ', so friends can also install that pack.')].filter(Boolean)); }).catch((e) => { box.hidden = false; what.textContent = e.message; });
  return box;
}
/** Mods or texture packs: two lists that work the same way. */
function partSwitch(body) {
  const word = cur().addons; if (!word) return null;
  return h('div', { class: 'seg big', role: 'group', 'aria-label': 'Show' }, [['mods', word === 'mods' ? 'Mods' : 'Plugins', 'puzzle-piece'], ['textures', 'Texture packs', 'image']].map(([k, t, ic]) => h('button', { 'aria-pressed': String((app.part || 'mods') === k), onclick: () => { if ((app.part || 'mods') === k) return; app.part = k; body.replaceChildren(); addons(body); Motion.rise(body.firstChild.children); body.querySelector(`.seg [aria-pressed=true]`)?.focus(); } }, icon(ic), t)));
}
function textures(body) {
  const id = app.id, mine = h('div', { class: 'items' }), found = h('div', { class: 'items' }), more = h('button', { class: 'btn', hidden: true, onclick: () => search(true) }, 'Show more'), join = h('section', { class: 'glass box section', hidden: true }), pack = friendBox(id);
  let offset = 0, have = new Set(), seq = 0, wait;
  const pic = (u) => (u && u.startsWith('https://cdn.modrinth.com/') ? h('img', { src: u, alt: '', loading: 'lazy' }) : h('span', { class: 'ph pic' }, icon('image', true)));
  const list = async () => {
    const l = await call('texList', id); pack.load(); have = new Set(l.map((t) => t.projectId).filter(Boolean)); const again = (fn, said) => (e) => act(e.currentTarget, async () => { await fn(); if (said) toast(said); await list(); });
    Motion.fill(mine, l.length ? l.map((t, i) => h('div', { class: `item${t.enabled ? '' : ' off'}`, 'data-k': t.file }, pic(t.icon), h('div', { class: 'grow' }, h('b', null, t.name), h('div', { class: 'faint' }, [t.version, size(t.size)].filter(Boolean).join(', '), t.offered && h('span', { class: 'tag' }, '  Offered when joining'))),
      i > 0 && h('button', { class: 'btn small round', title: 'Move up. The top pack wins where two change the same thing.', 'aria-label': `Move ${t.name} up`, onclick: again(() => call('texUp', id, t.file)) }, icon('arrow-up')),
      t.enabled && h('button', { class: 'btn small', onclick: again(() => call('texOffer', id, t.offered ? null : t.file)) }, t.offered ? 'Stop offering' : 'Offer when joining'),
      h('button', { class: 'btn small', onclick: again(() => call('texToggle', id, t.file, !t.enabled)) }, t.enabled ? 'Turn off' : 'Turn on'), h('button', { class: 'btn small bad', onclick: again(() => call('texRemove', id, t.file)) }, 'Remove'))) : [h('div', { class: 'none' }, 'No texture packs yet. Search below, or drop .zip files here.')]);
    const t = await call('texture', id); if (!join.isConnected) return; join.hidden = !t.kind && !t.from.length; if (join.hidden) return; const own = t.from.some((m) => m.on);
    const must = h('input', { type: 'checkbox', checked: t.required, onchange: () => call('textureRequire', id, must.checked).then(list).catch((e) => toast(e.message, true)) });
    join.replaceChildren(...[h('h2', null, 'Downloaded while joining'),
      h('p', { class: 'soft' }, own ? 'These mods need their textures. Everyone who joins downloads them automatically, with nothing to install.' : t.kind ? `Everyone who joins is offered ${t.title}.` : 'No textures are sent. Turn a mod on if players see purple and black blocks.'),
      t.from.length && h('div', { class: 'items' }, t.from.map((m) => h('div', { class: `item${m.on ? '' : ' off'}` }, pic(m.icon), h('div', { class: 'grow' }, h('b', null, m.name), h('div', { class: 'faint' }, `${m.files} texture files`, m.on && h('span', { class: 'tag' }, '  Everyone gets it'))), h('button', { class: 'btn small', onclick: again(() => call('modTexture', id, m.file, !m.on)) }, m.on ? 'Skip' : 'Send to everyone')))),
      own && t.offered && h('p', { class: 'faint' }, `${t.offered} is sent together with them, as one download.`),
      t.kind && h('label', { class: 'check' }, must, h('span', null, h('b', null, 'Everyone must download it'), h('div', { class: 'faint' }, 'On: whoever says no cannot join. Off: they can say no and still play.'))),
      t.problem ? h('p', { class: 'tag', style: 'white-space:normal' }, `Friends outside your home cannot download it right now: ${t.problem}. Restart the server to try again.`) : t.road === 'cloudflare' && h('p', { class: 'faint' }, `Sent from this PC while the server is on (${size(t.size)}), through a free `, link('https://www.cloudflare.com/website-terms/', 'Cloudflare'), ' address. Only this file can be reached there.'),
      t.restart && h('div', { class: 'row' }, h('span', { class: 'tag grow' }, 'Restart the server to use the change.'), h('button', { class: 'btn small', onclick: (e) => act(e.currentTarget, () => call('restart', id).then(list)) }, 'Restart now'))].filter(Boolean));
  };
  const search = async (next) => {
    const my = ++seq; offset = next === true ? offset + 20 : 0; if (next !== true) found.style.opacity = '.5';
    try {
      const r = await call('texSearch', id, q.value.trim(), offset); if (my !== seq) return;
      const rows = r.hits.map((x) => { const b = h('button', { class: 'btn small', disabled: have.has(x.id), onclick: () => act(b, async () => { b.textContent = 'Adding'; try { toast(`Added ${await call('texAdd', id, x.id)}. It goes into the friend pack.`); have.add(x.id); await list(); } finally { b.textContent = have.has(x.id) ? 'Added' : 'Add'; setTimeout(() => (b.disabled = have.has(x.id))); } }) }, have.has(x.id) ? 'Added' : 'Add'); return h('div', { class: 'item', 'data-k': x.id }, pic(x.icon), h('div', { class: 'grow' }, link(`https://modrinth.com/resourcepack/${x.slug}`, x.title), h('span', { class: 'faint' }, `  by ${x.author}, ${count(x.downloads)} downloads`), h('p', { class: 'soft' }, x.description)), b); });
      if (next === true) found.append(...rows); else Motion.fill(found, rows.length ? rows : [h('div', { class: 'none' }, `No texture pack matches that for ${cur().version}.`)]); more.hidden = offset + 20 >= r.total;
    } catch (e) { if (my === seq) found.replaceChildren(h('div', { class: 'none' }, e.message)); } finally { found.style.opacity = ''; }
  };
  const q = h('input', { type: 'search', placeholder: `Search texture packs for ${cur().version}`, oninput: () => { clearTimeout(wait); wait = setTimeout(search, 350); } });
  const upd = h('button', { class: 'btn small', onclick: () => act(upd, async () => { const u = await call('texUpdates', id); if (!u.length) return toast('Everything is up to date.'); ask(`Update ${u.length} texture pack${u.length > 1 ? 's' : ''}?`, u.map((x) => `${x.name} to ${x.version}`).join(', '), 'Update', async () => { for (const x of u) await call('texAdd', id, x.projectId); await list(); toast('Updated.'); }); }) }, 'Check for updates');
  const byLink = () => { const u = h('input', { type: 'text', placeholder: 'https://example.com/my-pack.zip' }), ok = h('button', { class: 'btn go', onclick: () => act(ok, async () => { const n = await call('texLink', id, u.value); close(); toast(`Added ${n}.`); await list(); }) }, 'Add it'), close = dialog(h('h2', null, 'Add from a link'), h('p', { class: 'soft' }, 'A texture pack page on Modrinth, or the direct download link of a .zip.'), u, h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), ok)); u.focus(); };
  const add = (files) => (files.length ? toast(`Added ${files.join(', ')}.`) || list() : null);
  body.append(h('div', { class: 'stack' }, partSwitch(body), join, pack, h('section', { class: 'glass box section' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'Your texture packs'), upd, h('button', { class: 'btn small', onclick: byLink }, 'Add from a link'), h('button', { class: 'btn small', onclick: (e) => act(e.currentTarget, async () => add(await call('texPick', id))) }, 'Add .zip file')), mine), h('section', { class: 'glass box section' }, h('h2', null, 'Find texture packs'), q, found, h('div', null, more), h('p', { class: 'faint' }, 'From modrinth.com, made for your Minecraft version. Texture packs change how your friends see the game, not the server.'))));
  body.ondragover = (e) => { e.preventDefault(); body.classList.add('drop'); }; body.ondragleave = () => body.classList.remove('drop');
  body.ondrop = (e) => { e.preventDefault(); body.classList.remove('drop'); if (app.tab !== 'addons' || app.part !== 'textures' && cur().addons) return; act(null, async () => add(await call('texDrop', id, [...e.dataTransfer.files].map((x) => window.deck.pathOf(x))))); };
  list().then(() => search()).catch((e) => toast(e.message, true));
}

function addons(body) {
  if (app.part === 'textures' || !cur().addons) return textures(body);
  const id = app.id, word = cur().addons, one = word.slice(0, -1), mine = h('div', { class: 'items' }), found = h('div', { class: 'items' }), more = h('button', { class: 'btn', hidden: true, onclick: () => search(true) }, 'Show more');
  let offset = 0, have = new Set(), seq = 0, asked = false;
  const pic = (u) => (u && u.startsWith('https://cdn.modrinth.com/') ? h('img', { src: u, alt: '', loading: 'lazy' }) : h('span', { class: 'ph' }));
  const restart = () => cur().startedAt && toast('Restart the server to use the change.');
  const list = async () => {
    pack?.load(); const l = await call('mods', id); if (!asked && l.some((m) => !m.projectId)) { asked = true; call('modNames', id).then((more) => more && mine.isConnected && list()).catch(() => {}); } have = new Set(l.map((m) => m.projectId).filter(Boolean));
    Motion.fill(mine, (l.length ? l.map((m) => h('div', { class: `item${m.enabled ? '' : ' off'}`, 'data-k': m.file.replace(/\.disabled$/, '') }, pic(m.icon), h('div', { class: 'grow' }, h('b', null, m.name), h('div', { class: 'faint' }, [m.version, size(m.size)].filter(Boolean).join(', '), m.clientToo && h('span', { class: 'tag' }, '  Players need it too'))),
      h('button', { class: 'btn small', onclick: (e) => act(e.target, async () => { await call('modToggle', id, m.file, !m.enabled); await list(); restart(); }) }, m.enabled ? 'Turn off' : 'Turn on'), h('button', { class: 'btn small bad', onclick: (e) => act(e.target, async () => { await call('modRemove', id, m.file); await list(); restart(); }) }, 'Remove'))) : [h('div', { class: 'none' }, `No ${word} yet. Search below, or drop .jar files here.`)]));
  };
  const search = async (next) => {
    const my = ++seq; offset = next ? offset + 20 : 0; if (!next) found.style.opacity = '.5';
    try {
      const r = await call('modSearch', id, q.value.trim(), offset); if (my !== seq) return;
      const rows = r.hits.map((x) => { const b = h('button', { class: 'btn small', disabled: have.has(x.id), onclick: () => act(b, async () => { b.textContent = 'Adding'; try { const y = await call('modInstall', id, x.id); toast(`Added ${y.added.join(', ')}`); if (y.missing.length) toast(`Could not find a matching version of: ${y.missing.join(', ')}`, true); have.add(x.id); await list(); restart(); } finally { b.textContent = have.has(x.id) ? 'Added' : 'Add'; setTimeout(() => (b.disabled = have.has(x.id))); } }) }, have.has(x.id) ? 'Added' : 'Add'); return h('div', { class: 'item', 'data-k': x.id }, pic(x.icon), h('div', { class: 'grow' }, link(`https://modrinth.com/${one}/${x.slug}`, x.title), h('span', { class: 'faint' }, `  by ${x.author}, ${count(x.downloads)} downloads`), h('p', { class: 'soft' }, x.description), x.clientToo && h('span', { class: 'tag' }, 'Players need it too')), b); });
      if (next) found.append(...rows); else Motion.fill(found, (rows.length ? rows : [h('div', { class: 'none' }, `No ${word} match that for ${cur().version}.`)]));
      more.hidden = offset + 20 >= r.total;
    } catch (e) { if (my === seq) found.replaceChildren(h('div', { class: 'none' }, e.message)); } finally { found.style.opacity = ''; }
  };
  let wait; const q = h('input', { type: 'search', placeholder: `Search ${word} for ${cur().typeName} ${cur().version}`, oninput: () => { clearTimeout(wait); wait = setTimeout(search, 350); } });
  const upd = h('button', { class: 'btn small', onclick: () => act(upd, async () => { const u = await call('modUpdates', id); if (!u.length) return toast('Everything is up to date.'); ask(`Update ${u.length} ${u.length > 1 ? word : one}?`, u.map((x) => `${x.name} to ${x.version}`).join(', '), 'Update', async () => { for (const x of u) await call('modInstall', id, x.projectId); await list(); toast('Updated.'); restart(); }); }) }, 'Check for updates');
  const pack = friendBox(id);
  body.append(h('div', { class: 'stack' }, partSwitch(body), pack, h('section', { class: 'glass box section' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, `Your ${word}`), upd, h('button', { class: 'btn small', onclick: (e) => act(e.target, async () => { if ((await call('modPick', id)).length) { await list(); restart(); } }) }, 'Add .jar file')), mine), h('section', { class: 'glass box section' }, h('h2', null, `Find ${word}`), q, found, h('div', null, more), h('p', { class: 'faint' }, 'From modrinth.com. Only versions that match your server are shown, and anything a mod depends on is added with it.'))));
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
    return h('section', { class: 'glass box section' }, h('h2', null, 'Bedrock friends on this server (crossplay)'),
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
      h('section', { class: 'glass box section' }, h('h2', null, a.far ? 'Friends anywhere can join with' : 'Not worldwide yet'), a.far ? (s.bedrock ? h('div', { class: 'section' }, ...[['Address', split(a.text)[0]], ['Port', split(a.text)[1]]].map(([k, v], i) => h('div', { class: 'addr' }, h('span', { style: 'width:70px' }, k), h('span', { class: 'mono grow' }, v), h('button', { class: `btn${i ? '' : ' go'}`, onclick: () => copy(v) }, 'Copy')))) : h('div', { class: 'addr' }, h('span', { class: 'mono grow' }, a.text), h('button', { class: 'btn go', onclick: () => copy(a.text) }, 'Copy'))) : h('p', { class: 'soft' }, 'Only people on your Wi-Fi can join right now. Pick one of the two ways below.'),
        a.far && h('p', { class: 'soft' }, s.bedrock ? 'In Minecraft: Play, Servers, Add Server, then fill in both. The first time, the game asks if they trust this server.' : 'In Minecraft: Multiplayer, Add Server, paste the address.'), s.bedrock && h('p', { class: 'faint' }, 'Works on phones, tablets and Minecraft for Windows. Xbox, PlayStation and Switch cannot type in an address; at your home they may see the server by themselves in the list of nearby worlds.'), a.far && h('div', { class: 'row' }, check, h('span', { class: 'soft' }, result || (s.status !== 'running' ? 'Start the server to test it.' : '')))),
      h('section', { class: 'glass box section' }, h('h2', null, 'playit.gg tunnel (recommended)'), h('p', { class: 'soft' }, 'Free, needs no router changes, and keeps your home address private. Works with every internet provider.'),
        t.error && h('p', { class: 'tag', style: 'white-space:normal' }, t.error),
        claiming ? [h('p', null, t.phase === 'downloading' ? 'Getting the playit.gg helper' : 'Your browser opened playit.gg. Sign in or continue as a guest there, and approve BlockDeck. This page updates by itself.'), h('div', { class: 'row' }, t.claimUrl && h('button', { class: 'btn', onclick: () => call('link', t.claimUrl) }, 'Open the page again'), B('Cancel', '', () => call('tunnelCancel')))]
          : n.tunnelAddress ? [h('p', null, h('span', { class: `state ${t.phase === 'online' ? 'running' : 'starting'}` }, t.phase === 'online' ? 'Connected' : s.startedAt ? 'Connecting' : 'Connects when the server starts')), t.guest && h('p', { class: 'faint' }, 'You are using a guest account. Add an email on playit.gg so you do not lose this address.')]
          : t.phase === 'none' ? h('div', { class: 'row' }, B('Connect playit.gg', 'go', async () => { await call('tunnelConnect'); await call('tunnelOpen', id); }))
          : [h('div', { class: 'row' }, B('Get a public address', 'go', () => call('tunnelOpen', id)), h('button', { class: 'btn', onclick: () => call('link', 'https://playit.gg/account/tunnels') }, 'Open playit.gg')), t.approve ? h('p', { class: 'tag', style: 'white-space:normal' }, 'playit.gg wants you to approve this address. Press Open playit.gg, approve the new tunnel, then come back.') : t.pending ? h('p', { class: 'soft' }, 'playit.gg is preparing your address.') : null],
        t.phase !== 'none' && !claiming && h('div', null, h('button', { class: 'btn small', onclick: () => ask('Unlink playit.gg from this PC?', 'Your servers lose their public address here. You can link it again later.', 'Unlink', async () => { await call('tunnelUnlink'); refresh(); }, true) }, 'Unlink playit.gg'))),
      crossBox(n, s, t),
      h('section', { class: 'glass box section' }, h('h2', null, 'Open a port on your router'), h('p', { class: 'soft' }, `Slightly faster, but shows your home IP address to players. BlockDeck opens port ${n.port} while the server is on and closes it after. If Windows asks to let the server through the firewall, choose Allow.`),
        h('div', { class: 'row' }, n.upnpWanted ? B('Turn off', '', () => call('upnpOff', id)) : B('Open the port for me', '', async () => { const r = await call('upnpOn', id); toast(`${r.router} is ready.`); }), n.upnpWanted && h('span', { class: `state ${n.upnpOpen ? 'running' : ''}` }, n.upnpOpen ? 'Port open' : 'Opens when the server starts'))),
      h('section', { class: 'glass box section' }, h('h2', null, 'At home'), ...[['Same Wi-Fi', withPort(n.lan, n.port)], ['This PC', withPort(s.bedrock ? '127.0.0.1' : 'localhost', n.port)]].map(([k, v]) => h('div', { class: 'row' }, h('span', { style: 'width:110px' }, k), h('span', { class: 'mono grow' }, v), h('button', { class: 'btn small', onclick: () => copy(v) }, 'Copy')))),
      h('p', { class: 'faint' }, 'Once your server is public, strangers can find it. Turn on the whitelist in Settings so only invited friends get in.'));
  };
  const head = app.hooks.head; app.hooks.tunnel = refresh; app.hooks.server = () => { head?.(); refresh(); }; refresh();
}

function files(body) {
  const id = app.id, el = h('section', { class: 'glass box section' }); body.append(h('div', { class: 'stack' }, el));
  const show = async (rel) => {
    const list = await call('files', id, rel), parts = rel ? rel.split('/') : [];
    el.replaceChildren(h('div', { class: 'row' }, h('div', { class: 'grow row mono' }, h('button', { class: 'btn small', onclick: () => show('') }, 'server'), parts.map((p, i) => [' / ', h('button', { class: 'btn small', onclick: () => show(parts.slice(0, i + 1).join('/')) }, p)])), h('button', { class: 'btn small', onclick: () => call('openFolder', id, rel) }, 'Open in Windows')),
      h('div', { class: 'items' }, list.length ? list.map((f) => { const p = rel ? `${rel}/${f.name}` : f.name; return h('div', { class: 'item' }, h('span', { class: `file${f.dir ? ' dir' : ''}` }, icon(f.dir ? 'folder' : 'file-text', f.dir)), h('span', { class: 'mono grow' }, f.name), h('span', { class: 'faint' }, f.dir ? '' : size(f.size)), (f.dir || f.text) && h('button', { class: 'btn small', onclick: () => act(null, () => (f.dir ? show(p) : edit(p, rel))) }, f.dir ? 'Open' : 'Edit')); }) : h('div', { class: 'none' }, 'This folder is empty.')));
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
  const list = async () => { const l = await call('backups', id); Motion.fill(el, (l.length ? l.map((b) => h('div', { class: 'item', 'data-k': b.file }, h('div', { class: 'grow' }, h('b', null, when(b.at)), h('div', { class: 'faint' }, [size(b.size), b.auto && 'automatic', b.safety && 'made before a big change'].filter(Boolean).join(', '))), h('button', { class: 'btn small', onclick: () => ask('Go back to this backup?', `The world returns to ${when(b.at)}. What you have now is backed up first.`, 'Restore', async () => { await call('backupRestore', id, b.file); await list(); toast('Backup restored.'); }) }, 'Restore'), h('button', { class: 'btn small bad', onclick: () => ask('Delete this backup?', 'It goes to the Recycle Bin.', 'Delete', async () => { await call('backupRemove', id, b.file); await list(); }, true) }, 'Delete'))) : [h('div', { class: 'none' }, 'No backups yet. Make one before adding mods or changing version.')])); };
  const now = h('button', { class: 'btn go', onclick: () => act(now, async () => { now.textContent = 'Backing up'; try { await call('backupNow', id); await list(); toast('Backup saved.'); } finally { now.textContent = 'Back up now'; } }) }, 'Back up now');
  body.append(h('div', { class: 'stack' }, h('section', { class: 'glass box section' }, h('div', { class: 'row' }, now, h('button', { class: 'btn', onclick: () => call('backupFolder', id) }, 'Open folder')), h('div', { style: 'max-width:300px' }, field('Automatic backups while the server is on', select([['0', 'Off'], ['1', 'Every hour'], ['6', 'Every 6 hours'], ['12', 'Every 12 hours'], ['24', 'Every day']], String(cur().backupHours), (v) => act(null, () => call('update', id, { config: { backupHours: +v } }))), 'Keeps the newest 10.'))), h('section', { class: 'glass box section' }, h('h2', null, 'Saved backups'), el), !cur().bedrock && saveBox(id), h('section', { class: 'glass box section' }, h('h2', null, 'Move to another PC'), h('p', { class: 'soft' }, 'Save the whole server as one file: world, mods and settings. On the other PC, open BlockDeck, press New server, then Bring in a server.'), h('div', null, h('button', { class: 'btn', onclick: (e) => act(e.currentTarget, async () => { if (await call('exportServer', id)) toast('Saved. Copy that file to the other PC.'); }) }, icon('export'), 'Save as one file')))));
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
    h('section', { class: 'glass box section' }, h('h2', null, 'Specs'), field('Server name', name), h('div', { class: 'two' }, !s.bedrock && slider('RAM', 1024, m.maxServerMb, 512, s.memoryMb, gb, (v) => (cfg.memoryMb = v)), slider('CPU threads', 1, m.cores, 1, s.cores, String, (v) => (cfg.cores = v))), h('label', { class: 'check' }, auto, h('span', null, 'Start again by itself after a crash'))),
    h('section', { class: 'glass box section' }, h('h2', null, 'Game'), h('div', { class: 'two' }, text), h('div', { class: 'two' }, checks), !('view-distance' in p) && !s.bedrock && h('p', { class: 'faint' }, 'More settings appear after the server has started once.'), h('div', null, save)),
    h('section', { class: 'glass box section' }, h('h2', null, 'Version'), h('div', { class: 'two' }, field('Type', types), field('Minecraft version', ver)), h('p', { class: 'faint' }, s.bedrock ? `Now: Bedrock ${s.version}. Friends need the same version, so keep this on the newest.` : `Now: ${s.typeName} ${s.version}, build ${s.build || 'unknown'}, Java ${s.javaMajor || '?'}. Reinstalling the same version gets the newest build.`), h('div', null, swap)),
    !s.bedrock && iconBox(id),
    h('section', { class: 'glass box section' }, h('h2', null, 'Delete server'), h('p', { class: 'soft' }, 'The world and settings go to the Recycle Bin. Backups stay.'), h('div', null, h('button', { class: 'btn bad', onclick: () => ask(`Delete ${s.name}?`, 'The server folder goes to the Recycle Bin.', 'Delete server', () => call('remove', id), true) }, 'Delete server')))));
}

// ---------- player saves, texture pack ----------
const ago = (t) => { const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? `${s} seconds ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : when(t); };
/** Every player, when they were last saved, and a way back. */
function saveBox(id) {
  const rows = h('div', { class: 'items' }), state = h('p', { class: 'faint' }), sw = h('input', { type: 'checkbox', onchange: () => call('playerSavesOn', id, sw.checked).then(() => { toast(cur().startedAt ? 'Saved. This starts after the next restart.' : 'Saved.'); draw(); }).catch((e) => toast(e.message, true)) });
  const box = h('section', { class: 'glass box section' }, h('h2', null, 'Player saves'), h('label', { class: 'check' }, sw, h('span', null, h('b', null, 'Save every player every 10 seconds'), h('div', { class: 'faint' }, 'Items, place, health and level. A crash or power cut then costs seconds, not minutes.'))), state, rows);
  const draw = async () => { const p = await call('playerSaves', id); if (!box.isConnected && box.drawn) return; box.drawn = true; sw.checked = p.on;
    state.textContent = !p.on ? 'Off. Minecraft itself saves about every 5 minutes.' : p.waiting ? 'Restart the server once to begin.' : p.how === 'command' ? `This version can only save the whole world, so BlockDeck does it every ${p.gap} seconds and slows down if it causes lag.` : 'Every save is kept for 15 minutes, then one per 5 minutes for a day, then one per hour for a week.';
    Motion.fill(rows, p.players.length ? p.players.map((x) => h('div', { class: 'item', 'data-k': x.uuid }, h('div', { class: 'grow' }, h('b', null, x.name), h('div', { class: 'faint' }, `Saved ${ago(x.last)}, ${x.count} save${x.count === 1 ? '' : 's'} kept`)), x.online && h('span', { class: 'state running' }, 'Playing'), h('button', { class: 'btn small', onclick: (e) => act(e.currentTarget, () => historyDialog(id, x)) }, icon('clock-counter-clockwise'), 'Go back'))) : [h('div', { class: 'none' }, 'Nobody has played here yet.')]); };
  draw().catch((e) => { state.textContent = e.message; }); const t = setInterval(() => (box.isConnected ? document.hidden || draw().catch(() => {}) : clearInterval(t)), 5000); return box;
}
const about = (s) => `${s.items} item${s.items === 1 ? '' : 's'} of ${s.kinds} kind${s.kinds === 1 ? '' : 's'}, level ${s.level}, ${s.health} hearts, ${s.world || 'world'} ${s.place.join(' ')}`;
async function historyDialog(id, p) {
  const all = await call('playerHistory', id, p.uuid); if (!all.length) return toast('There is no save to go back to yet.', true); let pick = null;
  const ok = h('button', { class: 'btn go', disabled: true, onclick: () => { close(); act(null, async () => { const r = await call('playerRestore', id, p.uuid, pick); toast(`${p.name} is back to ${new Date(pick).toLocaleTimeString()}.${r.left ? ' They can join again now.' : ''}`); }); } }, 'Go back to this'), list = h('div', { class: 'items' }, all.map((s) => h('button', { class: 'item pick', type: 'button', 'aria-pressed': 'false', onclick: (e) => { pick = s.at; for (const b of list.children) b.setAttribute('aria-pressed', String(b === e.currentTarget)); ok.disabled = false; } }, h('span', { class: 'grow' }, h('b', null, new Date(s.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' })), h('div', { class: 'faint' }, about(s))))));
  const close = dialog(h('h2', null, `Go back: ${p.name}`), h('p', { class: 'soft' }, p.online ? 'They are playing now, so they get sent out for a few seconds and can join again. The world itself does not change.' : 'Only this player changes. The world itself stays as it is.'), h('div', { class: 'picklist' }, list), h('p', { class: 'faint' }, 'What they have now is saved first, so you can undo this.'), h('div', { class: 'row' }, h('button', { class: 'btn', autofocus: true, onclick: () => close() }, 'Cancel'), ok));
}
/** Bedrock: one pack that the server itself sends to everyone while joining. */
function textureBox(id) {
  const now = h('div', { class: 'section' }), need = () => cur()?.startedAt && toast('Restart the server so friends get it.');
  const own = h('button', { class: 'btn', onclick: () => act(own, async () => { const r = await call('textureOwn', id); if (r) { toast(`Friends get ${r.title} when they join.`); need(); await draw(); } }) }, icon('upload-simple'), 'Pick a .mcpack file');
  const draw = async () => { const t = await call('texture', id); if (!t.kind) { now.replaceChildren(h('p', { class: 'soft' }, 'Friends get the pack while joining and see your textures on this server. Nobody has to install anything.')); return; }
    const must = h('input', { type: 'checkbox', checked: t.required, onchange: () => call('textureRequire', id, must.checked).then(() => { toast('Saved.'); need(); }).catch((e) => toast(e.message, true)) });
    now.replaceChildren(...[h('div', { class: 'item flat' }, h('span', { class: 'ph pic' }, icon('image', true)), h('div', { class: 'grow' }, h('b', null, t.title), h('div', { class: 'faint' }, [t.version, size(t.size)].filter(Boolean).join(', '))), h('button', { class: 'btn small bad', onclick: () => act(null, async () => { await call('textureClear', id); toast('No texture pack any more.'); need(); await draw(); }) }, 'Remove')),
      h('label', { class: 'check' }, must, h('span', null, h('b', null, 'Friends must accept it'), h('div', { class: 'faint' }, 'Off: they can say no and still play.'))),
      t.restart && h('div', { class: 'row' }, h('span', { class: 'tag grow' }, 'Restart the server to finish.'), h('button', { class: 'btn small', onclick: (e) => act(e.currentTarget, () => call('restart', id).then(draw)) }, 'Restart now'))].filter(Boolean)); };
  draw().catch((e) => now.replaceChildren(h('p', { class: 'tag' }, e.message)));
  return h('section', { class: 'glass box section' }, h('h2', null, 'Texture pack for everyone'), now, h('div', null, own));
}

// ---------- world, player menu, automation ----------
/** A row of choices that send a command at once. */
const choices = (list, press) => h('div', { class: 'row' }, list.map(([k, t, ic]) => h('button', { class: 'btn', onclick: (e) => press(k, e.currentTarget, t) }, ic && icon(ic), t)));
function land(body) {
  const id = app.id, s0 = cur(), needsOn = [], run = (action, a, said) => (btn) => act(btn, async () => { await call('control', id, action, a); toast(said); });
  const press = (action, key, extra) => (k, b, t) => run(action, { [key]: k, ...extra }, `${t}: done.`)(b);
  const live = h('section', { class: 'glass box section' }, h('h2', null, 'Right now'), h('div', { class: 'two' },
    h('div', { class: 'field' }, h('span', null, 'Time'), choices([['day', 'Day'], ['noon', 'Noon'], ['night', 'Night']], press('time', 'to'))),
    h('div', { class: 'field' }, h('span', null, 'Weather'), choices([['clear', 'Clear'], ['rain', 'Rain'], ['thunder', 'Storm']], press('weather', 'to')))),
    h('div', { class: 'field' }, h('span', null, 'Difficulty'), choices([['peaceful', 'Peaceful'], ['easy', 'Easy'], ['normal', 'Normal'], ['hard', 'Hard']], press('difficulty', 'to'))));
  const rule = (k, t, help) => h('div', { class: 'rule' }, h('div', { class: 'grow' }, h('b', null, t), h('div', { class: 'faint' }, help)), choices([['on', 'On'], ['off', 'Off']], (v, b) => run('rule', { rule: k, on: v === 'on' }, `${t}: ${v}.`)(b)));
  const rules = h('section', { class: 'glass box section' }, h('h2', null, 'Rules'), h('div', { class: 'rules' }, rule('keepInventory', 'Keep items when you die', 'Nobody loses their things.'), rule('time', 'Freeze the time', 'The sun stays where it is.'), rule('weather', 'Freeze the weather', 'It never changes by itself.'), rule('griefing', 'Stop monsters breaking blocks', 'Creepers no longer wreck builds.'), rule('hurt', 'Stop players hurting each other', 'Peace between friends.')));
  const say = h('input', { type: 'text', maxLength: 200, placeholder: 'Message to everyone playing', onkeydown: (e) => { if (e.key === 'Enter') send.click(); } }), shout = (big) => (e) => act(e.currentTarget, async () => { await call('control', id, 'say', { text: say.value, big }); say.value = ''; toast('Sent.'); }), send = h('button', { class: 'btn go', onclick: shout(false) }, icon('paper-plane-tilt', true), 'Send'), title = h('button', { class: 'btn', onclick: shout(true) }, 'Show it big');
  const seed = h('input', { type: 'text', maxLength: 100, placeholder: 'Seed, or leave empty for a random world' }), off = h('p', { class: 'tag', style: 'white-space:normal' }, 'Start the server to use these.'), stopFirst = h('p', { class: 'tag', style: 'white-space:normal' }, 'Stop the server to change its world.');
  const use = (folder) => (e) => act(e.currentTarget, async () => { const r = await call('worldPick', id, folder); if (r) toast(`Your world is in place${r.version ? ` (from Minecraft ${r.version})` : ''}. Press Start.`); });
  const mine = h('section', { class: 'glass box section' }, h('h2', null, 'Use a different world'), stopFirst, h('p', { class: 'soft' }, `Bring a world you already have${s0.bedrock ? '' : ', like one from single player'}, or grow a new one. The current world is backed up first.`),
    h('div', { class: 'row' }, h('button', { class: 'btn', onclick: use(false) }, icon('tray-arrow-down'), s0.bedrock ? 'World file (.mcworld, .zip)' : 'World file (.zip)'), h('button', { class: 'btn', onclick: use(true) }, icon('folder'), 'World folder')),
    h('div', { class: 'row' }, h('div', { class: 'grow' }, seed), h('button', { class: 'btn', onclick: () => ask('Grow a new world?', 'The current world is backed up, then removed. Everyone starts from nothing.', 'New world', async () => { await call('newWorld', id, seed.value); toast('Done. Press Start to grow it.'); }, true) }, icon('mountains'), 'New world')));
  const chat = h('section', { class: 'glass box section' }, h('h2', null, 'Talk to everyone'), h('div', { class: 'row' }, h('div', { class: 'grow' }, say), send, title));
  body.append(h('div', { class: 'stack' }, off, live, chat, rules, s0.bedrock && textureBox(id), mine));
  const draw = () => { const on = cur()?.status === 'running', idle = ['offline', 'crashed'].includes(cur()?.status); off.hidden = on; stopFirst.hidden = idle; for (const b of [live, rules, chat]) for (const x of b.querySelectorAll('button,input')) x.disabled = !on; for (const x of mine.querySelectorAll('button,input')) x.disabled = !idle; };
  draw(); const head = app.hooks.head; app.hooks.server = () => { head?.(); draw(); };
}
function playerMenu(name) {
  const id = app.id, s = cur(), others = s.players.map((p) => p.name).filter((n) => n !== name), item = h('input', { type: 'text', maxLength: 60, placeholder: 'Item, for example diamond', list: null }), many = h('input', { type: 'number', min: 1, max: 64, value: 1, style: 'width:88px', 'aria-label': 'How many' });
  const go = (action, a, said) => (e) => act(e?.currentTarget, async () => { await call('control', id, action, { name, ...a }); toast(said); });
  const to = others.length ? select(others.map((n) => [n, n]), others[0], () => {}) : null;
  const close = dialog(h('h2', null, name),
    h('div', { class: 'field' }, h('span', null, 'Game mode'), choices([['survival', 'Survival'], ['creative', 'Creative'], ['adventure', 'Adventure'], ...(s.bedrock ? [] : [['spectator', 'Spectator']])], (k, b, t) => act(b, async () => { await call('control', id, 'gamemode', { name, to: k }); toast(`${name} is in ${t.toLowerCase()} mode.`); }))),
    h('div', { class: 'field' }, h('span', null, 'Give'), h('div', { class: 'row left' }, h('div', { class: 'grow' }, item), many, h('button', { class: 'btn', onclick: (e) => go('give', { item: item.value, amount: many.value }, `Gave ${item.value || 'it'} to ${name}.`)(e) }, icon('gift'), 'Give'))),
    to && h('div', { class: 'field' }, h('span', null, 'Teleport to'), h('div', { class: 'row left' }, h('div', { class: 'grow' }, to), h('button', { class: 'btn', onclick: (e) => go('teleport', { target: to.value }, `Moved ${name} to ${to.value}.`)(e) }, 'Go'))),
    h('div', { class: 'row' }, h('button', { class: 'btn', onclick: go('heal', {}, `${name} is healed and fed.`) }, icon('heart', true), 'Heal and feed'), h('button', { class: 'btn', onclick: () => close() }, 'Close')));
}
async function automate(body) {
  const id = app.id, s = cur(), a = { restartAt: '', emptyStop: 0, withApp: false, tasks: [], ...s.auto }, up = await call('startup').catch(() => ({ can: false, on: false })); if (app.id !== id || app.tab !== 'automate') return;
  const save = (said) => call('setAuto', id, a).then(() => said && toast(said)).catch((e) => toast(e.message, true)), sw = (on, fn) => { const c = h('input', { type: 'checkbox', checked: on, onchange: () => fn(c.checked, c) }); return c; };
  const at = h('input', { type: 'time', value: a.restartAt || '05:00', disabled: !a.restartAt, 'aria-label': 'Restart time', style: 'max-width:150px', onchange: () => { a.restartAt = at.value; save(`Restarts every day at ${at.value}.`); } });
  const line = (c, t, help, extra) => h('div', { class: 'rule' }, h('label', { class: 'check grow' }, c, h('span', null, h('b', null, t), h('div', { class: 'faint' }, help))), extra);
  const tasks = h('div', { class: 'items' }), every = select([['10', 'Every 10 minutes'], ['30', 'Every 30 minutes'], ['60', 'Every hour'], ['180', 'Every 3 hours'], ['360', 'Every 6 hours']], '30', () => {}), what = h('input', { type: 'text', maxLength: 200, placeholder: 'say Remember to vote! (or any command)' });
  const drawTasks = () => Motion.fill(tasks, a.tasks.length ? a.tasks.map((t, i) => h('div', { class: 'item', 'data-k': `${t.every}|${t.run}` }, h('div', { class: 'grow' }, h('span', { class: 'mono' }, t.run), h('div', { class: 'faint' }, `Every ${t.every < 60 ? `${t.every} minutes` : t.every === 60 ? 'hour' : `${t.every / 60} hours`} while the server is on`)), h('button', { class: 'btn small bad', onclick: () => { a.tasks.splice(i, 1); drawTasks(); save('Removed.'); } }, 'Remove'))) : [h('div', { class: 'none' }, 'Nothing repeats yet.')]);
  const d = s.discord, hook = h('input', { type: 'password', autocomplete: 'off', placeholder: d ? 'Connected. Paste a new link to change it' : 'https://discord.com/api/webhooks/...', 'aria-label': 'Discord webhook link' }), joins = sw(!!d?.players, () => { if (cur().discord) call('setDiscord', id, '', joins.checked).then(() => toast('Saved.')).catch((e) => toast(e.message, true)); });
  const conn = h('button', { class: 'btn go', onclick: () => act(conn, async () => { await call('setDiscord', id, hook.value.trim(), joins.checked); toast('Connected. Look for a hello in your channel.'); reopen(); }) }, icon('discord-logo', true), d ? 'Change' : 'Connect'), reopen = () => { body.replaceChildren(); automate(body); };
  body.append(h('div', { class: 'stack' },
    h('section', { class: 'glass box section' }, h('h2', null, 'On and off'), h('div', { class: 'rules' },
      line(sw(!!a.restartAt, (on) => { a.restartAt = on ? at.value : ''; at.disabled = !on; save(on ? `Restarts every day at ${at.value}.` : 'No daily restart.'); }), 'Restart every day', 'Keeps long-running servers quick. Players get a warning first.', at),
      line(sw(!!a.emptyStop, (on) => { a.emptyStop = on ? 30 : 0; save(on ? 'Stops after 30 minutes with nobody playing.' : 'Stays on when empty.'); }), 'Stop when nobody plays for 30 minutes', 'Saves power. Friends cannot join until you start it again.'),
      line(sw(a.withApp, (on) => { a.withApp = on; save(on ? 'Starts together with BlockDeck.' : 'Starts only when you press Start.'); }), 'Start this server when BlockDeck opens', 'No need to press Start.'),
      line(sw(up.on, (on, c) => call('setStartup', on).then(() => toast(on ? 'BlockDeck opens with Windows, next to the clock.' : 'BlockDeck no longer opens with Windows.')).catch((e) => { c.checked = !on; toast(e.message, true); })), 'Open BlockDeck when Windows starts', 'For all servers. Together with the switch above, your server is on whenever this PC is.'))),
    h('section', { class: 'glass box section' }, h('h2', null, 'Repeat a message or command'), h('div', { class: 'row' }, h('div', { class: 'grow' }, what), h('div', { style: 'width:190px' }, every), h('button', { class: 'btn', onclick: () => { const r = what.value.trim(); if (!r) return toast('Type a message or command first.', true); a.tasks.push({ every: +every.value, run: r.replace(/^\//, '') }); what.value = ''; drawTasks(); save('Added.'); } }, icon('plus'), 'Add')), tasks),
    h('section', { class: 'glass box section' }, h('div', { class: 'row' }, icon('discord-logo', true), h('h2', { class: 'grow' }, 'Discord'), d && h('span', { class: 'state running' }, 'Connected')), h('p', { class: 'soft' }, 'Tell your Discord channel when the server goes on or off, with the address to join.'), h('p', { class: 'faint' }, 'In Discord: channel settings, Integrations, Webhooks, New Webhook, Copy Webhook URL. ', link('https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks', 'Show me how'), '. Treat that link like a password.'),
      h('div', { class: 'row' }, h('div', { class: 'grow' }, hook), conn, d && h('button', { class: 'btn bad', onclick: () => act(null, async () => { await call('setDiscord', id, null); toast('Discord is disconnected.'); reopen(); }) }, 'Disconnect')), h('label', { class: 'check' }, joins, h('span', null, 'Also say when someone joins or leaves')))));
  drawTasks();
}
function iconBox(id) {
  const pic = h('img', { alt: '', width: 64, height: 64, class: 'srvicon' }), show = () => call('icon', id).then((u) => { pic.src = u || skin(id).iso; pic.style.opacity = u ? 1 : .45; }).catch(() => {});
  const block = async () => { const c = h('canvas', { width: 64, height: 64 }), im = new Image(); im.src = skin(id).iso; await im.decode(); const g = c.getContext('2d'); g.drawImage(im, 1, 0, 62, 64); await call('iconSet', id, c.toDataURL()); }; const said = () => { show(); toast(cur().startedAt ? 'Saved. Restart the server to show it.' : 'Saved.'); }; show();
  return h('section', { class: 'glass box section' }, h('h2', null, 'Picture in the server list'), h('div', { class: 'row' }, pic, h('div', { class: 'grow soft' }, 'Friends see this next to the server name in Minecraft.'), h('button', { class: 'btn', onclick: (e) => act(e.currentTarget, async () => { if (await call('iconPick', id)) said(); }) }, icon('image'), 'Pick a picture'), h('button', { class: 'btn', onclick: (e) => act(e.currentTarget, async () => { await block(); said(); }) }, icon('cube'), 'Use my block')));
}
async function importDialog() {
  const p = await call('importPick'); if (!p) return; if (p.kind === 'world') return toast('That is a world, not a whole server. Make a server first, then add it on its World tab.', true);
  const m = app.machine, o = { type: p.type || 'paper', version: p.version || '', memoryMb: Math.min(4096, m.maxServerMb), cores: Math.min(4, m.cores), eula: false }, ver = h('select', { onchange: () => { o.version = ver.value; } }), other = p.kind === 'other';
  const type = other && select(Object.entries(app.types).map(([k, t]) => [k, t.name]), o.type, async (v) => { o.type = v; await fillVersions(ver, v, o.version); o.version = ver.value; }); if (other) fillVersions(ver, o.type).then(() => (o.version = ver.value));
  const box = h('input', { type: 'checkbox', onchange: () => { o.eula = box.checked; ok.disabled = !o.eula; } }), ok = h('button', { class: 'btn go', disabled: true, onclick: () => { close(); act(null, async () => { const v = await call('importServer', p.file, o); app.servers.set(v.id, v); go('server', v.id, 'console'); }); } }, 'Bring it in');
  const close = dialog(h('h2', null, `Bring in ${p.name}`), h('p', { class: 'soft' }, other ? 'Pick the same type and version this server ran before.' : `${app.types[p.type].name} ${p.version}, with its world, mods and settings.`), other && h('div', { class: 'two' }, field('Type', type), field('Minecraft version', ver)), h('p', { class: 'faint' }, 'Mods are programs. Only bring in servers from people you trust.'), h('label', { class: 'check' }, box, h('span', null, 'I have read and accept the ', link('https://aka.ms/MinecraftEULA', 'Minecraft EULA'))), h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), ok));
}
function updateDialog() {
  const n = app.newer, on = [...app.servers.values()].some((s) => s.startedAt), bar = h('div', { class: 'bar', hidden: true, style: 'width:100%' }, h('i')), go2 = h('button', { class: 'btn go', onclick: async () => { go2.disabled = true; bar.hidden = false; app.hooks.newer = (p) => { bar.firstChild.style.width = `${(p || 0) * 100}%`; }; try { await call('updateNow'); } catch (e) { $('dialog').close(); toast(e.message, true); } } }, 'Update now');
  const lines = n.notes.replace(/\*\*/g, '').split('\n').filter((l) => l.trim()).slice(0, 14).map((l) => h('p', { class: /^- /.test(l) ? 'soft' : '' }, l.replace(/^- /, '• ')));
  const close = dialog(h('h2', null, `BlockDeck ${n.version}`), h('div', { class: 'notes' }, lines), on && h('p', { class: 'tag', style: 'white-space:normal' }, 'Your running servers stop first, with the world saved.'), h('p', { class: 'faint' }, `You have ${app.version}. Servers and worlds stay. The installer opens when the download is done.`), bar, h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => close() }, 'Later'), go2));
}

// ---------- events ----------
window.deck.on((name, a, b) => {
  if (name === 'server') { app.servers.set(a.id, a); side(); if (app.id === a.id) scene(); if (app.id === a.id && app.page === 'server') (app.hooks.server || app.hooks.head)?.(); }
  else if (name === 'removed') { app.servers.delete(a); app.net.delete(a); if (app.id === a) { app.id = null; go('home'); } else side(); }
  else if (name === 'log') app.hooks.log?.(a, b); else if (name === 'stats') app.hooks.stats?.(a, b);
  else if (name === 'tunnel' || name === 'network') { if (a) app.tunnel = a; if (app.page === 'server') (app.hooks.tunnel || (() => network(app.id).then(() => app.hooks.head?.()).catch(() => {})))(); }
  else if (name === 'newer') { app.newer = a; side(); } else if (name === 'newerPct') app.hooks.newer?.(a);
  else if (name === 'quitting') dialog(h('h2', null, 'Saving and stopping your servers'), h('div', { class: 'bar wait' }, h('i')));
});
let ok = false; try { ok = World.init($('world')); } catch (e) { console.warn(e.message); } World.ok = ok; if (!ok) $('world').hidden = true;
$('main').addEventListener('scroll', () => $('main').classList.toggle('moved', $('main').scrollTop > 60), { passive: true });
for (const [e, idle] of [['blur', true], ['focus', false]]) window.addEventListener(e, () => document.body.classList.toggle('idle', idle));
window.addEventListener('dragover', (e) => e.preventDefault()); window.addEventListener('drop', (e) => e.preventDefault());
call('boot').then((b) => { Object.assign(app, { newer: b.newer, version: b.version, machine: b.machine, types: b.types, tunnel: b.tunnel });
  const kept = localStorage.getItem('glass'); effects(kept ? kept === '1' : b.gpu !== false && World.ok); for (const s of b.servers) app.servers.set(s.id, s); render(); }).catch((e) => toast(e.message, true));
