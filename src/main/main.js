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

const servers = new Servers();
servers.load();
const mods = new Mods(servers), backups = new Backups(servers), tunnel = new Tunnel(servers), crossplay = new Crossplay(servers, mods);
servers.envFor = async (s) => {
  await crossplay.freshen(s);
  const c = s.cfg.crossplay;
  // The token can change on playit.gg, so ask again; if playit.gg is unreachable the last one still works.
  if (c && tunnel.secret()) { const token = await tunnel.geyserToken(c.port).catch(() => c.token); if (token !== c.token) servers.setExtra(s.cfg.id, { crossplay: { ...c, token } }); }
  return crossplay.env(s);
};
const changeVersion = require('./upgrade')({ servers, mods, backups, crossplay });

let win = null, tray = null, quitting = false, awake = null, publicIp = null;
const ICON = path.join(__dirname, '..', '..', 'build', 'icon.png');
const PAGE = path.join(__dirname, '..', 'ui', 'index.html');
const send = (...a) => { if (win && !win.isDestroyed()) win.webContents.send('event', ...a); };
const trash = (p) => shell.trashItem(p);

// Links the page may open in the real browser.
const LINK_HOSTS = new Set(['aka.ms', 'go.microsoft.com', 'www.minecraft.net', 'playit.gg', 'modrinth.com']);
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
servers.on('started', (s) => {
  if (s.cfg.tunnel) tunnel.run().catch(() => {});
  if (s.cfg.upnp) upnp.map(servers.readPort(s), isBedrock(s)).then(() => send('network')).catch((e) => servers.note(s, `Port forwarding: ${e.message}`, 'warn'));
});
servers.on('stopped', (s) => {
  if (s.cfg.upnp) upnp.unmap(servers.readPort(s));
  if (!servers.list().some((x) => x.tunnel && ['starting', 'running', 'stopping'].includes(x.status))) tunnel.stop();
});

const api = {
  boot: () => ({ servers: servers.list(), machine: machine(), types: versions.TYPES, tunnel: tunnel.state, base: paths.base, gpu: !/software|disabled/.test(app.getGPUFeatureStatus().gpu_compositing || '') }),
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

  mods: (id) => mods.list(id), modSearch: (id, q, o) => mods.search(id, q, o), modInstall: (id, p) => mods.install(id, p),
  modToggle: (id, f, on) => mods.toggle(id, f, on), modRemove: (id, f) => mods.remove(id, f, trash),
  modUpdates: (id) => mods.updates(id), modAdd: (id, list) => mods.addLocal(id, list),
  modPick: async (id) => {
    const r = await dialog.showOpenDialog(win, { title: 'Add .jar files', filters: [{ name: 'Mods and plugins', extensions: ['jar'] }], properties: ['openFile', 'multiSelections'] });
    return r.canceled ? [] : mods.addLocal(id, r.filePaths);
  },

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

ipcMain.handle('api', async (e, method, args) => {
  if (e.senderFrame?.url.split(/[?#]/)[0] !== pathToFileURL(PAGE).href) return { ok: false, error: 'Not allowed.' };
  if (!Object.hasOwn(api, method)) return { ok: false, error: 'Unknown request.' };
  try { return { ok: true, value: await api[method](...args) }; }
  catch (err) { if (!err.code && process.env.BLOCKDECK_DEBUG) console.error(err); return { ok: false, error: err.message, code: err.code }; }
});

function createWindow() {
  win = new BrowserWindow({
    width: 1240, height: 800, minWidth: 940, minHeight: 620, show: false, backgroundColor: '#0b0e18', icon: ICON, title: 'BlockDeck',
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: '#f6f3ec', height: 40 },
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.removeMenu();
  win.loadFile(PAGE);
  win.once('ready-to-show', () => win.show());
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
  quitting = true; send('quitting');
  const all = Promise.all(servers.anyBusy().map((s) => servers.stop(s.cfg.id)));
  await Promise.race([all, new Promise((r) => setTimeout(r, 60e3))]);
  await Promise.all(upnp.openPorts().map((p) => upnp.unmap(p)));
  tunnel.stop(); procstats.stop();
  app.quit();
}
const show = () => { if (!win || win.isDestroyed()) createWindow(); else { win.show(); if (win.isMinimized()) win.restore(); win.focus(); } };

app.on('second-instance', show);
app.on('window-all-closed', () => { tunnel.stop(); procstats.stop(); app.quit(); });
app.whenReady().then(() => {
  app.setAppUserModelId('app.blockdeck.desktop');
  createWindow();
  servers.checkUpdates(); setInterval(() => servers.checkUpdates(), 6 * 3600e3);
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip('BlockDeck');
  tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open BlockDeck', click: show }, { type: 'separator' }, { label: 'Stop servers and quit', click: shutdown }]));
  tray.on('click', show);
});
