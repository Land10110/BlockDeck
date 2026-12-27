'use strict';
// Take a server to another PC, bring one in, or swap in a world you already have.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const paths = require('./paths');
const props = require('./properties');
const { tar } = require('./java');
const { TYPES, compare } = require('./versions');
const { layOver } = require('./bedrock');
const { tidy } = require('./automation');
const { UserError, isBedrock } = require('./servers');

const CARD = 'blockdeck-server.json';
// Only plain choices travel. How to start the server never does, so a file from someone else cannot name a program to run.
const TRAVELS = ['name', 'type', 'version', 'memoryMb', 'cores', 'autoRestart', 'backupHours', 'backupKeep', 'known', 'auto'];
const NOT_FILES = /^(libraries|versions|cache|bundler|logs|crash-reports|\.fabric|\.blockdeck|\.git)$|\.(jar|exe|bat|cmd|sh|ps1|dll|pid)$|^(blockdeck|blockdeck-server)\.json$|^eula\.txt$/i;
const listing = async (zip) => (await tar(['-tf', zip])).split(/\r?\n/).filter(Boolean).map((f) => f.replace(/^\.\//, ''));

/** The nearest folder that holds `name`, looking a few levels down. */
function find(root, name, depth = 4) { let level = [root]; for (let d = 0; d <= depth; d++) { const next = []; for (const f of level) { if (fs.existsSync(path.join(f, name))) return f; for (const e of fs.readdirSync(f, { withFileTypes: true })) if (e.isDirectory()) next.push(path.join(f, e.name)); } level = next; } return null; }
/** "26.3" from a Java world's level.dat, or null. */
function worldVersion(dir) { try { let b = fs.readFileSync(path.join(dir, 'level.dat')); if (b[0] === 0x1f) b = zlib.gunzipSync(b); const at = b.indexOf(Buffer.from([10, 0, 7, ...Buffer.from('Version')])), n = b.indexOf(Buffer.from([8, 0, 4, ...Buffer.from('Name')]), at); if (at < 0 || n < 0 || n - at > 400) return null; const len = b.readUInt16BE(n + 7), v = b.toString('utf8', n + 9, n + 9 + len); return /^\d+(\.\d+)+$/.test(v) ? v : null; } catch { return null; } }

/** Automation from a file: nothing starts by itself on the new PC, and only messages repeat, never other commands. */
const own = (a) => { const t = tidy(a); return { ...t, withApp: false, tasks: t.tasks.filter((x) => /^say /.test(x.run)) }; };

class Move {
  constructor(servers, backups) { this.servers = servers; this.backups = backups; }
  async export(id, dest) {
    const s = this.servers.get(id), tmp = path.join(paths.tmp, `card-${Date.now()}`); fs.mkdirSync(tmp);
    try { fs.writeFileSync(path.join(tmp, CARD), JSON.stringify({ blockdeck: 1, ...Object.fromEntries(TRAVELS.filter((k) => k in s.cfg).map((k) => [k, s.cfg[k]])) }, null, 2)); await this.backups.pack(s, dest, [[tmp, CARD]]); }
    finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  /** What is inside a file someone wants to bring in. */
  async inspect(zip) {
    const files = await listing(zip).catch(() => { throw new UserError('That file could not be opened. Pick a .zip file.'); });
    if (files.includes(CARD)) { const c = JSON.parse(await tar(['-xOf', zip, CARD]).catch(() => tar(['-xOf', zip, `./${CARD}`]))); if (!TYPES[c.type]) throw new UserError('That server file is from a newer BlockDeck. Update BlockDeck first.'); return { kind: 'blockdeck', name: String(c.name || 'Server').slice(0, 40), type: c.type, version: c.version }; }
    if (files.some((f) => /(^|\/)server\.properties$/.test(f))) return { kind: 'other', name: path.basename(zip).replace(/\.zip$/i, '').slice(0, 40) };
    if (files.some((f) => /(^|\/)level\.dat$/.test(f))) return { kind: 'world' };
    throw new UserError('There is no Minecraft server or world in that file.');
  }
  async import(zip, o) {
    const what = await this.inspect(zip); if (what.kind === 'world') throw new UserError('That is a world, not a whole server. Make a server first, then add it on the World tab.');
    let c = {}; if (what.kind === 'blockdeck') { c = JSON.parse(await tar(['-xOf', zip, CARD]).catch(() => tar(['-xOf', zip, `./${CARD}`]))); }
    return this.servers.create({ name: what.name, type: what.type || o.type, version: what.version || o.version, memoryMb: c.memoryMb || o.memoryMb, cores: c.cores || o.cores, eula: o.eula, extra: { from: zip, ...Object.fromEntries(['autoRestart', 'backupHours', 'backupKeep', 'known'].filter((k) => k in c).map((k) => [k, c[k]])), auto: own(c.auto) } });
  }
  /** Runs inside the install, once the server software is in place. */
  async unpack(s, onProgress) {
    const zip = s.cfg.from; if (!fs.existsSync(zip)) throw new Error('The file you picked is not there any more.');
    onProgress('Unpacking your server', null); const out = path.join(s.dir, `.import-${Date.now()}`), bed = isBedrock(s); fs.mkdirSync(out);
    try {
      await tar(['-xf', zip, '-C', out]); const root = find(out, 'server.properties', 3) || out;
      const theirs = path.join(root, 'server.properties'), port = this.servers.readPort(s);
      if (fs.existsSync(theirs)) { const p = props.parse(fs.readFileSync(theirs, 'utf8'), bed); delete p['server-port']; delete p['server-ip']; delete p['server-public-ip']; this.servers.writeProps(s, { ...p, 'server-port': port }); fs.rmSync(theirs); }
      for (const e of fs.readdirSync(root)) if (NOT_FILES.test(e)) fs.rmSync(path.join(root, e), { recursive: true, force: true });
      await layOver(root, s.dir);
    } finally { fs.rmSync(out, { recursive: true, force: true }); }
    this.servers.setExtra(s.cfg.id, { from: undefined });
  }
  worldNames(s) { const n = this.servers.readProps(s.cfg.id)['level-name'] || 'world'; paths.inside(s.dir, n); return isBedrock(s) ? [path.join('worlds', n)] : [n, `${n}_nether`, `${n}_the_end`]; }
  async useWorld(id, src) {
    const s = this.servers.get(id); if (s.proc) throw new UserError('Stop the server first.');
    const tmp = path.join(s.dir, `.world-${Date.now()}`), isDir = fs.statSync(src).isDirectory(); fs.mkdirSync(tmp);
    try {
      if (!isDir) await tar(['-xf', src, '-C', tmp]).catch(() => { throw new UserError('That file could not be opened. Pick a .zip, a .mcworld, or a world folder.'); });
      const from = find(isDir ? src : tmp, 'level.dat', isDir ? 1 : 4); if (!from) throw new UserError('There is no Minecraft world in there (a world has a level.dat file).');
      const theirs = fs.existsSync(path.join(from, 'db')), bed = isBedrock(s); if (theirs !== bed) throw new UserError(`That is a ${theirs ? 'Bedrock' : 'Java'} world, and this is a ${bed ? 'Bedrock' : 'Java'} server. The two cannot be mixed.`);
      const v = bed ? null : worldVersion(from); if (v && compare(v, s.cfg.version) > 0) throw new UserError(`That world was last played in ${v}, which is newer than this server (${s.cfg.version}). Change the server to ${v} first.`);
      await this.backups.create(id, 'before-world').catch((e) => { if (!/nothing to back up/.test(e.message)) throw e; });
      const names = this.worldNames(s), dest = path.join(s.dir, names[0]);
      for (const n of names) fs.rmSync(path.join(s.dir, n), { recursive: true, force: true, maxRetries: 5 });
      fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.cpSync(from, dest, { recursive: true, filter: (f) => path.basename(f) !== 'session.lock' });
      this.servers.note(s, `Now using the world from ${path.basename(src)}. The old one is in Backups.`); return { version: v };
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  async newWorld(id, seed) {
    const s = this.servers.get(id); if (s.proc) throw new UserError('Stop the server first.');
    await this.backups.create(id, 'before-world').catch((e) => { if (!/nothing to back up/.test(e.message)) throw e; });
    for (const n of this.worldNames(s)) fs.rmSync(path.join(s.dir, n), { recursive: true, force: true, maxRetries: 5 });
    this.servers.writeProps(s, { 'level-seed': String(seed || '').slice(0, 100) }); this.servers.note(s, 'A new world grows at the next start. The old one is in Backups.');
  }
}
module.exports = { Move, find, worldVersion, CARD };
