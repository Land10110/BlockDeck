'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const dgram = require('dgram');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const paths = require('./paths');
const versions = require('./versions');
const props = require('./properties');
const procstats = require('./procstats');
const { ensureJava } = require('./java');
const bedrock = require('./bedrock');

const CONFIG = 'blockdeck.json';
const PIDFILE = 'blockdeck.pid';
const LOG_KEEP = 3000;
const MB = 1024 * 1024;

class UserError extends Error { constructor(msg, code) { super(msg); this.code = code; } }

const machine = () => {
  const totalMb = Math.round(os.totalmem() / MB);
  return { totalMb, freeMb: Math.round(os.freemem() / MB), cores: os.cpus().length, cpu: os.cpus()[0]?.model.trim() || 'CPU', maxServerMb: Math.max(1024, Math.floor((totalMb - 3072) / 512) * 512) };
};

const clamp = (n, lo, hi, dflt) => { n = Math.round(Number(n)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; };

// What a line from the server means. Minecraft 26 puts "System chat:" in front of some of these. Player chat always carries "<name>", so excluding "<"
// stops someone faking these by typing them in chat.
const RE = {
  done: /^[^<]*\]: (?:System chat: )?Done \([\d.,]+ ?m?s\)!/,
  join: /^[^<]*\]: (?:System chat: )?([A-Za-z0-9_.*]{1,20}) joined the game$/,
  leave: /^[^<]*\]: (?:System chat: )?([A-Za-z0-9_.*]{1,20}) left the game$/,
  saved: /^[^<]*\]: (?:System chat: )?(Saved the game|Saved the world)/,
};
const RE_BEDROCK = {
  done: /^\[[^\]]* INFO\] Server started\.$/,
  join: /^\[[^\]]* INFO\] Player connected: (.{1,40}?), xuid: ?(\d*)/,
  leave: /^\[[^\]]* INFO\] Player disconnected: (.{1,40}?), xuid: ?(\d*)/,
  saved: /$^/,
};
const isBedrock = (s) => !!versions.TYPES[s.cfg.type].bedrock;
const HINTS = [
  [/agree to the EULA/i, 'Minecraft needs you to accept its EULA before the server can start. Open Settings and accept it there.'],
  [/FAILED TO BIND TO PORT|Address already in use|Network port occupied/i, 'Another program is already using this port. Change the port in Settings, or close the other server.'],
  [/Could not reserve enough space|insufficient memory/i, 'Your PC does not have enough free memory for this server. Lower the RAM in Settings, or close some programs.'],
  [/OutOfMemoryError/i, 'The server ran out of memory. Give it more RAM in Settings.'],
  [/UnsupportedClassVersionError/i, 'A mod or plugin needs a newer Java than this Minecraft version uses. Remove the newest one you added.'],
  [/requires .* (or later|or above) of|Missing or unsupported mandatory dependencies|Incompatible mods? found|Some of your mods are incompatible/i, 'A mod is missing something it needs, or does not match this version. The lines above name the mod.'],
  [/session\.lock|already locked/i, 'The world is still open in another copy of this server.'],
];
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

class Servers extends EventEmitter {
  constructor() { super(); this.map = new Map(); this.timer = null; this.envFor = async () => ({}); }

