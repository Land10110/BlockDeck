'use strict';
// Things a server does by itself: daily restart, stopping when nobody plays, repeated messages, starting with the app.
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(n)) || 0));
/** Only keep what makes sense, whoever wrote it. */
function tidy(a = {}) {
  return { restartAt: CLOCK.test(a.restartAt || '') ? a.restartAt : '', emptyStop: a.emptyStop ? clamp(a.emptyStop, 5, 1440) : 0, withApp: !!a.withApp, tasks: (Array.isArray(a.tasks) ? a.tasks : []).slice(0, 20).map((t) => ({ every: clamp(t.every, 1, 1440), run: String(t.run || '').replace(/[\r\n]+/g, ' ').trim().replace(/^\//, '').slice(0, 200) })).filter((t) => t.run) };
}
class Automation {
  constructor(servers, now = () => new Date()) { this.servers = servers; this.now = now; this.did = new Map(); }
  start() { this.timer = setInterval(() => this.tick(), 20e3); }
  once(key, stamp) { if (this.did.get(key) === stamp) return false; this.did.set(key, stamp); return true; }
  tick() {
    const d = this.now(), at = (m) => { const t = new Date(d.getTime() + m * 60e3); return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`; }, day = d.toDateString();
    for (const s of this.servers.map.values()) {
      const a = s.cfg.auto, id = s.cfg.id; if (!a) continue;
      if (s.status !== 'running') { s.emptySince = null; continue; }
      if (a.restartAt) {
        for (const m of [10, 5, 1]) if (at(m) === a.restartAt && this.once(`${id}|warn${m}`, day) && s.players.size) this.servers.command(id, `say The server restarts in ${m} minute${m > 1 ? 's' : ''}`);
        if (at(0) === a.restartAt && this.once(`${id}|restart`, day)) { this.servers.note(s, 'Daily restart'); this.servers.restart(id).catch((e) => this.servers.note(s, `Daily restart failed: ${e.message}`, 'error')); continue; }
      }
      if (a.emptyStop) {
        if (s.players.size) s.emptySince = null; else s.emptySince ??= d.getTime();
        if (s.emptySince && d.getTime() - s.emptySince >= a.emptyStop * 60e3) { s.emptySince = null; this.servers.note(s, `Nobody has played for ${a.emptyStop} minutes, so the server is stopping to save power`); this.servers.stop(id); continue; }
      }
      const up = Math.floor((d.getTime() - s.startedAt) / 60e3); a.tasks?.forEach((t, i) => { if (up > 0 && up % t.every === 0 && this.once(`${id}|task${i}`, `${s.startedAt}|${up}`)) this.servers.command(id, t.run); });
    }
  }
  /** Start the servers that are set to come up together with BlockDeck. */
  async withApp() { for (const s of this.servers.map.values()) if (s.cfg.auto?.withApp && s.cfg.installed && !s.proc) await this.servers.start(s.cfg.id).catch((e) => this.servers.note(s, `Could not start by itself: ${e.message}`, 'warn')); }
}
module.exports = { Automation, tidy };
