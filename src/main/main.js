'use strict';
const { app, BrowserWindow, ipcMain, shell, dialog, Tray, Menu, nativeImage, powerSaveBlocker, clipboard } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const paths = require('./paths');

paths.ensure();
app.setPath('userData', paths.app);
if (!app.requestSingleInstanceLock()) app.exit(0);

const versions = require('./versions');
const files = require('./files');
const upnp = require('./upnp');
const procstats = require('./procstats');
const { getJson } = require('./net');
const { Servers, machine, isBedrock } = require('./servers');
const bedrock = require('./bedrock');
const { Mods } = require('./mods');
const { Backups } = require('./backups');
const { Tunnel } = require('./tunnel');
const { Crossplay } = require('./crossplay');
const packsApi = require('./packs');
const { Move } = require('./move');
const { Automation, tidy } = require('./automation');
const controls = require('./controls');
const discord = require('./discord');
const updates = require('./updates');
const { PlayerSaves } = require('./playersaves');
const { Texture, PORT: PACK_PORT } = require('./texture');
const { TextureList } = require('./texturelist');
const { ModTextures } = require('./modtextures');
const { Sender } = require('./sender');

const servers = new Servers();
servers.load();
const mods = new Mods(servers), backups = new Backups(servers), tunnel = new Tunnel(servers), crossplay = new Crossplay(servers, mods);
const texture = new Texture(servers), textures = new TextureList(servers, texture), modTextures = new ModTextures(servers, mods, texture, textures);
const packs = new packsApi.Packs(servers, mods, textures), move = new Move(servers, backups), automation = new Automation(servers), saves = new PlayerSaves(servers, backups);
servers.taken = [PACK_PORT]; servers.javaExtra = (s) => saves.prepare(s); backups.onPack = (s, on) => saves.pause(s, on); saves.start();
let lan = null; const lanSoon = () => upnp.lanIp().then((ip) => { lan = ip; });
// Friends anywhere download packs from this PC through Cloudflare, or through playit.gg where that already works. Without either, only people on the same Wi-Fi can.
const sender = new Sender(process.env.BLOCKDECK_SENDER ? JSON.parse(process.env.BLOCKDECK_SENDER) : null); let senderBad = null;
texture.reach = () => { const p = texture.port, t = p && tunnel.addressFor(p); return !p ? null : t ? `http://${t}` : sender.url || (senderBad && lan ? `http://${lan}:${p}` : null); };
/** Before a start: collect what the mods need, and make sure friends can download it. */
async function readyPacks(s) {
  const id = s.cfg.id; await modTextures.build(id).catch((e) => servers.note(s, `Textures from your mods: ${e.message}`, 'warn')); const t = texture.given(s); if (!t) return;
  if (t.kind === 'own') { await lanSoon(); const port = await texture.listen(); if (tunnel.secret()) await tunnel.refresh().catch(() => {}); if (!tunnel.addressFor(port)) await sender.open(port, (x) => servers.note(s, x)).then(() => { senderBad = null; }, (e) => { senderBad = e.message; servers.note(s, `Friends outside your home cannot download the textures right now: ${e.message}. Restart the server to try again.`, 'warn'); }); }
  texture.apply(s);
}
sender.lost = () => { for (const s of servers.map.values()) if (s.proc && texture.given(s)?.kind === 'own') { servers.note(s, 'The address for the textures was lost. Restart the server so new friends can download them.', 'warn'); servers.changed(s); } };
/** Fetch the start of the pack the way a friend would, and say in the console whether it works. */
async function checkPack(s) {
  const t = texture.given(s), url = t?.kind === 'own' && texture.link(t), proc = s.proc; if (!url || senderBad) return;
  for (let n = 0; n < 8 && s.proc === proc; n++) { await new Promise((r) => setTimeout(r, n ? 10e3 : 5e3)); const ok = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(8000) }).then((r) => r.ok, () => false); if (s.proc !== proc) return; if (ok) { servers.note(s, `Everyone who joins downloads ${t.mods ? 'the textures of ' : ''}${t.title} (${(t.size / 1048576).toFixed(1)} MB).`); return; } }
  if (s.proc === proc) servers.note(s, 'The textures cannot be downloaded from the internet yet. Restart the server to try again.', 'warn');
}
servers.fillIn = async (s, onProgress) => { if (s.cfg.pack && !s.cfg.pack.done) await packs.unpack(s, onProgress); if (s.cfg.from) await move.unpack(s, onProgress); };
servers.envFor = async (s) => {
  if (isBedrock(s)) { if (s.cfg.texture) texture.apply(s); } else await readyPacks(s);
  s.textureStarted = texture.stamp(s);
  await crossplay.freshen(s);
  const c = s.cfg.crossplay;
  // The token can change on playit.gg, so ask again; if playit.gg is unreachable the last one still works.
  if (c && tunnel.secret()) { const token = await tunnel.geyserToken(c.port).catch(() => c.token); if (token !== c.token) servers.setExtra(s.cfg.id, { crossplay: { ...c, token } }); }
  return crossplay.env(s);
};
const changeVersion = require('./upgrade')({ servers, mods, backups, crossplay, textures });

