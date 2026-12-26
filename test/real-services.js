// Manual check of live services. Changes nothing on the router and links no account.
const path = require('path');
process.env.BLOCKDECK_DATA ||= path.join(require('os').tmpdir(), 'bdeck');
const paths = require('../src/main/paths'); paths.ensure();
const fs = require('fs'), crypto = require('crypto'), { spawn } = require('child_process');
const { Servers } = require('../src/main/servers'), { Mods } = require('../src/main/mods'), { Tunnel, AGENT } = require('../src/main/tunnel'), upnp = require('../src/main/upnp');
const m = new Servers(); m.install = async () => {}; const mods = new Mods(m);
const checks = {
  async mods() {
    const a = await m.create({ name: 'mods-fabric', type: 'fabric', version: '26.4.1' }), b = await m.create({ name: 'mods-paper', type: 'paper', version: '26.4.1' });
    const s = await mods.search(a.id, 'voice chat'); console.log('fabric search', s.total, s.hits.slice(0, 3).map((h) => h.title));
    const top = (await mods.search(a.id, '')).hits.map((h) => h.title); console.log('top', top.slice(0, 6));
    const r = await mods.install(a.id, 'fabric-api'); const r2 = await mods.install(a.id, 'cloth-config'); console.log('installed', r, r2, mods.list(a.id).map((x) => [x.file, x.size, x.clientToo]));
    console.log('updates', await mods.updates(a.id));
    const p = await mods.search(b.id, ''); console.log('paper', p.total, p.hits.slice(0, 3).map((h) => h.title)); console.log(await mods.install(b.id, p.hits[0].id), mods.list(b.id).map((x) => x.file));
    for (const x of [a, b]) fs.rmSync(m.get(x.id).dir, { recursive: true, force: true });
  },
  async tunnel() {
    const t = new Tunnel(m); await t.ensureAgent(); console.log('agent', fs.statSync(t.exe).size);
    const code = crypto.randomBytes(5).toString('hex');
    console.log('claim/setup ->', await t.call('/claim/setup', { code, agent_type: 'self-managed', version: `BlockDeck 1.0.0 (playit ${AGENT.version})` }, false));
    console.log('claim/exchange before approval ->', await t.call('/claim/exchange', { code }, false).catch((e) => e.message));
    fs.writeFileSync(t.secretFile + '.test', `secret_key = "${'ab'.repeat(32)}"\n`);
    const p = spawn(t.exe, ['--ipc', 'stdio', '--secret-path', t.secretFile + '.test', '--log-path', path.join(paths.tunnel, 'test.log')], { windowsHide: true });
    let out = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
    await new Promise((r) => setTimeout(r, 4000)); console.log('helper alive:', p.exitCode === null, out.slice(0, 300).replace(/[ab]{40,}/g, '***'));
    const closed = new Promise((r) => p.on('close', (c) => r(c))); p.stdin.end(); console.log('helper exits with app, code', await Promise.race([closed, new Promise((r) => setTimeout(() => r('DID NOT EXIT'), 8000))])); p.kill();
    fs.rmSync(t.secretFile + '.test', { force: true });
  },
  async router() { const g = await upnp.findGateway(); console.log('router', g && g.name, g && g.type, 'external ip private?', g && upnp.isPrivate((await upnp.externalIp(g).catch(() => null)) || '')); },
};
(async () => { try { await checks[process.argv[2]](); } catch (e) { console.error('FAILED', e); } process.exit(0); })();
