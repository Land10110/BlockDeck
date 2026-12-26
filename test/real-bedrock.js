// Manual check with Mojang's real Bedrock server. Running it means you accept the Minecraft EULA.
const path = require('path'), fs = require('fs'), os = require('os');
process.env.BLOCKDECK_DATA ||= path.join(os.tmpdir(), 'bdeck-real-b');
const paths = require('../src/main/paths'); paths.ensure();
const { Servers } = require('../src/main/servers'), { Backups } = require('../src/main/backups'), bedrock = require('../src/main/bedrock'), procstats = require('../src/main/procstats'), upnp = require('../src/main/upnp');
const m = new Servers(), backups = new Backups(m), text = []; m.on('log', (_, l) => text.push(...l.map((x) => x.t)));
const until = async (f, ms = 60000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out ' + f); await new Promise((r) => setTimeout(r, 100)); } };
const t0 = Date.now(), say = (...a) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s`, ...a);
(async () => {
  const v = await m.create({ name: 'Bạn bè', type: 'bedrock', version: '1.26.70.3', cores: 2, maxPlayers: 5, difficulty: 'normal', whitelist: true, eula: true }), s = m.get(v.id);
  await until(() => s.status !== 'installing'); say('installed 1.26.70.3:', s.status, s.hint || '', '| port', s.cfg.port);
  m.writeProps(s, { 'server-port': (s.cfg.port = 19160), 'enable-lan-visibility': false });
  await m.start(v.id); await until(() => s.status === 'running' || s.status === 'crashed'); say('state', s.status);
  await until(() => s.update !== undefined, 8000).catch(() => {}); say('newer version noticed:', s.update);
  const join = async (host) => fetch(`http://${host}:19160/v1/join`, { signal: AbortSignal.timeout(4000) }).then((r) => r.json()).then((j) => `${j.name} ${j.version} max ${j.maxPlayers}`).catch((e) => e.message);
  say('answers on this PC:', await join('127.0.0.1'), '| on Wi-Fi address:', await join(await upnp.lanIp()));
  bedrock.invite(s, 'Steve Two', true); m.command(v.id, 'allowlist reload'); m.command(v.id, 'time set day'); await until(() => text.some((l) => /Set the time/.test(l))).catch(() => {});
  const f = await backups.create(v.id); say('live backup', f, backups.list(v.id)[0].size, 'bytes'); await until(() => text.some((l) => /world are resumed/.test(l)));
  await until(() => s.stats.length); say('stats', s.stats.at(-1));
  await m.stop(v.id); say('stopped', s.status, '| identity key kept:', fs.existsSync(path.join(s.dir, 'keys', 'server_identity_key.pem')));
  await m.install(v.id, { type: 'bedrock', version: await bedrock.latest() }); say('updated to', s.cfg.version, '| name', m.readProps(v.id)['server-name'], '| invited', bedrock.people(s).invited.map((x) => x.name), '| difficulty', m.readProps(v.id).difficulty, '| world kept', fs.existsSync(path.join(s.dir, 'worlds', 'world', 'level.dat')));
  await backups.restore(v.id, f); await m.start(v.id); await until(() => s.status === 'running' || s.status === 'crashed'); say('starts on the restored world:', s.status, await join('127.0.0.1'));
  await m.stop(v.id); say('errors in log:', text.filter((l) => / ERROR\]/.test(l))); procstats.stop(); fs.rmSync(paths.base, { recursive: true, force: true, maxRetries: 5 }); process.exit(0);
})().catch((e) => { console.log('FAILED', e, text.slice(-15).join('\n')); for (const s of m.map.values()) s.proc?.kill(); process.exit(1); });