let newer = null; const HIDDEN = process.argv.includes('--hidden');
let win = null, tray = null, quitting = false, awake = null, publicIp = null;
const ICON = path.join(__dirname, '..', '..', 'build', 'icon.png');
const PAGE = path.join(__dirname, '..', 'ui', 'index.html');
const send = (...a) => { if (win && !win.isDestroyed()) win.webContents.send('event', ...a); };
const trash = (p) => shell.trashItem(p);

// Links the page may open in the real browser.
const LINK_HOSTS = new Set(['aka.ms', 'go.microsoft.com', 'www.minecraft.net', 'support.discord.com', 'prismlauncher.org', 'playit.gg', 'modrinth.com', 'www.cloudflare.com']);
function openLink(url) { const u = new URL(url); if (u.protocol === 'https:' && LINK_HOSTS.has(u.hostname)) return shell.openExternal(u.href); }

function keepAwake() {
  const on = servers.anyBusy().length > 0;
  if (on && awake === null) awake = powerSaveBlocker.start('prevent-app-suspension');
  if (!on && awake !== null) { powerSaveBlocker.stop(awake); awake = null; }
}
servers.on('server', (v) => { send('server', v); keepAwake(); });
servers.on('log', (id, lines) => send('log', id, lines));
servers.on('stats', (id, p) => send('stats', id, p));
servers.on('removed', (id) => send('removed', id));
tunnel.on('change', (s) => send('tunnel', s));
const addressOf = (s) => tunnel.addressFor(servers.readPort(s), isBedrock(s)) || null;
const telling = new Set();
const tell = (s, what, x) => { const p = discord.tell(s, what, x).catch((e) => servers.note(s, `Discord: ${e.message}`, 'warn')).finally(() => telling.delete(p)); telling.add(p); };
servers.on('ready', (s) => { tell(s, 'ready', { address: addressOf(s) }); checkPack(s).catch(() => {}); });
servers.on('stopped', (s) => tell(s, s.status === 'crashed' ? 'crashed' : 'stopped'));
servers.on('player', (s, who, here) => tell(s, here ? 'join' : 'leave', { who, count: s.players.size }));
async function lookForUpdate() { newer = await updates.look(app.getVersion()).catch(() => null); if (newer) send('newer', { version: newer.version, notes: newer.notes }); }
servers.on('started', (s) => {
  if (s.cfg.tunnel || (texture.port && tunnel.addressFor(texture.port) && texture.given(s)?.kind === 'own')) tunnel.run().catch(() => {});
  if (s.cfg.upnp) upnp.map(servers.readPort(s), isBedrock(s)).then(() => send('network')).catch((e) => servers.note(s, `Port forwarding: ${e.message}`, 'warn'));
});
servers.on('stopped', (s) => {
  if (s.cfg.upnp) upnp.unmap(servers.readPort(s));
  const on = servers.anyBusy(), packs = on.some((x) => texture.given(x)?.kind === 'own'); if (!packs) sender.stop(); if (!packs && !on.some((x) => x.cfg.tunnel)) tunnel.stop();
});

