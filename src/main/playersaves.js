'use strict';
// Every player saved every ten seconds, and copies to go back to.
//   Paper and Purpur have a setting for it. Everything else gets a small helper (helper/blockdeck/Saver.java) that
//   asks the server to write its players only. Where neither works, the ordinary save command is used, less often.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const paths = require('./paths');
const { TYPES, atLeast } = require('./versions');
const { UserError, isBedrock } = require('./servers');

const EVERY = 10, TOOLS = '.blockdeck', JAR = 'player-saver.jar', FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.dat$/;
const FOLDERS = ['playerdata', path.join('players', 'data')]; // before and since Minecraft 26.1
const MIN = 60e3, HOUR = 60 * MIN;

/** Read Minecraft's binary data format. Longs come back as BigInt. */
function nbt(buf) {
  const b = buf[0] === 0x1f ? zlib.gunzipSync(buf) : buf; let p = 0; const str = () => { const n = b.readUInt16BE(p); p += 2 + n; return b.toString('utf8', p - n, p); };
  const val = (t, d) => { if (d > 200) throw new Error('too deep'); switch (t) { case 1: return b.readInt8(p++); case 2: p += 2; return b.readInt16BE(p - 2); case 3: p += 4; return b.readInt32BE(p - 4); case 4: p += 8; return b.readBigInt64BE(p - 8); case 5: p += 4; return b.readFloatBE(p - 4); case 6: p += 8; return b.readDoubleBE(p - 8); case 7: { const n = b.readInt32BE(p); p += 4 + n; return b.subarray(p - n, p); } case 8: return str(); case 9: { const k = b[p++], n = b.readInt32BE(p); p += 4; const a = []; for (let i = 0; i < n; i++) a.push(val(k, d + 1)); return a; } case 10: { const o = {}; for (let k; (k = b[p++]); ) { const n = str(); o[n] = val(k, d + 1); } return o; } case 11: case 12: { const n = b.readInt32BE(p), w = t === 11 ? 4 : 8; p += 4 + n * w; return { length: n }; } default: throw new Error('not player data'); } };
  const t = b[p++]; if (t !== 10) throw new Error('not player data'); str(); return val(10, 0);
}
/** What a person needs to pick the right moment. */
function glance(buf) {
  const d = nbt(buf), items = [...(d.Inventory || []), ...Object.values(d.equipment || {})], n = items.reduce((s, i) => s + Number(i.count ?? i.Count ?? 1), 0);
  return { items: n, kinds: new Set(items.map((i) => i.id)).size, level: Number(d.XpLevel || 0), health: Math.round(Number(d.Health || 0)) / 2, place: (d.Pos || []).map((v) => Math.floor(Number(v))), world: String(d.Dimension ?? '').replace('minecraft:', '').replace(/_/g, ' ') };
}
/** Keep every save for 15 minutes, then one per 5 minutes for a day, then one per hour for a week. */
function thin(times, now) { const keep = new Set(), slot = new Set(); for (const t of [...times].sort((a, b) => b - a)) { const age = now - t; if (age > 7 * 24 * HOUR) continue; if (age <= 15 * MIN) { keep.add(t); continue; } const step = age <= 24 * HOUR ? 5 * MIN : HOUR, k = `${step}|${Math.floor(t / step)}`; if (!slot.has(k)) { slot.add(k); keep.add(t); } } return times.filter((t) => !keep.has(t)); }

class PlayerSaves {
  constructor(servers, backups, now = Date.now) { this.servers = servers; this.backups = backups; this.now = now; this.seen = new Map(); this.busy = new Set(); }
  start() { setInterval(() => this.tick(), 5e3); this.servers.on('stopped', (s) => this.collect(s)); this.servers.on('line', (s, l) => this.hear(s, l)); }
  wants(s) { return !isBedrock(s) && s.cfg.playerSaves !== false; }
  dir(s) { const w = path.join(s.dir, this.servers.readProps(s.cfg.id)['level-name'] || 'world'); return FOLDERS.map((f) => path.join(w, f)).find((f) => fs.existsSync(f)) || null; }
  store(id, uuid) { return path.join(paths.backups, id, 'players', ...(uuid ? [uuid] : [])); }

