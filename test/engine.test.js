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
    if (q.url === '/v1/tunnels/create') { tunnels.push({ id: 't1', name: body.name, display_address: 'cool-name.joinmc.link', agent_config: body.origin.data.config }); return ok({ id: 't1' }); }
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
  await t.test('reloading finds the server again', async () => { await m.stop(v.id); const again = new Servers(); again.load(); assert.equal(again.list()[0].name, 'My  Tést!'); });
  procstats.stop(); mock.close();
  await new Promise((r) => setTimeout(r, 300)); fs.rmSync(path.join(paths.java, 'java-25')); fs.rmSync(base, { recursive: true, force: true });
});