const api = {
  boot: () => ({ servers: servers.list(), machine: machine(), types: versions.TYPES, tunnel: tunnel.state, base: paths.base, version: app.getVersion(), newer: newer && { version: newer.version, notes: newer.notes }, gpu: !/software|disabled/.test(app.getGPUFeatureStatus().gpu_compositing || '') }),
  machine,
  versions: (type) => versions.list(type), versionNote: (type, v) => versions.note(type, v),
  create: (o) => servers.create(o),
  install: (id, change) => servers.install(id, change),
  /** Bring a Bedrock server up to the version players' phones already have, and put it back the way it was. */
  updateBedrock: async (id) => {
    const s = servers.get(id), was = !!s.proc, version = s.update;
    if (!version) return;
    await servers.stop(id);
    await backups.create(id, 'before-version-change');
    await servers.install(id, { type: 'bedrock', version });
    if (was) await servers.start(id);
  },
  people: (id) => bedrock.people(servers.get(id)),
  invite: (id, name, on) => { const s = servers.get(id); bedrock.invite(s, String(name).trim().slice(0, 40), on); if (s.proc) servers.command(id, 'allowlist reload'); },
  setAdmin: (id, xuid, on) => { const s = servers.get(id); bedrock.setAdmin(s, String(xuid), on); if (s.proc) servers.command(id, 'permission reload'); },
  changeVersion, hideUpdate: (id) => servers.hideUpdate(id),
  versionPlan: async (id, change) => { const p = await mods.plan(id, change.type, change.version, servers.get(id).cfg.crossplay?.files); return { ready: p.ready.map((m) => m.name), missing: p.missing.map((m) => m.name), unknown: p.unknown.map((m) => m.name) }; },
  crossplay: (id) => crossplay.state(id), crossplayOn: (id) => crossplay.enable(id), crossplayOff: (id) => crossplay.disable(id, trash), crossplayOpen: (id) => tunnel.open(id, true),
  start: (id) => servers.start(id), stop: (id) => servers.stop(id), restart: (id) => servers.restart(id), kill: (id) => servers.kill(id),
  killLeftover: (id) => servers.killLeftover(id),
  command: (id, c) => servers.command(id, c),
  log: (id) => servers.get(id).log, stats: (id) => servers.get(id).stats,
  useFreePort: async (id) => { const p = await servers.freePort(isBedrock(servers.get(id))); servers.update(id, { properties: { 'server-port': p } }); return p; },
  acceptEula: (id) => servers.acceptEula(id),
  props: (id) => servers.readProps(id),
  update: (id, c) => servers.update(id, c),
  remove: (id) => servers.remove(id, trash),

  modNames: async (id) => { const before = mods.list(id).filter((x) => x.projectId).length; await mods.identify(id); return mods.list(id).filter((x) => x.projectId).length > before; },
  mods: (id) => mods.list(id), modSearch: (id, q, o) => mods.search(id, q, o), modInstall: (id, p) => mods.install(id, p),
  modToggle: (id, f, on) => mods.toggle(id, f, on), modRemove: (id, f) => mods.remove(id, f, trash),
  modUpdates: (id) => mods.updates(id), modAdd: (id, list) => mods.addLocal(id, list),
  modPick: async (id) => {
    const r = await dialog.showOpenDialog(win, { title: 'Add .jar files', filters: [{ name: 'Mods and plugins', extensions: ['jar'] }], properties: ['openFile', 'multiSelections'] });
    return r.canceled ? [] : mods.addLocal(id, r.filePaths);
  },

  playerSaves: (id) => saves.list(id), playerHistory: (id, u) => saves.history(id, u), playerRestore: (id, u, at) => saves.restore(id, u, at), playerSavesOn: (id, on) => servers.setExtra(id, { playerSaves: !!on }),
  texture: async (id) => {
    const s = servers.get(id); await modTextures.build(id).catch(() => {}); const t = texture.given(s), own = t?.kind === 'own';
    return { ...texture.state(id), from: modTextures.list(id), offered: s.cfg.texture?.title || null, road: !own ? null : texture.port && tunnel.addressFor(texture.port) ? 'playit' : 'cloudflare', problem: own && s.proc ? senderBad : null };
  },
  modTexture: async (id, file, on) => { await modTextures.choose(id, file, on); texture.apply(servers.get(id)); },
  texList: (id) => textures.list(id), texSearch: (id, q, o) => textures.search(id, q, o), texAdd: (id, p) => textures.add(id, p), texDrop: (id, f) => textures.addFiles(id, f), texLink: (id, u) => textures.addLink(id, u), texToggle: (id, f, on) => textures.toggle(id, f, on), texUp: (id, f) => textures.up(id, f), texRemove: (id, f) => textures.remove(id, f, trash), texUpdates: (id) => textures.updates(id),
  texOffer: async (id, f) => { if (!f) return texture.clear(id); textures.offer(id, f); await lanSoon(); await texture.listen(); return texture.apply(servers.get(id)); },
  texPick: async (id) => { const r = await dialog.showOpenDialog(win, { title: 'Add texture packs', filters: [{ name: 'Texture packs', extensions: ['zip'] }], properties: ['openFile', 'multiSelections'] }); return r.canceled ? [] : textures.addFiles(id, r.filePaths); },
  textureRequire: (id, on) => texture.require(id, on), textureClear: (id) => texture.clear(id),
  textureOwn: async (id) => { const r = await dialog.showOpenDialog(win, { title: 'Pick a texture pack', filters: [{ name: 'Bedrock texture pack', extensions: ['mcpack', 'zip'] }], properties: ['openFile'] }); return r.canceled ? null : texture.own(id, r.filePaths[0]); },
  packSearch: (q, o) => packsApi.search(q, o), packReleases: (id) => packsApi.releases(id), packCreate: (o) => packs.create(o),
  friendInfo: async (id) => { const f = await packs.forFriends(id); return { mods: [...f.link, ...f.own].map((m) => m.name), own: f.own.map((m) => m.name), skip: f.skip, textures: textures.forFriends(id).titles, pack: servers.get(id).cfg.pack || null }; },
  friendPack: async (id, plain) => {
    const s = servers.get(id), safe = s.cfg.name.replace(/[<>:"/\\|?*]+/g, ' ').trim() || 'server';
    const r = await dialog.showSaveDialog(win, { title: 'Save the friend pack', defaultPath: path.join(app.getPath('downloads'), plain ? `${safe} for friends.zip` : `${safe}.mrpack`), filters: [plain ? { name: 'Zip file', extensions: ['zip'] } : { name: 'Modrinth pack', extensions: ['mrpack'] }] });
    if (r.canceled) return null;
    const p = await packs.friendPack(id, addressOf(s), plain); require('fs').writeFileSync(r.filePath, p.data); shell.showItemInFolder(r.filePath); return { mods: p.names.length, textures: p.textures.length, address: !!addressOf(s) };
  },
  exportServer: async (id) => {
    const s = servers.get(id), r = await dialog.showSaveDialog(win, { title: 'Save this server as one file', defaultPath: path.join(app.getPath('downloads'), `${s.cfg.id} server.zip`), filters: [{ name: 'Server file', extensions: ['zip'] }] });
    if (r.canceled) return false; await move.export(id, r.filePath); shell.showItemInFolder(r.filePath); return true;
  },
  importPick: async () => { const r = await dialog.showOpenDialog(win, { title: 'Pick a server file', filters: [{ name: 'Server file', extensions: ['zip'] }], properties: ['openFile'] }); return r.canceled ? null : { file: r.filePaths[0], ...(await move.inspect(r.filePaths[0])) }; },
  importServer: (file, o) => move.import(file, o),
  worldPick: async (id, folder) => { const r = await dialog.showOpenDialog(win, folder ? { title: 'Pick a world folder', properties: ['openDirectory'], defaultPath: path.join(app.getPath('appData'), '.minecraft', 'saves') } : { title: 'Pick a world file', filters: [{ name: 'World', extensions: ['zip', 'mcworld'] }], properties: ['openFile'] }); return r.canceled ? null : move.useWorld(id, r.filePaths[0]); },
  newWorld: (id, seed) => move.newWorld(id, seed),
  control: (id, action, a) => { for (const c of controls.commands(servers.get(id).cfg, action, a)) servers.command(id, c); },
  lag: async (id) => { const p = controls.lagProbe(servers.get(id).cfg); return p ? servers.ask(id, p) : false; },
  setAuto: (id, a) => servers.setExtra(id, { auto: tidy(a) }),
  startup: () => ({ can: app.isPackaged, on: app.isPackaged && app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin }),
  setStartup: (on) => { if (!app.isPackaged) throw new Error('This works in the installed app only.'); app.setLoginItemSettings({ openAtLogin: !!on, args: ['--hidden'] }); },
  setDiscord: async (id, url, players) => { const s = servers.get(id); if (url === null) return servers.setExtra(id, { discord: null }); const u = url ? discord.check(url) : s.cfg.discord?.url; if (!u) throw new Error('Paste the webhook link first.'); if (url) await discord.send(u, `👋 BlockDeck will post here about **${discord.plain(s.cfg.name)}**`); servers.setExtra(id, { discord: { url: u, players: !!players } }); },
  icon: (id) => { const f = path.join(servers.get(id).dir, 'server-icon.png'); return require('fs').existsSync(f) ? `data:image/png;base64,${require('fs').readFileSync(f).toString('base64')}` : null; },
  iconPick: async (id) => { const r = await dialog.showOpenDialog(win, { title: 'Pick a picture', filters: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg'] }], properties: ['openFile'] }); return r.canceled ? false : saveIcon(id, nativeImage.createFromPath(r.filePaths[0])); },
  iconSet: (id, data) => saveIcon(id, nativeImage.createFromDataURL(String(data))),
  updateNow: async () => { if (!newer) return; const f = await updates.fetchInstaller(newer, (p) => send('newerPct', p)); await stopAll(); const bad = await shell.openPath(f); if (bad) throw new Error(bad); quitting = true; app.quit(); },

  backups: (id) => backups.list(id), backupNow: (id) => backups.create(id), backupRestore: (id, f) => backups.restore(id, f),
  backupRemove: (id, f) => trash(backups.file(id, f)), backupFolder: (id) => shell.openPath(backups.dir(id)).then(() => {}),

  files: (id, rel) => files.list(servers.get(id).dir, rel), fileRead: (id, rel) => files.read(servers.get(id).dir, rel),
  fileWrite: (id, rel, t) => files.write(servers.get(id).dir, rel, t),
  openFolder: (id, rel) => shell.openPath(paths.inside(servers.get(id).dir, rel)).then(() => {}),

  network: async (id) => {
    const s = servers.get(id), port = servers.readPort(s);
    if (s.cfg.upnp && !publicIp) publicIp = (await getJson('https://api.ipify.org?format=json').catch(() => null))?.ip || null;
    return { port, lan: await upnp.lanIp(), upnpOpen: upnp.openPorts().includes(port), upnpWanted: !!s.cfg.upnp, publicIp, tunnelAddress: tunnel.addressFor(port, isBedrock(s)), crossAddress: s.cfg.crossplay ? tunnel.addressFor(s.cfg.crossplay.port, true) : null, tunnel: tunnel.state };
  },
  tunnelConnect: () => tunnel.connect((u) => shell.openExternal(u)),
  tunnelCancel: () => tunnel.cancel(), tunnelOpen: (id) => tunnel.open(id), tunnelUnlink: () => tunnel.unlink(),
  tunnelOff: (id) => { servers.setExtra(id, { tunnel: false }); if (!servers.list().some((s) => s.tunnel)) tunnel.stop(); },
  upnpOn: async (id) => {
    const s = servers.get(id), port = servers.readPort(s);
    // Look before changing anything on the router.
    const gw = await upnp.findGateway(), ip = gw && (await upnp.externalIp(gw).catch(() => null));
    publicIp = (await getJson('https://api.ipify.org?format=json').catch(() => null))?.ip || ip;
    if (ip && (upnp.isPrivate(ip) || ip !== publicIp)) throw Object.assign(new Error('Your internet provider shares one address between many homes (CGNAT), so port forwarding cannot work here. Use playit.gg instead.'), { code: 'CGNAT' });
    const r = await upnp.map(port, isBedrock(s));
    // A Bedrock server has to tell players its public address itself.
    if (isBedrock(s)) servers.writeProps(s, { 'server-public-ip': publicIp || '' });
    servers.setExtra(id, { upnp: true });
    if (!s.proc) await upnp.unmap(port);
    return { publicIp, router: r.router };
  },
  upnpOff: async (id) => { const s = servers.get(id); servers.setExtra(id, { upnp: false }); if (isBedrock(s)) servers.writeProps(s, { 'server-public-ip': '' }); await upnp.unmap(servers.readPort(s)); },
  // Ask an outside service whether it can see the server, which is the only honest test.
  checkOnline: async (address, isB) => {
    if (!/^[A-Za-z0-9.\-]+(:\d{1,5})?$/.test(address)) throw new Error('That address does not look right.');
    if (isB) {
      // Ask through the public address, the same first step a phone takes.
      const host = address.includes(':') ? address : `${address}:19132`;
      for (const scheme of ['https', 'http']) {
        const r = await getJson(`${scheme}://${host}/v1/join`, { timeout: 9000 }).catch(() => null);
        if (r?.version) return { online: true, version: `Bedrock ${r.version}`, players: r.players ?? null };
      }
      return { online: false };
    }
    const r = await getJson(`https://api.mcsrvstat.us/3/${address}`);
    return { online: !!r.online, version: r.version || null, players: r.players?.online ?? null };
  },
  copy: (t) => clipboard.writeText(String(t)),
  link: (u) => openLink(u),
};

/** Minecraft wants exactly 64 by 64. Cut the middle square out of whatever was picked. */
function saveIcon(id, img) {
  const { width: w, height: h } = img.getSize(); if (!w || !h) throw new Error('That picture could not be opened. Try a .png or .jpg.');
  const k = Math.min(w, h), out = img.crop({ x: Math.floor((w - k) / 2), y: Math.floor((h - k) / 2), width: k, height: k }).resize({ width: 64, height: 64, quality: 'best' });
  require('fs').writeFileSync(path.join(servers.get(id).dir, 'server-icon.png'), out.toPNG()); return true;
}

ipcMain.handle('api', async (e, method, args) => {
  if (e.senderFrame?.url.split(/[?#]/)[0] !== pathToFileURL(PAGE).href) return { ok: false, error: 'Not allowed.' };
  if (!Object.hasOwn(api, method)) return { ok: false, error: 'Unknown request.' };
  try { return { ok: true, value: await api[method](...args) }; }
  catch (err) { if (!err.code && process.env.BLOCKDECK_DEBUG) console.error(err); return { ok: false, error: err.message, code: err.code }; }
});

function createWindow() {
  win = new BrowserWindow({
    width: 1380, height: 860, minWidth: 940, minHeight: 620, show: false, backgroundColor: '#0b0e18', icon: ICON, title: 'BlockDeck',
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: '#f6f3ec', height: 40 },
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.removeMenu();
  win.loadFile(PAGE);
  win.once('ready-to-show', () => { if (!HIDDEN) win.show(); });
  win.webContents.setWindowOpenHandler(({ url }) => { try { openLink(url); } catch { /* not a link */ } return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    if (quitting) return;
    const busy = servers.anyBusy();
    if (!busy.length) { quitting = true; return; }
    e.preventDefault();
    const names = busy.map((s) => s.cfg.name).join(', ');
    const pick = dialog.showMessageBoxSync(win, { type: 'question', title: 'BlockDeck', message: `${names} ${busy.length > 1 ? 'are' : 'is'} still on`, detail: 'Friends can only play while the server is on. It can keep running in the background, next to the clock.', buttons: ['Keep running in background', 'Stop and quit', 'Cancel'], defaultId: 0, cancelId: 2, noLink: true });
    if (pick === 0) win.hide(); else if (pick === 1) shutdown();
  });
}
async function shutdown() {
  if (quitting) return;
  quitting = true; await stopAll(); app.quit();
}
async function stopAll() {
  send('quitting');
  await Promise.race([Promise.all(servers.anyBusy().map((s) => servers.stop(s.cfg.id))), new Promise((r) => setTimeout(r, 60e3))]);
  await Promise.all(upnp.openPorts().map((p) => upnp.unmap(p)));
  texture.close();
  await Promise.race([Promise.allSettled([...telling]), new Promise((r) => setTimeout(r, 4000))]); // let "server is off" reach Discord
  tunnel.stop(); sender.stop(); procstats.stop();
}
const show = () => { if (!win || win.isDestroyed()) createWindow(); else { win.show(); if (win.isMinimized()) win.restore(); win.focus(); } };

app.on('second-instance', show);
app.on('window-all-closed', () => { tunnel.stop(); sender.stop(); procstats.stop(); app.quit(); });
app.whenReady().then(() => {
  app.setAppUserModelId('app.blockdeck.desktop');
  createWindow();
  lanSoon().then(() => texture.listen()); automation.start(); automation.withApp(); lookForUpdate(); setInterval(lookForUpdate, 12 * 3600e3);
  servers.checkUpdates(); setInterval(() => servers.checkUpdates(), 6 * 3600e3);
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip('BlockDeck');
  tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open BlockDeck', click: show }, { type: 'separator' }, { label: 'Stop servers and quit', click: shutdown }]));
  tray.on('click', show);
});
