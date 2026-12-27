// Drives the real engine with a stand-in server jar and a stand-in playit.gg.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const FAKE = path.join(__dirname, 'fake-server.jar');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-'));
process.env.BLOCKDECK_DATA = base;
let agentKeySeen = null; const tunnels = [];
const mock = http.createServer((q, r) => {
  let b = ''; q.on('data', (d) => (b += d)).on('end', () => {
    const body = JSON.parse(b), ok = (data) => r.end(JSON.stringify({ status: 'success', data }));
    if (q.url === '/claim/setup') { assert.equal(body.agent_type, 'self-managed'); mock.polls = (mock.polls || 0) + 1; if (mock.polls === 2) { r.statusCode = 502; return r.end('bad gateway'); } return ok(mock.polls < 3 ? 'WaitingForUserVisit' : 'UserAccepted'); }
    if (q.url === '/claim/exchange' && !mock.early) { mock.early = true; return r.end(JSON.stringify({ status: 'fail', data: 'NotAccepted' })); }
    if (q.url === '/claim/exchange') return ok({ secret_key: 'ab'.repeat(32) });
    agentKeySeen = q.headers.authorization;
    if (q.url === '/v1/tunnels/create') {
      // The live service refuses any other shape with "failed to parse body".
      if (body.protocol?.type !== 'tunnel-type' || body.endpoint?.details?.region !== 'global' || body.ports) { r.statusCode = 400; return r.end(JSON.stringify({ status: 'error', data: { type: 'validation', message: 'failed to parse body' } })); }
      const type = body.protocol.details, id = `t${tunnels.length + 1}`;
      tunnels.push({ id, name: body.name, tunnel_type: type, display_address: type === 'minecraft-java' ? 'cool-name.joinmc.link' : 'phone-friends.tun.ply.gg:64589', agent_config: body.origin.data.config }); return ok({ id });
    }
    if (q.url === '/v1/tunnels/list') return ok({ tunnels: tunnels.map((x) => ({ id: x.id, tunnel_type: x.tunnel_type, nethernet_token: x.tunnel_type === 'nethernet' ? 'pnx1.a.b' : null, origin: { details: { config_data: x.agent_config } } })) });
    if (q.url === '/v1/agents/rundata') return ok({ agent_id: 'agent-1', tunnels, pending: [], notices: [], permissions: { account_status: 'verified' } });
    r.statusCode = 404; r.end('{}');
  });
});
const until = async (fn, ms = 15000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('timed out: ' + fn); await new Promise((r) => setTimeout(r, 40)); } };

