'use strict';
// Worldwide access through playit.gg: a small helper program keeps an outgoing connection
// open, and playit.gg gives the server a public address. No router changes are needed.
// Flow taken from the official agent: https://github.com/playit-cloud/playit-agent
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const paths = require('./paths');
const { getJson, download } = require('./net');
const { UserError } = require('./servers');
const { version: VERSION } = require('../../package.json');

const API = process.env.BLOCKDECK_PLAYIT_API || 'https://api.playit.gg';
const AGENT = {
  version: '2.1.1',
  url: 'https://github.com/playit-cloud/playit-agent/releases/download/v2.1.1/playitd-windows-x86_64-signed.exe',
  sha256: '7b39d362b045b929e93c52a389172bfc0f323c4e0578255854391a9478d0b636',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Tunnel extends EventEmitter {
  constructor(servers) {
    super();
    this.servers = servers;
    this.exe = path.join(paths.tunnel, `playitd-${AGENT.version}.exe`);
    this.secretFile = path.join(paths.tunnel, 'playit.toml');
    this.state = { phase: this.secret() ? 'idle' : 'none', claimUrl: null, error: null, tunnels: [], guest: false };
    this.proc = null; this.claim = 0; this.fails = 0;
  }
  set(p) { Object.assign(this.state, p); this.emit('change', this.state); }
  secret() { try { return /secret_key\s*=\s*"([^"]+)"/.exec(fs.readFileSync(this.secretFile, 'utf8'))?.[1] || null; } catch { return null; } }

  async call(route, body, auth = true) {
    const r = await getJson(API + route, { method: 'POST', body, headers: auth ? { Authorization: `Agent-Key ${this.secret()}` } : {} }).catch((e) => {
      if (e.body) { try { return JSON.parse(e.body); } catch { /* not a playit answer */ } }
      throw e;
    });
    if (r.status === 'success') return r.data;
    const why = typeof r.data === 'string' ? r.data : r.data?.message ?? JSON.stringify(r.data);
    const e = new UserError(`playit.gg said no: ${typeof why === 'string' ? why : JSON.stringify(why)}`); e.reason = why; throw e;
  }

  /** Link this PC to the user's playit.gg account. The user approves it in their browser. */
  async connect(open) {
    if (this.secret()) return this.run();
    const mine = ++this.claim;
    this.set({ phase: 'downloading', error: null, claimUrl: null });
    try {
      await this.ensureAgent();
      const code = crypto.randomBytes(5).toString('hex');
      const claimUrl = `https://playit.gg/claim/${code}`;
      let opened = false, misses = 0;
      for (const until = Date.now() + 15 * 60e3; ;) {
        if (mine !== this.claim) return;
        if (Date.now() > until) throw new UserError('The link was not approved in time. Try again.');
        let r;
        // One lost request must not throw away an approval that is waiting in the browser.
        try { r = await this.call('/claim/setup', { code, agent_type: 'self-managed', version: `BlockDeck ${VERSION} (playit ${AGENT.version})` }, false); }
        catch (e) { if (e.reason === 'CodeExpired') throw new UserError('That link ran out. Press Connect to get a new one.'); if (e.reason || (!opened && ++misses > 3)) throw e; await sleep(3000); continue; }
        if (mine !== this.claim) return;
        if (r === 'UserAccepted') break;
        if (r === 'UserRejected') throw new UserError('You declined the link in your browser.');
        if (!opened) { opened = true; this.set({ phase: 'claiming', claimUrl }); open(claimUrl); }
        await sleep(2000);
      }
      // playit.gg can need a moment between "approved" and handing over the key.
      let secret_key;
      for (let n = 1; !secret_key; n++) {
        try { ({ secret_key } = await this.call('/claim/exchange', { code }, false)); }
        catch (e) { if (['UserRejected', 'CodeExpired'].includes(e.reason) || n >= 30) throw e; await sleep(2000); }
        if (mine !== this.claim) return;
      }
      fs.writeFileSync(this.secretFile, `secret_key = "${secret_key}"\n`, { mode: 0o600 });
      this.set({ claimUrl: null });
      await this.run();
    } catch (e) { if (mine === this.claim) this.set({ phase: this.secret() ? 'idle' : 'none', claimUrl: null, error: e.message }); throw e; }
  }
  cancel() { this.claim++; this.set({ phase: this.secret() ? 'idle' : 'none', claimUrl: null, error: null }); }
  async ensureAgent() { if (!fs.existsSync(this.exe)) await download(AGENT.url, this.exe, { hash: { algo: 'sha256', value: AGENT.sha256 } }); }

  async run() {
    if (this.proc || !this.secret()) return;
    this.set({ phase: 'connecting', error: null });
    try { await this.ensureAgent(); } catch (e) { this.set({ phase: 'idle', error: e.message }); throw e; }
    if (this.proc) return;
    // With --ipc stdio the helper quits by itself when BlockDeck goes away.
    const proc = (this.proc = spawn(this.exe, ['--ipc', 'stdio', '--secret-path', this.secretFile, '--log-path', path.join(paths.tunnel, 'playit.log')], { windowsHide: true, cwd: paths.tunnel }));
    const began = Date.now();
    proc.stdout.resume(); proc.stderr.resume(); proc.stdin.on('error', () => {});
    const end = () => {
      if (this.proc !== proc) return;
      this.proc = null; clearInterval(this.poll);
      if (Date.now() - began > 60e3) this.fails = 0;
      if (++this.fails > 5) return this.set({ phase: 'idle', error: 'The tunnel keeps stopping. Check your internet, then press Connect.' });
      this.set({ phase: 'connecting' }); setTimeout(() => this.run().catch(() => {}), 3000 * this.fails);
    };
    proc.on('error', end); proc.on('close', end);
    this.poll = setInterval(() => this.refresh().catch(() => {}), 20e3);
    await this.refresh().catch((e) => this.set({ error: e.message }));
  }
  stop() { const p = this.proc; this.proc = null; clearInterval(this.poll); p?.stdin.end(); if (p) setTimeout(() => p.kill(), 1500).unref?.(); this.set({ phase: this.secret() ? 'idle' : 'none' }); }
  /** Forget the link on this PC. The tunnels stay in the user's playit.gg account. */
  unlink() { this.stop(); fs.rmSync(this.secretFile, { force: true }); for (const s of this.servers.list()) if (s.tunnel) this.servers.setExtra(s.id, { tunnel: false }); this.set({ phase: 'none', tunnels: [], error: null }); }

  async refresh() {
    let d;
    try { d = await this.call('/v1/agents/rundata', {}); }
    catch (e) {
      if (/InvalidAgentKey|AuthRequired|InvalidApiKey|NoLongerValid/.test(JSON.stringify(e.reason ?? ''))) { this.stop(); fs.rmSync(this.secretFile, { force: true }); this.set({ phase: 'none', tunnels: [], error: 'This PC was removed from your playit.gg account. Connect it again.' }); }
      throw e;
    }
    this.agentId = d.agent_id;
    const tunnels = d.tunnels.map((t) => ({ id: t.id, name: t.name, address: t.display_address, port: Number(t.agent_config?.fields?.find((f) => f.name === 'local_port')?.value) || null, problem: t.disabled_reason || null }));
    this.set({ phase: this.proc ? 'online' : this.state.phase, tunnels, pending: d.pending?.length || 0, guest: d.permissions?.account_status === 'guest', error: null });
    return tunnels;
  }
  addressFor(port) { return this.state.tunnels.find((t) => t.port === port && !t.problem)?.address || null; }

  /** Give one server a public address. */
  async open(id) {
    const s = this.servers.get(id), port = this.servers.readPort(s);
    if (!this.secret()) throw new UserError('Connect playit.gg first.');
    if (!this.proc) await this.run();
    let tunnels = await this.refresh();
    if (!tunnels.some((t) => t.port === port)) {
      try {
        await this.call('/v1/tunnels/create', {
          ports: { type: 'tunnel-type', details: 'minecraft-java' },
          origin: { type: 'agent', data: { agent_id: this.agentId, config: { fields: [{ name: 'local_ip', value: '127.0.0.1' }, { name: 'local_port', value: String(port) }] } } },
          enabled: true, alloc: null, name: `blockdeck-${id}`.slice(0, 32), firewall_id: null,
        });
      } catch (e) {
        const manual = new UserError(`playit.gg would not create the address automatically (${typeof e.reason === 'string' ? e.reason : e.message}). Create a "Minecraft Java" tunnel on playit.gg with local port ${port}, and it will show up here.`, 'MANUAL');
        this.servers.setExtra(id, { tunnel: true }); throw manual;
      }
      for (let i = 0; i < 20 && !tunnels.some((t) => t.port === port); i++) { await sleep(1500); tunnels = await this.refresh(); }
    }
    this.servers.setExtra(id, { tunnel: true });
    return this.addressFor(port);
  }
}
module.exports = { Tunnel, AGENT };
