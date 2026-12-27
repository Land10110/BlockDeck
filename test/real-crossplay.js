// Manual check with real servers, Geyser and (with "playit") the linked playit.gg account.
// Running it means you accept the Minecraft EULA. node test/real-crossplay.js <type> <version> [newer version] [playit]
const path = require('path'), fs = require('fs'), os = require('os');
const [type, version, newer, withPlayit] = process.argv.slice(2);
const home = path.join(os.homedir(), 'BlockDeck'); process.env.BLOCKDECK_DATA = path.join(os.tmpdir(), `bdeck-x-${type}`);
const paths = require('../src/main/paths'); paths.ensure();
for (const j of ['java-21', 'java-25']) if (fs.existsSync(path.join(home, 'java', j)) && !fs.existsSync(path.join(paths.java, j))) fs.cpSync(path.join(home, 'java', j), path.join(paths.java, j), { recursive: true });
const { Servers } = require('../src/main/servers'), { Mods } = require('../src/main/mods'), { Backups } = require('../src/main/backups'), { Tunnel } = require('../src/main/tunnel'), { Crossplay } = require('../src/main/crossplay'), procstats = require('../src/main/procstats');
const m = new Servers(), mods = new Mods(m), backups = new Backups(m), tunnel = new Tunnel(m), cross = new Crossplay(m, mods), changeVersion = require('../src/main/upgrade')({ servers: m, mods, backups, crossplay: cross });
m.envFor = async (s) => cross.env(s); const text = []; m.on('log', (_, l) => text.push(...l.map((x) => x.t)));
const t0 = Date.now(), say = (...a) => console.log(`${((Date.now() - t0) / 1000).toFixed(0)}s`, ...a), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 90000) => { const t = Date.now(); while (!(await f())) { if (Date.now() - t > ms) return false; await sleep(200); } return true; };
const join = (u) => fetch(`${u}/v1/join`, { signal: AbortSignal.timeout(9000) }).then(async (r) => `${r.status} ${(await r.text()).slice(0, 130)}`).catch((e) => e.cause?.code || e.message);
const users = () => { try { return require('child_process').execFileSync('powershell', ['-NoProfile', '-Command', `@(Get-Process playitd* -EA 0 | ? { $_.Path -like '${home}*' }).Count`]).toString().trim() !== '0'; } catch { return false; } };
let made = null;
const finish = async (code) => { for (const s of m.map.values()) { s.stopping = true; s.proc?.kill(); } if (made) { try { await tunnel.call('/tunnels/delete', { tunnel_id: made }); await sleep(1500); await tunnel.refresh(); say('test tunnel deleted; left:', tunnel.state.tunnels.map((t) => t.name)); } catch (e) { say('COULD NOT DELETE TUNNEL', made, e.message); } } tunnel.stop(); procstats.stop(); await sleep(2500); fs.rmSync(paths.base, { recursive: true, force: true, maxRetries: 5 }); process.exit(code); };
(async () => {
  const v = await m.create({ name: `x ${type}`, type, version, memoryMb: 1536, cores: 3, eula: true }), s = m.get(v.id); m.writeProps(s, { 'view-distance': 4, 'simulation-distance': 4, 'level-type': 'minecraft:flat' });
  await until(() => s.status !== 'installing'); say('installed', type, version, s.status, s.hint || '');
  const pick = type === 'fabric' ? ['lithium'] : ['chunky']; for (const p of pick) await mods.install(v.id, p); fs.writeFileSync(path.join(mods.ctx(v.id).dir, 'homemade.jar.disabled'), 'not on modrinth');
  const e = await cross.enable(v.id); say('crossplay added', e.added, 'port', s.cfg.crossplay.port, '| files', mods.list(v.id).map((x) => x.file));
  const run = async (label) => { text.length = 0; await m.start(v.id); await until(() => s.status !== 'starting'); await until(() => text.some((l) => /Started Geyser|Geyser.*(error|fail)/i.test(l)), 40000); say(label, s.status, '|', text.filter((l) => /geyser|floodgate|signaling/i.test(l) && !/set from environment|Loading|Enabling|update/i.test(l)).map((l) => l.replace(/^.*?\]: /, '')).slice(0, 7)); say('  settings refused:', text.filter((l) => /does not match any config/.test(l)).length, '| errors:', text.filter((l) => /ERROR\]/.test(l)).slice(0, 3)); say('  phone at home sees:', await join(`http://127.0.0.1:${s.cfg.crossplay.port}`)); };
  await run('started');
  if (withPlayit) {
    const theirs = users(); if (theirs) { say('your own server is online: using the helper it already runs'); tunnel.run = async function () { this.proc = { stdin: { end() {} }, kill() {} }; }; }
    {
      fs.copyFileSync(path.join(home, 'tunnel', 'playit.toml'), tunnel.secretFile); if (fs.existsSync(path.join(home, 'tunnel', path.basename(tunnel.exe)))) fs.copyFileSync(path.join(home, 'tunnel', path.basename(tunnel.exe)), tunnel.exe);
      const guard = setInterval(() => { if (!theirs && users()) { say('you started a server: stopping my helper'); tunnel.stop(); clearInterval(guard); } }, 3000);
      const addr = await tunnel.open(v.id, true); made = tunnel.match(s.cfg.crossplay.port, true)?.id; say('public address given:', !!addr, '| token received:', !!s.cfg.crossplay.token, '| restart needed:', (await cross.state(v.id)).needsRestart);
      await m.stop(v.id); await run('restarted with playit'); await until(() => s.crossReady, 20000); say('registered with playit:', s.crossReady); let r = ''; await until(async () => /^200/.test((r = await join(`https://${addr}:19132`))), 60000); say('phone anywhere sees:', r); clearInterval(guard);
    } }
  if (newer && newer !== '-') { const r = await changeVersion(v.id, { type, version: newer }); say(`moved to ${s.cfg.version}`, r, mods.list(v.id).map((x) => x.file)); await run('started after update'); }
  await m.stop(v.id); say('stopped', s.status); await finish(0);
})().catch(async (e) => { console.log('FAILED', e, text.slice(-12).join('\n')); await finish(1); });
