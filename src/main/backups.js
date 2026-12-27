'use strict';
const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const { tar } = require('./java');
const { UserError, isBedrock } = require('./servers');
const bedrock = require('./bedrock');

// Things the app can download again; leaving them out keeps backups small.
const SKIP = new Set(['libraries', 'versions', 'cache', 'bundler', 'logs', 'crash-reports', 'blockdeck.pid', 'blockdeck.json', 'blockdeck.json.tmp', '.fabric', '.blockdeck']);
const NAME = /^\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d(_[a-z-]+)?\.zip$/;

class Backups {
  constructor(servers) { this.servers = servers; this.busy = new Set(); this.last = new Map(); setInterval(() => this.auto(), 60e3).unref?.(); }
  dir(id) { this.servers.get(id); const d = path.join(paths.backups, id); fs.mkdirSync(d, { recursive: true }); return d; }
  list(id) {
    const d = this.dir(id);
    return fs.readdirSync(d).filter((f) => NAME.test(f)).map((file) => { const st = fs.statSync(path.join(d, file)); return { file, size: st.size, at: st.mtimeMs, auto: file.includes('_auto'), safety: file.includes('_before-') }; }).sort((a, b) => b.at - a.at);
  }
  /** Write a server's own files to a zip, safely even while people are playing. `extra` is [folder, item] pairs. */
  async pack(s, dest, extra = []) {
    const id = s.cfg.id; if (this.busy.has(id)) throw new UserError('A backup is already being made.');
    this.busy.add(id); const part = path.join(paths.tmp, `pack-${id}-${Date.now()}.zip`), stage = `${part}.d`, live = s.status === 'running', skip = extra.length ? new Set(['eula.txt']) : new Set();
    this.onPack?.(s, true);
    try {
      let items;
      if (isBedrock(s)) { if (live) await bedrock.snapshot(s, stage); else if (s.proc) throw new UserError('Wait until the server has finished starting or stopping.'); items = bedrock.backupItems(s, live ? stage : s.dir); }
      else {
        items = fs.readdirSync(s.dir).filter((f) => !SKIP.has(f) && !skip.has(f) && !/\.jar$|^\.(pack|import|world|restore|old)-/.test(f)).map((f) => [s.dir, `./${f}`]);
        if (!items.length) throw new UserError('There is nothing to back up yet.');
        if (live) { const saved = new Promise((r) => { const t = setTimeout(r, 30e3); s.onSaved = () => { clearTimeout(t); s.onSaved = null; r(); }; }); this.servers.command(id, 'save-off'); this.servers.command(id, 'save-all flush'); await saved; }
      }
      // session.lock is held open by the running server and is worthless in a copy.
      await tar(['-a', '-cf', part, '--exclude', 'session.lock', ...[...items, ...extra].flatMap(([d, i]) => ['-C', d, i])]);
      fs.rmSync(dest, { force: true }); try { fs.renameSync(part, dest); } catch { fs.copyFileSync(part, dest); }
    } finally { fs.rmSync(part, { force: true }); fs.rmSync(stage, { recursive: true, force: true }); if (live && s.proc && !isBedrock(s)) this.servers.command(id, 'save-on'); this.onPack?.(s, false); this.busy.delete(id); }
  }
  async create(id, tag = '') {
    const s = this.servers.get(id), d = new Date(), z = (n) => String(n).padStart(2, '0');
    const file = `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}-${z(d.getMinutes())}-${z(d.getSeconds())}${tag ? `_${tag}` : ''}.zip`;
    await this.pack(s, path.join(this.dir(id), file));
    this.last.set(id, Date.now());
    this.servers.note(s, `Backup saved: ${file}`);
    return file;
  }
  file(id, f) { if (!NAME.test(f)) throw new UserError('That backup does not exist.'); const p = path.join(this.dir(id), f); if (!fs.existsSync(p)) throw new UserError('That backup does not exist.'); return p; }
  async restore(id, f) {
    const s = this.servers.get(id), zip = this.file(id, f);
    if (s.proc) throw new UserError('Stop the server before restoring a backup.');
    await this.create(id, 'before-restore');
    if (isBedrock(s)) {
      const tmp = path.join(s.dir, `.restore-${Date.now()}`);
      fs.mkdirSync(tmp);
      try { await tar(['-xf', zip, '-C', tmp]); await bedrock.layOver(tmp, s.dir); }
      finally { fs.rmSync(tmp, { recursive: true, force: true }); }
      this.servers.note(s, `Restored backup ${f}. What you had before is saved as a "before restore" backup.`);
      return;
    }
    const tmp = path.join(s.dir, `.restore-${Date.now()}`), old = path.join(s.dir, `.old-${Date.now()}`);
    fs.mkdirSync(tmp); fs.mkdirSync(old);
    const moved = [];
    try {
      await tar(['-xf', zip, '-C', tmp]);
      for (const item of fs.readdirSync(tmp)) {
        const dest = path.join(s.dir, item);
        if (fs.existsSync(dest)) { fs.renameSync(dest, path.join(old, item)); moved.push(item); }
        fs.renameSync(path.join(tmp, item), dest);
      }
    } catch (e) {
      for (const item of moved) { const dest = path.join(s.dir, item); fs.rmSync(dest, { recursive: true, force: true }); fs.renameSync(path.join(old, item), dest); }
      throw e;
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(old, { recursive: true, force: true }); }
    this.servers.note(s, `Restored backup ${f}. What you had before is saved as a "before restore" backup.`);
  }
  async auto() {
    for (const v of this.servers.list()) {
      if (!v.backupHours || v.status !== 'running') continue;
      const newest = this.last.get(v.id) || Math.max(v.startedAt || 0, this.list(v.id)[0]?.at || 0);
      if (Date.now() - newest < v.backupHours * 3600e3) continue;
      try {
        await this.create(v.id, 'auto');
        for (const b of this.list(v.id).filter((x) => x.auto).slice(v.backupKeep || 10)) fs.rmSync(this.file(v.id, b.file));
      } catch (e) { this.last.set(v.id, Date.now()); this.servers.note(this.servers.get(v.id), `Automatic backup failed: ${e.message}`, 'warn'); }
    }
  }
}
module.exports = { Backups, SKIP };
