'use strict';
// Gives the texture packs on this PC a web address, so friends anywhere can download them while joining.
// playit.gg carries only the game itself on a Minecraft address and refuses downloads, so this goes through a free
// Cloudflare quick tunnel: no account and no router changes. Only texture.js can be reached through it.
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const paths = require('./paths');
const { download } = require('./net');

const HELPER = {
  version: '2026.12.2',
  url: 'https://github.com/cloudflare/cloudflared/releases/download/2026.12.2/cloudflared-windows-amd64.exe',
  sha256: '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264',
};
const ADDRESS = /https:\/\/[a-z0-9]+(?:-[a-z0-9]+)+\.trycloudflare\.com/;

class Sender {
  /** `command` replaces the real helper in tests. */
  constructor(command = null) { this.command = command; this.exe = path.join(paths.tunnel, `cloudflared-${HELPER.version}.exe`); this.pid = path.join(paths.tunnel, 'cloudflared.pid'); this.url = null; this.proc = null; this.opening = null; }
  /** Start sending from a port of this PC. Gives the address; the same one for as long as it runs. */
  open(port, say = () => {}) { if (this.url) return Promise.resolve(this.url); return (this.opening ||= this.begin(port, say).finally(() => { this.opening = null; })); }
  async begin(port, say) {
    if (!this.command && !fs.existsSync(this.exe)) { say('Downloading the helper that sends textures to your friends (53 MB, only once)'); await download(HELPER.url, this.exe, { hash: { algo: 'sha256', value: HELPER.sha256 } }); }
    await this.sweep(); fs.mkdirSync(paths.tunnel, { recursive: true }); const none = path.join(paths.tunnel, 'cloudflared.yml'); fs.writeFileSync(none, ''); // so a set-up of the user's own is never read
    const [exe, ...args] = this.command || [this.exe, 'tunnel', '--config', none, '--no-autoupdate', '--metrics', '127.0.0.1:0', '--url', `http://127.0.0.1:${port}`];
    const proc = (this.proc = spawn(exe, args, { windowsHide: true, cwd: paths.tunnel, stdio: ['ignore', 'pipe', 'pipe'] })); if (proc.pid) fs.writeFileSync(this.pid, String(proc.pid));
    return new Promise((res, rej) => {
      let text = '', url = null; const late = setTimeout(() => fail('no answer from Cloudflare'), 40e3);
      const fail = (why) => { clearTimeout(late); if (this.proc === proc) { this.proc = null; this.url = null; fs.rmSync(this.pid, { force: true }); this.lost?.(); } proc.kill(); rej(new Error(why)); };
      const hear = (d) => { if (this.url && this.proc === proc) return; text = (text + d).slice(-20000); url ||= ADDRESS.exec(text)?.[0]; if (url && /Registered tunnel connection/.test(text)) { clearTimeout(late); this.url = url; res(url); } };
      proc.stdout.on('data', hear); proc.stderr.on('data', hear); proc.on('error', (e) => fail(e.message)); proc.on('close', () => fail(/429|Too Many Requests/.test(text) ? 'Cloudflare is busy' : 'the helper stopped'));
    });
  }
  /** A helper left behind by a crash would keep an old address alive. */
  async sweep() { let p; try { p = Number(fs.readFileSync(this.pid, 'utf8')); } catch { return; } fs.rmSync(this.pid, { force: true }); if (p > 0 && !this.command) await new Promise((r) => execFile('taskkill', ['/F', '/FI', `PID eq ${p}`, '/FI', `IMAGENAME eq ${path.basename(this.exe)}`], { windowsHide: true }, () => r())); }
  stop() { const p = this.proc; this.proc = null; this.url = null; if (p) { p.kill(); fs.rmSync(this.pid, { force: true }); } }
}
module.exports = { Sender, HELPER, ADDRESS };