  load() {
    for (const id of fs.readdirSync(paths.servers)) {
      const file = path.join(paths.servers, id, CONFIG);
      if (!fs.existsSync(file)) continue;
      try { this.add(JSON.parse(fs.readFileSync(file, 'utf8')), id); }
      catch (e) { console.error('Skipping unreadable server', id, e.message); }
    }
  }
  add(cfg, id) {
    const s = { cfg: { ...cfg, id }, dir: path.join(paths.servers, id), status: cfg.installed ? 'offline' : 'broken', proc: null, log: [], seq: 0, players: new Map(), stats: [], hint: null, progress: null, crashes: [], lastLevel: 'info' };
    if (!cfg.installed) s.hint = 'Setup did not finish. Try the install again.';
    this.map.set(id, s);
    return s;
  }
  get(id) { const s = this.map.get(id); if (!s) throw new UserError('That server no longer exists.'); return s; }
  save(s) {
    const tmp = path.join(s.dir, `${CONFIG}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(s.cfg, null, 2));
    fs.renameSync(tmp, path.join(s.dir, CONFIG));
  }
  view(s) {
    return { ...s.cfg, typeName: versions.TYPES[s.cfg.type].name, addons: versions.TYPES[s.cfg.type].addons, bedrock: isBedrock(s), update: s.update && s.update !== s.cfg.skipUpdate ? s.update : null, known: undefined, discord: s.cfg.discord ? { players: !!s.cfg.discord.players } : null, from: undefined, asking: undefined, crossplay: s.cfg.crossplay && !s.cfg.crossplay.paused ? { port: s.cfg.crossplay.port, ready: !!s.crossReady } : null, dir: s.dir, status: s.status, hint: s.hint, progress: s.progress, startedAt: s.startedAt || null, players: [...s.players].map(([name, since]) => ({ name, since })), eula: this.eula(s) };
  }
  list() { return [...this.map.values()].map((s) => this.view(s)).sort((a, b) => a.createdAt - b.createdAt); }
  changed(s) { this.emit('server', this.view(s)); }
  anyBusy() { return [...this.map.values()].filter((s) => s.proc || s.status === 'installing'); }

  // ---- console ----
  push(s, text, kind) {
    const line = { n: ++s.seq, t: text, k: kind };
    s.log.push(line);
    if (s.log.length > LOG_KEEP) s.log.splice(0, s.log.length - LOG_KEEP);
    (s.out ||= []).push(line);
    s.flush ||= setTimeout(() => { s.flush = null; this.emit('log', s.cfg.id, s.out.splice(0)); }, 80);
  }
  note(s, text, kind = 'sys') { this.push(s, text, kind); }

  onLine(s, raw) {
    const line = raw.replace(ANSI, '').replace(/\r/g, '');
    if (!line.trim()) return;
    // An answer to a question BlockDeck asked by itself does not belong in the console.
    if (s.asking && s.asking.mine.test(line) && !line.includes('<')) { s.asking.got.push(line); if (s.asking.last.test(line)) s.asking.done(); return; }
    this.emit('line', s, line);
    const m = /[\[/ ](INFO|WARN|ERROR|FATAL|SEVERE|WARNING|DEBUG)\]/.exec(line.slice(0, 90));
    if (m) s.lastLevel = /ERROR|FATAL|SEVERE/.test(m[1]) ? 'error' : /WARN/.test(m[1]) ? 'warn' : 'info';
    else if (/^\s+at |^Caused by:|Exception/.test(line)) s.lastLevel = 'error';
    this.push(s, line, s.lastLevel);

    const re = isBedrock(s) ? RE_BEDROCK : RE;
    if (s.status === 'starting' && re.done.test(line)) { s.status = 'running'; s.hint = null; this.changed(s); this.emit('ready', s);
      // Keep one identity, or players are asked to trust the server again after every restart.
      if (isBedrock(s) && !fs.existsSync(path.join(s.dir, 'keys', 'server_identity_key.pem'))) this.command(s.cfg.id, 'serveridentity save');
    }
    s.tap?.(line);
    let p;
    if ((p = re.join.exec(line))) { s.players.set(p[1], Date.now()); this.emit('player', s, p[1], true); if (p[2] && s.cfg.known?.[p[2]] !== p[1]) { s.cfg.known = { ...s.cfg.known, [p[2]]: p[1] }; this.save(s); } this.changed(s); }
    else if ((p = re.leave.exec(line))) { s.players.delete(p[1]); this.emit('player', s, p[1], false); this.changed(s); }
    if (s.cfg.crossplay && !s.crossReady && /^[^<]*\]: [^<]*Registered with the external signaling service/.test(line)) { s.crossReady = true; this.changed(s); }
    if (re.saved.test(line)) s.onSaved?.();
    if (!line.includes('<')) for (const [re, hint] of HINTS) if (re.test(line)) { s.hint = hint; this.changed(s); break; }
  }

  // ---- create / install ----
  async freePort(udpToo) {
    const used = new Set([...this.map.values()].flatMap((s) => [s.cfg.port, s.cfg.crossplay?.port]).concat(this.taken || []));
    let p = udpToo ? 19132 : 25565; while (used.has(p) || !(await portFree(p, udpToo))) p++; return p;
  }
  async create(o) {
    const name = String(o.name || '').trim().slice(0, 40);
    if (!name) throw new UserError('Give your server a name.');
    if (!versions.TYPES[o.type]) throw new UserError('Pick a server type.');
    if (!/^\d+(\.\d+)+$/.test(o.version || '')) throw new UserError('Pick a Minecraft version.');
    const isB = !!versions.TYPES[o.type].bedrock, port = await this.freePort(isB);
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'server';
    let id = slug; for (let i = 2; fs.existsSync(path.join(paths.servers, id)); i++) id = `${slug}-${i}`;
    const m = machine();
    const cfg = {
      name, type: o.type, version: o.version, installed: false, createdAt: Date.now(),
      memoryMb: clamp(o.memoryMb, 1024, m.maxServerMb, 2048), cores: clamp(o.cores, 1, m.cores, Math.min(4, m.cores)),
      port, autoRestart: true, backupHours: 0, backupKeep: 10, ...o.extra,
    };
    const dir = path.join(paths.servers, id);
    fs.mkdirSync(dir, { recursive: true });
    const p = {
      'server-port': cfg.port, motd: name, 'max-players': clamp(o.maxPlayers, 1, 500, 10),
      gamemode: ['survival', 'creative', 'adventure'].includes(o.gamemode) ? o.gamemode : 'survival',
      difficulty: ['peaceful', 'easy', 'normal', 'hard'].includes(o.difficulty) ? o.difficulty : 'normal',
      'level-seed': String(o.seed || '').slice(0, 100), 'online-mode': true, 'white-list': !!o.whitelist, 'enforce-whitelist': !!o.whitelist,
    };
    if (isB) {
      Object.assign(p, { 'server-name': name, 'level-name': 'world', 'allow-list': !!o.whitelist });
      for (const k of ['motd', 'white-list', 'enforce-whitelist']) delete p[k];
    }
    fs.writeFileSync(path.join(dir, 'server.properties'), props.update('', p, isB));
    if (o.eula === true) this.writeEula(dir);
    const s = this.add(cfg, id);
    s.hint = null;
    this.save(s);
    this.install(id).catch(() => {});
    return this.view(s);
  }
  writeEula(dir) { fs.writeFileSync(path.join(dir, 'eula.txt'), `#Accepted by the user in BlockDeck. https://aka.ms/MinecraftEULA\n#${new Date().toString()}\neula=true\n`); }
  eula(s) { try { return /^\s*eula\s*=\s*true\s*$/im.test(fs.readFileSync(path.join(s.dir, 'eula.txt'), 'utf8')); } catch { return false; } }
  acceptEula(id) { const s = this.get(id); this.writeEula(s.dir); s.hint = null; this.changed(s); }

  async install(id, change) {
    const s = this.get(id);
    if (s.proc) throw new UserError('Stop the server first.');
    if (s.status === 'installing') throw new UserError('This server is already being set up.');
    if (change) {
      if (!versions.TYPES[change.type] || !/^\d+(\.\d+)+$/.test(change.version)) throw new UserError('Pick a type and version.');
    }
    if (change && !!versions.TYPES[change.type].bedrock !== isBedrock(s)) throw new UserError('Java and Bedrock worlds are different, so a server cannot switch between them. Create a new server instead.');
    const type = change?.type || s.cfg.type, version = change?.version || s.cfg.version;
    s.status = 'installing'; s.hint = null; s.progress = { text: 'Getting ready', pct: null };
    this.changed(s);
    let last = 0;
    const onProgress = (text, pct) => {
      const now = Date.now();
      if (s.progress?.text === text && pct !== null && pct < 1 && now - last < 150) return;
      last = now; s.progress = { text, pct }; this.changed(s);
    };
    try {
      this.note(s, `Setting up ${versions.TYPES[type].name} ${version}`);
      const major = isBedrock(s) ? null : await versions.javaFor(version);
      const java = major && (await ensureJava(major, onProgress));
      const r = await versions.install({ type, version, dir: s.dir, java, onProgress, onLine: (l) => this.push(s, l, 'info'), want: change ? undefined : s.cfg.wantBuild });
      s.cfg.launch = r.launch;
      if ((s.cfg.pack && !s.cfg.pack.done) || s.cfg.from) await this.fillIn?.(s, onProgress);
      Object.assign(s.cfg, { type, version, launch: r.launch, build: String(r.build), javaMajor: major, installed: true });
      this.save(s);
      s.status = 'offline'; s.update = null;
      this.note(s, isBedrock(s) ? `Ready: Bedrock ${version}. Press Start.` : `Ready: ${versions.TYPES[type].name} ${version}, build ${r.build}, Java ${major}. Press Start.`);
    } catch (e) {
      s.status = s.cfg.installed && !change ? 'offline' : 'broken';
      if (change && s.cfg.installed && s.cfg.launch && fs.existsSync(path.join(s.dir, s.cfg.launch.jar || s.cfg.launch.argsFile || s.cfg.launch.exe))) s.status = 'offline';
      s.hint = e.message;
      this.note(s, `Setup failed: ${e.message}`, 'error');
      throw e;
    } finally { s.progress = null; this.changed(s); }
  }

  // ---- run ----
  async start(id) {
    const s = this.get(id);
    if (s.proc || s.status === 'starting') throw new UserError('The server is already on.');
    if (!s.cfg.installed || s.status === 'installing') throw new UserError('This server is not set up yet.');
    if (!this.eula(s)) throw new UserError('Accept the Minecraft EULA first.', 'EULA');
    s.status = 'starting'; s.hint = null; s.stopping = false; s.players.clear(); s.stats = [];
    this.changed(s);
    try {
      await this.checkLeftover(s);
      const port = this.readPort(s);
      if (!(await portFree(port, isBedrock(s)))) throw new UserError(`Port ${port} is already in use by another program on this PC.`, 'PORT');
      const m = machine();
      const memory = clamp(s.cfg.memoryMb, 512, m.totalMb, 2048), cores = clamp(s.cfg.cores, 1, m.cores, m.cores);
      if (!isBedrock(s) && memory > m.freeMb) this.note(s, `Heads up: this server may use ${(memory / 1024).toFixed(1)} GB but only ${(m.freeMb / 1024).toFixed(1)} GB is free right now. Close some programs if it lags.`, 'warn');
      const java = !isBedrock(s) && await ensureJava(s.cfg.javaMajor, (t, p) => { s.progress = { text: t, pct: p }; this.changed(s); });
      s.progress = null;
      const fix = isBedrock(s) ? [] : await versions.log4jFix(s.cfg.version, s.dir);
      const args = isBedrock(s) ? s.cfg.launch.args || [] : [
        `-Xms${Math.min(1024, memory)}M`, `-Xmx${memory}M`, `-XX:ActiveProcessorCount=${cores}`,
        '-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled', '-XX:MaxGCPauseMillis=200', '-XX:+DisableExplicitGC',
        '-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8', '-Dstdin.encoding=UTF-8',
        '-Dterminal.jline=false', '-Dterminal.ansi=false', ...fix, ...(this.javaExtra?.(s) || []),
        ...(s.cfg.launch.argsFile ? [`@${s.cfg.launch.argsFile}`] : ['-jar', s.cfg.launch.jar]), 'nogui',
      ];
      const cross = s.cfg.crossplay;
      if (cross && !cross.paused && !(await portFree(cross.port, true))) this.note(s, `Port ${cross.port}, which Bedrock friends use, is taken by another program or server on this PC. They cannot join until it is free.`, 'warn');
      const extra = await this.envFor(s);
      if (s.stopping) throw new UserError('Start was cancelled.');
      if (isBedrock(s)) { // With LAN visibility off the server hides its details, and playit.gg then turns every player away.
        this.writeProps(s, { 'max-threads': cores, ...(s.cfg.tunnel ? { 'enable-lan-visibility': true } : {}) }); this.checkUpdate(s); }
      this.note(s, `Starting with ${isBedrock(s) ? '' : `${(memory / 1024).toFixed(1)} GB RAM and `}${cores} CPU thread${cores > 1 ? 's' : ''}`);
      const proc = spawn(isBedrock(s) ? path.join(s.dir, s.cfg.launch.exe) : java, args, { cwd: s.dir, windowsHide: true, env: { ...process.env, ...extra } });
      s.proc = proc; s.startedAt = Date.now(); s.lastCpu = null;
      this.pipe(s, proc.stdout); this.pipe(s, proc.stderr);
      proc.stdin.on('error', () => {});
      proc.on('error', (e) => { this.note(s, `The server program could not start: ${e.message}`, 'error'); this.ended(s, proc, -1); });
      proc.on('close', (code) => this.ended(s, proc, code));
      if (proc.pid) {
        fs.writeFileSync(path.join(s.dir, PIDFILE), String(proc.pid));
        procstats.pin(proc.pid, cores, m.cores).then((ok) => { if (!ok && s.proc === proc) this.note(s, 'Windows did not allow the CPU limit, so the server can use every core.', 'warn'); });
      }
      this.changed(s); this.tick(); this.emit('started', s);
    } catch (e) {
      if (!s.proc) { s.status = 'offline'; s.progress = null; s.hint = e.message; this.changed(s); }
      throw e;
    }
  }
  pipe(s, stream) {
    stream.setEncoding('utf8');
    let buf = '';
    stream.on('data', (d) => { buf += d; const parts = buf.split('\n'); buf = parts.pop(); for (const l of parts) this.onLine(s, l); });
    stream.on('end', () => { if (buf) this.onLine(s, buf); });
  }
  ended(s, proc, code) {
    if (s.proc !== proc) return;
    const wasReady = s.status === 'running', asked = s.stopping;
    s.proc = null; s.startedAt = null; s.players.clear(); s.onSaved?.();
    clearTimeout(s.killTimer);
    fs.rmSync(path.join(s.dir, PIDFILE), { force: true });
    const clean = asked || code === 0;
    s.status = clean ? 'offline' : 'crashed';
    this.note(s, clean ? 'Server stopped.' : `Server crashed (exit code ${code}).`, clean ? 'sys' : 'error');
    if (!clean && !s.hint) s.hint = 'The server stopped unexpectedly. The red lines in the console usually say why.';
    this.changed(s); this.emit('stopped', s);
    if (!clean && wasReady && s.cfg.autoRestart) {
      const now = Date.now();
      s.crashes = s.crashes.filter((t) => now - t < 10 * 60e3).concat(now);
      if (s.crashes.length > 3) return this.note(s, 'It crashed several times in 10 minutes, so automatic restart is paused.', 'warn');
      this.note(s, 'Restarting in 5 seconds.');
      setTimeout(() => { if (s.status === 'crashed' && this.map.has(s.cfg.id)) this.start(s.cfg.id).catch((e) => this.note(s, e.message, 'error')); }, 5000);
    }
  }
  /** Ask the server something without showing it in the console. Resolves to null when it stays silent. */
  ask(id, { cmd, mine, last, read }) {
    const s = this.get(id); if (s.status !== 'running' || s.asking) return Promise.resolve(null);
    return new Promise((res) => { const got = [], end = () => { clearTimeout(t); s.asking = null; res(got.length ? read(got) : null); }, t = setTimeout(end, 2500); s.asking = { mine, last, got, done: end }; s.proc.stdin.write(`${cmd}\n`); });
  }
  command(id, text) {
    const s = this.get(id);
    const cmd = String(text).replace(/[\r\n]+/g, ' ').trim().replace(/^\//, '');
    if (!cmd) return;
    if (!s.proc) throw new UserError('Start the server before sending commands.');
    this.push(s, cmd, 'cmd');
    if (cmd.toLowerCase() === 'stop') { s.stopping = true; s.status = 'stopping'; this.changed(s); }
    s.proc.stdin.write(cmd + '\n');
  }
  stop(id) {
    const s = this.get(id);
    if (!s.proc) { s.stopping = true; if (s.status === 'crashed') { s.status = 'offline'; this.changed(s); } return Promise.resolve(); }
    const proc = s.proc;
    if (s.status !== 'stopping') this.command(id, 'stop');
    return new Promise((r) => proc.once('close', () => r()));
  }
  async restart(id) { const s = this.get(id); await this.stop(id); s.stopping = false; await this.start(id); }
  kill(id) { const s = this.get(id); if (!s.proc) return; s.stopping = true; this.note(s, 'Force stopping. The last few minutes of building may be lost.', 'warn'); s.proc.kill(); }

  /** If BlockDeck was closed abruptly its server may still be running and holding the world. */
  async checkLeftover(s) {
    const f = path.join(s.dir, PIDFILE);
    if (!fs.existsSync(f)) return;
    const pid = Number(fs.readFileSync(f, 'utf8'));
    if (pid && /^(java|bedrock_server)/i.test((await procstats.nameOf(pid)) || '') && !(await portFree(this.readPort(s)))) throw new UserError('This server is still running from last time.', 'LEFTOVER');
    fs.rmSync(f, { force: true });
  }
  async killLeftover(id) {
    const s = this.get(id), f = path.join(s.dir, PIDFILE);
    const pid = Number(fs.existsSync(f) && fs.readFileSync(f, 'utf8'));
    if (pid && /^(java|bedrock_server)/i.test((await procstats.nameOf(pid)) || '')) process.kill(pid);
    fs.rmSync(f, { force: true });
    await new Promise((r) => setTimeout(r, 1500));
  }

  // ---- stats ----
  tick() {
    if (this.timer) return;
    this.timer = setInterval(async () => {
      const live = [...this.map.values()].filter((s) => s.proc?.pid);
      if (!live.length) { clearInterval(this.timer); this.timer = null; return; }
      for (const s of live) {
        const r = await procstats.sample(s.proc?.pid ?? 0);
        if (!r || !s.proc) continue;
        const now = Date.now();
        if (s.lastCpu) {
          const cpu = Math.min(100, Math.max(0, ((r.cpuMs - s.lastCpu.cpuMs) / (now - s.lastCpu.at) / s.cfg.cores) * 100));
          const point = { at: now, cpu: Math.round(cpu * 10) / 10, mb: Math.round(r.rss / MB) };
          s.stats.push(point); if (s.stats.length > 150) s.stats.shift();
          this.emit('stats', s.cfg.id, point);
        }
        s.lastCpu = { cpuMs: r.cpuMs, at: now };
      }
    }, 2000);
  }

  // ---- settings ----
  propFile(s) { return path.join(s.dir, 'server.properties'); }
  readProps(id) { const f = this.propFile(this.get(id)); return fs.existsSync(f) ? props.parse(fs.readFileSync(f, 'utf8'), isBedrock(this.get(id))) : {}; }
  writeProps(s, p) { const f = this.propFile(s); fs.writeFileSync(f, props.update(fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '', p, isBedrock(s))); }
  readPort(s) { const n = Number(this.readProps(s.cfg.id)['server-port']); return n > 0 && n < 65536 ? n : s.cfg.port; }
  update(id, { config = {}, properties = {} }) {
    const s = this.get(id), m = machine(), c = s.cfg;
    if ('name' in config) { const n = String(config.name).trim().slice(0, 40); if (!n) throw new UserError('The name cannot be empty.'); c.name = n; }
    if ('memoryMb' in config) c.memoryMb = clamp(config.memoryMb, 1024, m.maxServerMb, c.memoryMb);
    if ('cores' in config) c.cores = clamp(config.cores, 1, m.cores, c.cores);
    if ('autoRestart' in config) c.autoRestart = !!config.autoRestart;
    if ('backupHours' in config) c.backupHours = clamp(config.backupHours, 0, 168, 0);
    if ('server-port' in properties) {
      const port = Number(properties['server-port']);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new UserError('The port must be a number from 1024 to 65535.');
      const other = [...this.map.values()].find((x) => x !== s && x.cfg.port === port);
      if (other) throw new UserError(`"${other.cfg.name}" already uses port ${port}.`);
      c.port = port;
    }
    if (Object.keys(properties).length) {
      for (const k of Object.keys(properties)) if (!/^[\w.\-]+$/.test(k)) throw new UserError('That setting name is not valid.');
      this.writeProps(s, properties);
    }
    this.save(s); this.changed(s);
    return { needsRestart: !!s.proc };
  }
  /** Phones and consoles update Minecraft by themselves, and then can only join a server of the same version. */
  async checkUpdate(s) {
    if (!s.cfg.installed) return;
    const now = await (isBedrock(s) ? bedrock.latest() : versions.newestSteady(s.cfg.type)).catch(() => null), next = now && versions.compare(now, s.cfg.version) > 0 ? now : null;
    if (next !== (s.update || null)) { s.update = next; this.changed(s); }
  }
  checkUpdates() { for (const s of this.map.values()) this.checkUpdate(s); }
  hideUpdate(id) { const s = this.get(id); this.setExtra(id, { skipUpdate: s.update }); }
  setExtra(id, patch) { const s = this.get(id); Object.assign(s.cfg, patch); this.save(s); this.changed(s); }
  async remove(id, trash) {
    const s = this.get(id);
    if (s.proc || s.status === 'installing') throw new UserError('Stop the server first.');
    await trash(s.dir);
    this.map.delete(id); this.emit('removed', id);
  }
}

async function portFree(port, udpToo) {
  if (udpToo && !(await udpFree(port))) return false;
  return new Promise((res) => {
    const srv = net.createServer();
    srv.once('error', () => res(false));
    srv.listen({ port, exclusive: true }, () => srv.close(() => res(true)));
  });
}
function udpFree(port) {
  return new Promise((res) => {
    const u = dgram.createSocket('udp4');
    u.once('error', () => { u.close(); res(false); });
    u.bind({ port, exclusive: true }, () => u.close(() => res(true)));
  });
}
module.exports = { Servers, isBedrock, RE_BEDROCK, UserError, machine, portFree, RE };