  /** Called just before a start. Returns extra Java options. Paths are relative, so any user name works. */
  prepare(s) {
    s.saver = null; const tools = path.join(s.dir, TOOLS); if (!this.wants(s)) return [];
    if (TYPES[s.cfg.type].addons === 'plugins' && atLeast(s.cfg.version, '1.19')) { this.paper(s); s.saver = 'server'; return []; }
    fs.mkdirSync(tools, { recursive: true }); fs.writeFileSync(path.join(tools, JAR), fs.readFileSync(path.join(__dirname, '..', 'helper', JAR))); fs.rmSync(path.join(tools, 'pause'), { force: true });
    // Plain Minecraft before 26.1 hides its method names, so it falls back to save-all. That would tell every admin in chat each time.
    if (s.cfg.type === 'vanilla' && !atLeast(s.cfg.version, '26.1')) this.servers.writeProps(s, { 'broadcast-console-to-ops': false });
    s.saver = 'helper'; return [`-javaagent:${TOOLS}/${JAR}=${EVERY}|${TOOLS}/pause`];
  }
  /** player-auto-save.rate counts game ticks, 20 a second. Paper fills in the rest of the file itself. */
  paper(s) {
    const f = path.join(s.dir, 'config', 'paper-global.yml'); fs.mkdirSync(path.dirname(f), { recursive: true }); const t = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '', rate = EVERY * 20;
    const m = /^player-auto-save:[^\S\n]*\r?\n((?:[ \t]+.*\r?\n?)*)/m.exec(t); if (!m) { fs.writeFileSync(f, `${t}${t && !t.endsWith('\n') ? '\n' : ''}player-auto-save:\n  rate: ${rate}\n`); return; }
    const now = /^([ \t]+rate:[ \t]*)(-?\d+)/m.exec(m[1]); if (now && +now[2] > 0 && +now[2] <= rate) return;
    const body = now ? m[1].replace(now[0], `${now[1]}${rate}`) : `  rate: ${rate}\n${m[1]}`; fs.writeFileSync(f, t.slice(0, m.index) + m[0].replace(m[1], () => body) + t.slice(m.index + m[0].length));
  }
  hear(s, line) {
    if (/\[BlockDeck\] saving players/.test(line)) s.saver = 'helper on';
    else if (/\[BlockDeck\] cannot save players/.test(line)) {
      const quiet = this.servers.readProps(s.cfg.id)['broadcast-console-to-ops'] === 'false'; s.saver = quiet ? 'command' : 'later';
      if (!quiet) { this.servers.writeProps(s, { 'broadcast-console-to-ops': false }); this.servers.note(s, 'Player saves begin after the next restart.'); }
    }
    // The helper must never be the reason a server does not start.
    else if (s.status === 'starting' && s.saver === 'helper' && /Error opening zip file or JAR manifest missing|agent library failed|processing of -javaagent failed/.test(line)) { this.servers.setExtra(s.cfg.id, { playerSaves: false }); this.servers.note(s, 'The player saver does not work with this server, so it is off now. Press Start again.', 'warn'); }
  }
  async tick() {
    for (const s of this.servers.map.values()) {
      if (s.status !== 'running' || !this.wants(s)) continue;
      if (s.saver === 'command' && s.players.size && !this.backups.busy.has(s.cfg.id) && this.now() - (s.savedAt || 0) >= (s.saveGap || EVERY) * 1000) {
        // The ordinary command writes the world too. If that takes long, do it less often instead of making the game stutter.
        const t = this.now(); s.savedAt = t; const ok = await this.servers.ask(s.cfg.id, { cmd: 'save-all', mine: /Saving the (game|world)|: Saving\.\.\.$|Saved the (game|world)/, last: /Saved the (game|world)/, read: () => true }); const took = this.now() - t;
        if (!ok || took > 250) s.saveGap = Math.min(60, (s.saveGap || EVERY) + 10);
      }
      this.collect(s);
    }
  }
  /** Copy every player file that changed since last time. */
  collect(s) {
    if (!this.wants(s)) return; let dir; try { dir = this.dir(s); } catch { return; } if (!dir) return;
    for (const f of fs.readdirSync(dir)) {
      if (!FILE.test(f)) continue;
      try {
        const from = path.join(dir, f), at = Math.floor(fs.statSync(from).mtimeMs), key = `${s.cfg.id}|${f}`; if (this.seen.get(key) === at) continue;
        const buf = fs.readFileSync(from); nbt(buf); const to = this.store(s.cfg.id, f.slice(0, -4)); fs.mkdirSync(to, { recursive: true }); this.seen.set(key, at);
        if (!fs.existsSync(path.join(to, `${at}.dat`))) fs.writeFileSync(path.join(to, `${at}.dat`), buf);
        for (const old of thin(this.times(s.cfg.id, f.slice(0, -4)), this.now())) fs.rmSync(path.join(to, `${old}.dat`), { force: true });
      } catch { /* caught mid-write; the next round gets it */ }
    }
  }
  times(id, uuid) { const d = this.store(id, uuid); return fs.existsSync(d) ? fs.readdirSync(d).map((f) => /^(\d{10,16})\.dat$/.exec(f)?.[1]).filter(Boolean).map(Number).sort((a, b) => b - a) : []; }
  names(s) { const n = {}; for (const f of ['usercache.json', 'whitelist.json', 'ops.json']) try { for (const u of JSON.parse(fs.readFileSync(path.join(s.dir, f), 'utf8'))) n[u.uuid] ||= u.name; } catch { /* not there yet */ } return n; }
  list(id) {
    const s = this.servers.get(id), n = this.names(s), root = this.store(id); this.collect(s);
    const all = fs.existsSync(root) ? fs.readdirSync(root).filter((u) => FILE.test(`${u}.dat`)).map((u) => { const t = this.times(id, u); return { uuid: u, name: n[u] || 'Unknown player', last: t[0], count: t.length, online: s.players.has(n[u]) }; }).filter((p) => p.last) : [];
    return { on: this.wants(s), how: s.saver, live: s.status === 'running', gap: s.saveGap || EVERY, waiting: this.wants(s) && !!s.proc && (!s.saver || s.saver === 'later'), players: all.sort((a, b) => b.last - a.last) };
  }
  history(id, uuid) { this.check(uuid); return this.times(id, uuid).slice(0, 400).map((at) => { try { return { at, ...glance(fs.readFileSync(path.join(this.store(id, uuid), `${at}.dat`))) }; } catch { return null; } }).filter(Boolean); }
  check(uuid) { if (!FILE.test(`${uuid}.dat`)) throw new UserError('That player is not known here.'); }

