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
const { UserError, isBedrock } = require('./servers');
const { version: VERSION } = require('../../package.json');

const API = process.env.BLOCKDECK_PLAYIT_API || 'https://api.playit.gg';
const AGENT = {
  version: '2.1.1',
  url: 'https://github.com/playit-cloud/playit-agent/releases/download/v2.1.1/playitd-windows-x86_64-signed.exe',
  sha256: '7b39d362b045b929e93c52a389172bfc0f323c4e0578255854391a9478d0b636',
};
// Reasons playit.gg gives, in plain words.
const WHY = {
  RequiresVerifiedAccount: 'Verify your email address on playit.gg first, then try again.',
  RequiresPlayitPremium: 'playit.gg only offers this with its paid plan.',
  'account over port limit': 'Your playit.gg account has no free addresses left. Delete one you do not use on playit.gg.',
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
    const tunnels = d.tunnels.map((t) => ({ id: t.id, name: t.name, address: t.display_address, bedrock: /^nethernet/.test(t.tunnel_type || ''), port: Number(t.agent_config?.fields?.find((f) => f.name === 'local_port')?.value) || null, problem: t.disabled_reason || null }));
    const waiting = d.pending || [];
    this.set({ phase: this.proc ? 'online' : this.state.phase, tunnels, pending: waiting.length, waitingNames: waiting.map((t) => t.name), approve: waiting.some((t) => t.status_msg === 'waiting for user'), guest: d.permissions?.account_status === 'guest', error: null });
    return tunnels;
  }
  /** The tunnel that belongs to this server. A Java and a Bedrock server can share a port number, so check both. */
  match(port, bedrock) { return this.state.tunnels.find((t) => t.port === port && t.bedrock === bedrock && !t.problem) || null; }
  addressFor(port, bedrock = false) {
    const a = this.match(port, bedrock)?.address;
    // Bedrock players always use 19132, where playit.gg answers. The number it shows carries the game.
    return a ? (bedrock ? a.replace(/:\d+$/, '') : a) : null;
  }

  /** Geyser signs in to playit.gg with its tunnel's own token. It is as private as a password. */
  async geyserToken(port) {
    const { tunnels } = await this.call('/v1/tunnels/list', {});
    const t = tunnels.find((x) => x.tunnel_type === 'nethernet' && Number(x.origin?.details?.config_data?.fields?.find((f) => f.name === 'local_port')?.value) === port);
    return t?.nethernet_token || null;
  }
  /** A plain public address for one port of this PC, used to hand out texture packs. */
  async openPort(port, name, what) {
    if (!this.secret()) throw new UserError('Connect playit.gg on the Worldwide tab first. Then friends anywhere can download your pack.');
    if (!this.proc) await this.run(); await this.refresh();
    if (!this.match(port, false) && !this.state.waitingNames.includes(name)) await this.call('/v1/tunnels/create', { name, protocol: { type: 'raw-ports', details: { port_type: 'tcp', port_count: 1, software_description: what } }, origin: { type: 'agent', data: { agent_id: null, config: { fields: [{ name: 'local_ip', value: '127.0.0.1' }, { name: 'local_port', value: String(port) }] } } }, endpoint: { type: 'region', details: { region: 'global', port: null } }, enabled: true }).catch((e) => { throw new UserError(WHY[e.reason] || `playit.gg would not create an address for the pack (${typeof e.reason === 'string' ? e.reason : e.message}).`); });
    for (let n = 0; n < 20 && !this.match(port, false) && !this.state.approve; n++) { await sleep(1500); await this.refresh(); }
    if (!this.match(port, false)) throw new UserError(this.state.approve ? 'playit.gg wants you to approve this address. Open playit.gg, approve it, then try again.' : 'playit.gg is still preparing the address. Try again in a minute.');
    return this.addressFor(port);
  }
  /** Give one server a public address. `cross` is the Bedrock door of a Java server. */
  async open(id, cross = false) {
    const s = this.servers.get(id), port = cross ? s.cfg.crossplay?.port : this.servers.readPort(s);
    if (!port) throw new UserError('Turn on crossplay first.');
    if (!this.secret()) throw new UserError('Connect playit.gg first.');
    if (!this.proc) await this.run();
    const bedrock = cross || isBedrock(s), type = cross ? 'nethernet' : bedrock ? 'nethernet-with-signaling' : 'minecraft-java';
    await this.refresh();
    const name = `blockdeck ${id}`.slice(0, 50) + (cross ? ' bedrock' : '');
    if (!this.match(port, bedrock) && !this.state.waitingNames.includes(name)) {
      try {
        await this.call('/v1/tunnels/create', {
          name,
          protocol: { type: 'tunnel-type', details: type },
          origin: { type: 'agent', data: { agent_id: null, config: { fields: [{ name: 'local_ip', value: '127.0.0.1' }, { name: 'local_port', value: String(port) }] } } },
          endpoint: { type: 'region', details: { region: 'global', port: null } },
          enabled: true,
        });
      } catch (e) {
        const why = typeof e.reason === 'string' ? e.reason : null;
        this.servers.setExtra(id, { tunnel: true });
        if (WHY[why]) throw new UserError(WHY[why]);
        throw new UserError(`playit.gg would not create the address automatically (${why || e.message}). On playit.gg, create a "${type}" tunnel with local port ${port}, and it will show up here.`, 'MANUAL');
      }
      for (let n = 0; n < 20 && !this.match(port, bedrock) && !this.state.approve; n++) { await sleep(1500); await this.refresh(); }
    }
    this.servers.setExtra(id, { tunnel: true });
    if (cross) this.servers.setExtra(id, { crossplay: { ...s.cfg.crossplay, token: await this.geyserToken(port) } });
    return this.addressFor(port, bedrock);
  }
}
module.exports = { Tunnel, AGENT };