test('engine', async (t) => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  process.env.BLOCKDECK_PLAYIT_API = `http://127.0.0.1:${mock.address().port}`;
  const paths = require('../src/main/paths'); paths.ensure();
  const javaHome = path.join(path.dirname(require('child_process').execFileSync('where', ['java']).toString().split(/\r?\n/)[0]), '..');
  fs.symlinkSync(fs.realpathSync(process.env.TEST_JAVA_HOME || javaHome), path.join(paths.java, 'java-25'), 'junction');
  const { Servers, machine } = require('../src/main/servers');
  const { Backups } = require('../src/main/backups'), { Mods } = require('../src/main/mods'), { Tunnel } = require('../src/main/tunnel');
  const bedrock = require('../src/main/bedrock');
  const procstats = require('../src/main/procstats'), files = require('../src/main/files');
  const m = new Servers(), backups = new Backups(m), mods = new Mods(m);
  const text = []; m.on('log', (_, l) => text.push(...l));
  m.install = async () => {};
  const v = await m.create({ name: 'My  Tést!', type: 'paper', version: '26.4.1', memoryMb: 1024, cores: 2, maxPlayers: 5, difficulty: 'hard' });
  const s = m.get(v.id);
  fs.copyFileSync(FAKE, path.join(s.dir, 'server.jar'));
  Object.assign(s.cfg, { installed: true, launch: { jar: 'server.jar' }, javaMajor: 25 }); s.status = 'offline'; m.save(s);
  m.update(v.id, { properties: { 'server-port': 31877 } });

  await t.test('will not start until the EULA is accepted', async () => { await assert.rejects(m.start(v.id), { code: 'EULA' }); m.acceptEula(v.id); assert.equal(m.eula(s), true); });
  await t.test('starts with the chosen RAM and cores', async () => {
    await m.start(v.id); await until(() => s.status === 'running');
    await until(() => text.some((l) => /max heap/.test(l.t)));
    assert.match(text.find((l) => /max heap/.test(l.t)).t, /max heap 10\d\d MB, cpus 2/);
    await new Promise((r) => setTimeout(r, 600));
    const mask = require('child_process').execFileSync('powershell', ['-NoProfile', '-Command', `[long](Get-Process -Id ${s.proc.pid}).ProcessorAffinity`]).toString().trim();
    if (machine().cores > 2) assert.equal(mask, '3');
  });
  await t.test('a second start is refused', async () => { await assert.rejects(m.start(v.id), /already on/); });
  await t.test('console, players and chat spoofing', async () => {
    m.command(v.id, '/say hi\nstop'); await until(() => text.some((l) => l.t.includes('ran: say hi stop'))); assert.equal(s.status, 'running');
    m.command(v.id, 'test-join Steve'); await until(() => s.players.has('Steve'));
    m.command(v.id, 'test-chat <Bob> ]: Alex joined the game'); m.command(v.id, 'test-leave Steve'); await until(() => !s.players.size);
    m.command(v.id, 'test-warn'); await until(() => text.some((l) => l.k === 'warn' && /keep up/.test(l.t)));
  });
  await t.test('live CPU and RAM', async () => { await until(() => s.stats.length >= 1); assert.ok(s.stats[0].mb > 20 && s.stats[0].cpu > 0 && s.stats[0].cpu <= 100, JSON.stringify(s.stats[0])); });
  await t.test('backup while running, then restore', async () => {
    const f = await backups.create(v.id);
    assert.ok(text.some((l) => l.k === 'cmd' && l.t === 'save-all flush'));
    await assert.rejects(backups.restore(v.id, f), /Stop the server/);
    await m.stop(v.id); assert.equal(s.status, 'offline');
    const level = path.join(s.dir, 'world', 'level.dat');
    fs.writeFileSync(level, 'griefed'); await new Promise((r) => setTimeout(r, 1100)); await backups.restore(v.id, f);
    assert.equal(fs.readFileSync(level, 'utf8'), 'level-one'); assert.ok(fs.existsSync(path.join(s.dir, 'server.jar')));
    assert.equal(backups.list(v.id).filter((b) => b.safety).length, 1);
    assert.deepEqual(fs.readdirSync(s.dir).filter((x) => /^\.(old|restore)/.test(x)), []);
    await assert.rejects(backups.restore(v.id, '../../x.zip'), /does not exist/);
  });
  await t.test('port already taken gives a clear message', async () => {
    const srv = require('net').createServer(); await new Promise((r) => srv.listen(31877, r));
    await assert.rejects(m.start(v.id), { code: 'PORT' }); assert.equal(s.status, 'offline'); await new Promise((r) => srv.close(r));
  });
  await t.test('restarts itself after a crash', async () => {
    await m.start(v.id); await until(() => s.status === 'running'); const pid = s.proc.pid;
    m.command(v.id, 'test-crash'); await until(() => s.status === 'crashed'); await until(() => text.some((l) => l.k === 'error' && /boom/.test(l.t)));
    await until(() => s.status === 'running' && s.proc.pid !== pid);
  });
  await t.test('playit.gg link survives a lost request and a slow approval, then gives an address', async () => {
    const tun = new Tunnel(m); tun.ensureAgent = async () => {}; let opened = null;
    tun.run = async function () { this.proc = { stdin: { end() {} }, kill() {} }; await this.refresh(); };
    await tun.connect((u) => (opened = u));
    assert.match(opened, /^https:\/\/playit\.gg\/claim\/[0-9a-f]{10}$/);
    assert.equal(await tun.open(v.id), 'cool-name.joinmc.link'); assert.equal(agentKeySeen, `Agent-Key ${'ab'.repeat(32)}`);
    assert.equal(await tun.open(v.id), 'cool-name.joinmc.link'); assert.equal(tunnels.length, 1);
    tun.unlink(); assert.equal(tun.secret(), null);
  });
  await t.test('add-on files and the file editor stay in their folder', async () => {
    const jar = path.join(base, 'x.jar'); fs.writeFileSync(jar, 'x'); mods.addLocal(v.id, [jar]);
    mods.toggle(v.id, 'x.jar', false); assert.equal(mods.list(v.id)[0].enabled, false); mods.toggle(v.id, 'x.jar.disabled', true); assert.equal(mods.list(v.id)[0].enabled, true);
    assert.throws(() => mods.toggle(v.id, '..\\server.jar', false)); assert.throws(() => files.read(s.dir, '../../../secret.txt'), /outside/);
  });
  await t.test('Bedrock server', async () => {
    const b = await m.create({ name: 'Phone; friends', type: 'bedrock', version: '26.71', cores: 2, whitelist: true }), x = m.get(b.id);
    assert.ok(b.port >= 19132); assert.equal(m.readProps(b.id)['server-name'], 'Phone friends'); assert.equal(m.readProps(b.id)['allow-list'], 'true');
    try { fs.linkSync(process.execPath, path.join(x.dir, 'bedrock_server.exe')); } catch { fs.copyFileSync(process.execPath, path.join(x.dir, 'bedrock_server.exe')); }
    fs.copyFileSync(path.join(__dirname, 'fake-bedrock.js'), path.join(x.dir, 'fake.js'));
    Object.assign(x.cfg, { installed: true, launch: { exe: 'bedrock_server.exe', args: ['fake.js'] } }); x.status = 'offline'; m.checkUpdate = async () => {};
    await assert.rejects(m.start(b.id), { code: 'EULA' }); m.acceptEula(b.id);
    await assert.rejects(Servers.prototype.install.call(m, b.id, { type: 'paper', version: '26.4.1' }), /cannot switch/);
    await m.start(b.id); await until(() => x.status === 'running'); await until(() => fs.existsSync(path.join(x.dir, 'keys', 'server_identity_key.pem')));
    assert.ok(text.some((l) => /threads 2 name Phone friends/.test(l.t)));
    m.command(b.id, 'test-line [2026-12-26 18:31:00:481 INFO] Player connected: Big Steve, xuid: 253541'); await until(() => x.players.has('Big Steve'));
    bedrock.setAdmin(x, '253541', true); bedrock.invite(x, 'Alex Y', true); assert.deepEqual(bedrock.people(x), { admins: [{ name: 'Big Steve', xuid: '253541' }], invited: [{ name: 'Alex Y' }] });
    fs.mkdirSync(path.join(x.dir, 'behavior_packs', 'vanilla'), { recursive: true }); fs.mkdirSync(path.join(x.dir, 'behavior_packs', 'my pack')); fs.writeFileSync(path.join(x.dir, 'behavior_packs', 'my pack', 'a.json'), '1');
    const f = await backups.create(b.id); await m.stop(b.id);
    fs.writeFileSync(path.join(x.dir, 'worlds', 'world', 'level.dat'), 'griefed'); fs.rmSync(path.join(x.dir, 'behavior_packs', 'my pack'), { recursive: true });
    await new Promise((r) => setTimeout(r, 1100)); await backups.restore(b.id, f);
    assert.equal(fs.readFileSync(path.join(x.dir, 'worlds', 'world', 'level.dat'), 'utf8'), 'level-one');
    assert.equal(fs.readFileSync(path.join(x.dir, 'worlds', 'world', 'db', '000003.log'), 'utf8'), 'GOOD');
    assert.deepEqual(fs.readdirSync(path.join(x.dir, 'behavior_packs')).sort(), ['my pack', 'vanilla']);
    const u = require('dgram').createSocket('udp4'); await new Promise((r) => u.bind(x.cfg.port, r)); await assert.rejects(m.start(b.id), { code: 'PORT' }); await new Promise((r) => u.close(r));
    // Same port number as the Java server on purpose: each must keep its own address.
    const tun = new Tunnel(m); fs.writeFileSync(tun.secretFile, 'secret_key = "' + 'ab'.repeat(32) + '"'); tun.run = async function () { this.proc = { stdin: { end() {} }, kill() {} }; };
    x.cfg.port = 31877; m.writeProps(x, { 'server-port': 31877 });
    assert.equal(await tun.open(b.id), 'phone-friends.tun.ply.gg'); assert.equal(tun.addressFor(31877, false), 'cool-name.joinmc.link'); assert.deepEqual(tunnels.map((q) => q.tunnel_type), ['minecraft-java', 'nethernet-with-signaling']); tun.unlink();
    m.map.delete(b.id);
  });
  await t.test('crossplay: settings for Geyser, its own address, and a taken port', async () => {
    const { Crossplay } = require('../src/main/crossplay'), cross = new Crossplay(m, mods); m.envFor = async (x) => cross.env(x);
    assert.deepEqual(cross.env(s), {}); m.setExtra(v.id, { crossplay: { port: 31990, files: [] } });
    assert.equal(cross.env(s).GEYSER_BEDROCK_SIGNALING_MODE, 'builtin'); assert.equal(cross.env(s).GEYSER_BEDROCK_PORT, '31990');
    tunnels.length = 0; const tun = new Tunnel(m); fs.writeFileSync(tun.secretFile, 'secret_key = "' + 'ab'.repeat(32) + '"'); tun.run = async function () { this.proc = { stdin: { end() {} }, kill() {} }; };
    assert.equal(await tun.open(v.id, true), 'phone-friends.tun.ply.gg'); assert.equal(tunnels[0].tunnel_type, 'nethernet'); assert.equal(tunnels[0].name, `blockdeck ${v.id} bedrock`);
    assert.equal(cross.env(s).GEYSER_BEDROCK_SIGNALING_NXS_TOKEN, 'pnx1.a.b'); assert.equal(cross.env(s).GEYSER_BEDROCK_SIGNALING_MODE, 'hybrid');
    assert.ok(!JSON.stringify(m.view(s)).includes('pnx1'), 'the token must not reach the page'); tun.unlink();
    if (s.proc) await m.stop(v.id); const u = require('dgram').createSocket('udp4'); await new Promise((r) => u.bind(31990, r)); await m.start(v.id); await until(() => s.status === 'running'); assert.ok(text.some((l) => l.k === 'warn' && /Port 31990/.test(l.t))); await new Promise((r) => u.close(r));
    m.command(v.id, 'test-chat <Bob> ]: Registered with the external signaling service'); m.command(v.id, 'test-chat [Geyser] ok'); await until(() => text.some((l) => /\[Geyser\] ok/.test(l.t))); assert.equal(s.crossReady, false);
    m.command(v.id, 'test-chat [Geyser-Spigot] Registered with the external signaling service'); await until(() => s.crossReady);
    m.setExtra(v.id, { crossplay: { ...s.cfg.crossplay, paused: true } }); assert.deepEqual(cross.env(s), {}); m.setExtra(v.id, { crossplay: null }); await m.stop(v.id);
  });
  await t.test('changing version brings ready mods along and only turns the others off', async () => {
    const dir = mods.ctx(v.id).dir; for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f)); for (const f of ['good-1.jar', 'old.jar', 'mine.jar', 'off-1.jar.disabled']) fs.writeFileSync(path.join(dir, f), f);
    const ver = (n) => ({ project_id: n, files: [{ primary: true, filename: `${n}-2.jar` }] }), steps = [];
    const fake = Object.assign(Object.create(mods), { plan: async () => ({ ready: [{ file: 'good-1.jar', name: 'Good', enabled: true, version: ver('good') }, { file: 'off-1.jar.disabled', name: 'Off', enabled: false, version: ver('off') }], missing: [{ file: 'old.jar', name: 'Old', enabled: true }], unknown: [{ file: 'mine.jar', name: 'Mine', enabled: true }] }), installVersion: async (i, p, x, old) => { fs.rmSync(path.join(dir, old)); fs.writeFileSync(path.join(dir, `${p}-2.jar`), 'new'); } });
    m.install = async (i, c) => { steps.push('install'); s.cfg.version = c.version; }; const realB = backups.create.bind(backups); const b = { create: async (...a) => { steps.push('backup'); return realB(...a); } };
    const r = await require('../src/main/upgrade')({ servers: m, mods: fake, backups: b, crossplay: null })(v.id, { type: 'paper', version: '26.5' });
    assert.deepEqual(steps, ['backup', 'install']); assert.deepEqual(r.off, ['Old', 'Mine']); assert.deepEqual(fs.readdirSync(dir).sort(), ['good-2.jar', 'mine.jar.disabled', 'off-2.jar.disabled', 'old.jar.disabled']);
    await assert.rejects(require('../src/main/upgrade')({ servers: m, mods: fake, backups: { create: async () => { throw new Error('disk full'); } }, crossplay: null })(v.id, { type: 'paper', version: '26.6' }), /disk full/); assert.equal(s.cfg.version, '26.5');
  });
  await t.test('reloading finds the server again', async () => { await m.stop(v.id); const again = new Servers(); again.load(); assert.equal(again.list().find((q) => q.id === v.id).name, 'My  Tést!'); });
  procstats.stop(); mock.close();
  await new Promise((r) => setTimeout(r, 300)); fs.rmSync(path.join(paths.java, 'java-25')); fs.rmSync(base, { recursive: true, force: true });
});