  /** Put one player back. The server keeps online players in memory, so they have to leave for a moment. */
  async restore(id, uuid, at) {
    const s = this.servers.get(id); this.check(uuid); const from = path.join(this.store(id, uuid), `${Number(at)}.dat`); if (!fs.existsSync(from)) throw new UserError('That save is not there any more.');
    const dir = this.dir(s); if (!dir) throw new UserError('This world has no players yet.'); const name = this.names(s)[uuid], key = `${id}|${uuid}`; if (this.busy.has(key)) throw new UserError('Already doing that.'); this.busy.add(key);
    try {
      const buf = fs.readFileSync(from); nbt(buf); let out = false;
      if (s.proc && s.players.has(name)) {
        out = true; this.servers.command(id, `kick ${name} Your items are being put back. Join again in a few seconds.`);
        for (let n = 0; s.players.has(name); n++) { if (n > 80) throw new UserError(`${name} did not leave, so nothing was changed. Try again.`); await new Promise((r) => setTimeout(r, 100)); }
        await new Promise((r) => setTimeout(r, 1200)); // the server writes them one last time as they leave
      }
      this.collect(s); // what they have now becomes a save too, so this can be undone
      const to = path.join(dir, `${uuid}.dat`), tmp = `${to}.blockdeck`; fs.writeFileSync(tmp, buf); fs.renameSync(tmp, to);
      this.servers.note(s, `Put ${name || uuid} back to ${new Date(Number(at)).toLocaleString()}`); return { name, left: out };
    } finally { this.busy.delete(key); }
  }
  /** While a backup copies the files, nobody writes to them. */
  pause(s, on) { const f = path.join(s.dir, TOOLS, 'pause'); try { on && fs.existsSync(path.dirname(f)) ? fs.writeFileSync(f, '') : fs.rmSync(f, { force: true }); } catch { /* only a courtesy */ } }
}
module.exports = { PlayerSaves, nbt, glance, thin, EVERY };
