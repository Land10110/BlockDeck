const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib'), http = require('http');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bds-')); process.env.BLOCKDECK_DATA = base; const paths = require('../src/main/paths'); paths.ensure();
const { Servers } = require('../src/main/servers'), { Backups } = require('../src/main/backups'), { PlayerSaves, nbt, glance, thin } = require('../src/main/playersaves'), { Texture, sha1 } = require('../src/main/texture'), { zip } = require('../src/main/zip'), props = require('../src/main/properties');
const m = new Servers(), backups = new Backups(m); m.install = async () => {};
const make = async (o) => { const v = await m.create({ name: 's', type: 'fabric', version: '1.21.11', eula: true, ...o }), s = m.get(v.id); s.cfg.installed = true; s.status = 'offline'; return s; };
// a tiny writer for player files
const S = (t) => { const b = Buffer.from(t), n = Buffer.alloc(2); n.writeUInt16BE(b.length); return Buffer.concat([n, b]); }, I = (v) => { const b = Buffer.alloc(4); b.writeInt32BE(v); return b; }, D = (v) => { const b = Buffer.alloc(8); b.writeDoubleBE(v); return b; }, F = (v) => { const b = Buffer.alloc(4); b.writeFloatBE(v); return b; }, tag = (k, n, v) => Buffer.concat([Buffer.from([k]), S(n), v]), END = Buffer.from([0]);
const player = (n, level = 3) => zlib.gzipSync(Buffer.concat([Buffer.from([10, 0, 0]), tag(9, 'Inventory', Buffer.concat([Buffer.from([10]), I(n ? 1 : 0), ...(n ? [tag(8, 'id', S('minecraft:diamond')), tag(3, 'count', I(n)), END] : [])])), tag(3, 'XpLevel', I(level)), tag(5, 'Health', F(20)), tag(9, 'Pos', Buffer.concat([Buffer.from([6]), I(3), D(10.7), D(64), D(-3.2)])), tag(8, 'Dimension', S('minecraft:the_nether')), tag(12, 'x', Buffer.concat([I(1), D(1)])), END]));
const U = '11111111-2222-3333-4444-555555555555';

test('player files are read, and damaged ones are noticed', () => {
  assert.deepEqual(glance(player(5)), { items: 5, kinds: 1, level: 3, health: 10, place: [10, 64, -4], world: 'the nether' }); assert.throws(() => nbt(player(5).subarray(0, 40))); assert.throws(() => nbt(Buffer.from('hello')));
});
test('history thins out with age but never loses the newest', () => {
  const now = 1e12, all = []; for (let t = 0; t < 26 * 3600; t += 10) all.push(now - t * 1000); const gone = new Set(thin(all, now)), kept = all.filter((t) => !gone.has(t)); assert.ok(kept.includes(now)); assert.equal(kept.filter((t) => now - t <= 15 * 60e3).length, 91); assert.ok(kept.length > 370 && kept.length < 385, String(kept.length)); assert.deepEqual(thin([now - 8 * 24 * 3600e3], now), [now - 8 * 24 * 3600e3]);
});
test('Paper is told to save players every 200 ticks, whatever its file looks like', async () => {
  const s = await make({ name: 'pa', type: 'paper', version: '26.3' }), p = new PlayerSaves(m, backups), f = path.join(s.dir, 'config', 'paper-global.yml'); assert.deepEqual(p.prepare(s), []); assert.equal(fs.readFileSync(f, 'utf8'), 'player-auto-save:\n  rate: 200\n');
  fs.writeFileSync(f, 'misc:\n  rate: 5\nplayer-auto-save:\n  max-per-tick: -1\n  rate: -1\nproxies:\n  rate: 7\n'); p.prepare(s); assert.equal(fs.readFileSync(f, 'utf8'), 'misc:\n  rate: 5\nplayer-auto-save:\n  max-per-tick: -1\n  rate: 200\nproxies:\n  rate: 7\n'); fs.writeFileSync(f, 'player-auto-save:\n  rate: 100\n'); p.prepare(s); assert.match(fs.readFileSync(f, 'utf8'), /rate: 100/);
});
test('the helper is added to other servers, can be turned off, and turns itself off if Java refuses it', async () => {
  const s = await make({ name: 'fa' }), p = new PlayerSaves(m, backups); assert.deepEqual(p.prepare(s), ['-javaagent:.blockdeck/player-saver.jar=10|.blockdeck/pause']); assert.ok(fs.statSync(path.join(s.dir, '.blockdeck/player-saver.jar')).size > 1000);
  p.pause(s, true); assert.ok(fs.existsSync(path.join(s.dir, '.blockdeck/pause'))); p.pause(s, false); assert.ok(!fs.existsSync(path.join(s.dir, '.blockdeck/pause'))); s.status = 'starting'; p.hear(s, 'Error opening zip file or JAR manifest missing : x'); assert.equal(s.cfg.playerSaves, false); assert.deepEqual(p.prepare(s), []);
  const b = await make({ name: 'be', type: 'bedrock', version: '1.26.71.1' }); assert.deepEqual(p.prepare(b), []);
});
for (const folder of ['playerdata', 'players/data']) test(`saves are kept and put back (${folder})`, async () => {
  const s = await make({ name: 'hi' }), dir = path.join(s.dir, 'world', folder), f = path.join(dir, `${U}.dat`), p = new PlayerSaves(m, backups); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(s.dir, 'usercache.json'), JSON.stringify([{ uuid: U, name: 'Steve' }]));
  const put = (b, ago) => { fs.writeFileSync(f, b); const t = new Date(Date.now() - ago); fs.utimesSync(f, t, t); p.collect(s); }; put(player(64), 60e3); put(player(0), 30e3); put(Buffer.from('half written'), 10e3); p.collect(s);
  const h = p.history(s.cfg.id, U); assert.deepEqual(h.map((x) => x.items), [0, 64]); assert.equal(p.list(s.cfg.id).players[0].name, 'Steve'); put(player(1), 5e3);
  await p.restore(s.cfg.id, U, h[1].at); assert.equal(glance(fs.readFileSync(f)).items, 64); assert.equal(p.history(s.cfg.id, U)[0].items === 1 || p.history(s.cfg.id, U)[0].items === 64, true); assert.ok(p.history(s.cfg.id, U).some((x) => x.items === 1), 'what they had can be undone');
  await assert.rejects(p.restore(s.cfg.id, U, 123), /not there/); await assert.rejects(p.restore(s.cfg.id, '../../x', 1), /not known/);
});
test('own texture pack: a zipped folder is put right, and only packs in use are handed out', async () => {
  const s = await make({ name: 'Tex "x"' }), t = new Texture(m), src = path.join(base, 'My Pack.zip'); fs.writeFileSync(src, zip([['My Pack/pack.mcmeta', '{"pack":{}}'], ['My Pack/assets/a.txt', 'hi'], ['readme.txt', 'x']])); t.reach = () => (t.port ? `127.0.0.1:${t.port}` : null);
  await t.own(s.cfg.id, src); await t.listen(); t.apply(s); const p = m.readProps(s.cfg.id), r = await fetch(p['resource-pack']), b = Buffer.from(await r.arrayBuffer()); assert.equal(r.status, 200); assert.equal(sha1(b), p['resource-pack-sha1']); assert.ok(b.includes('pack.mcmeta') && !b.includes('My Pack/')); assert.equal(JSON.parse(p['resource-pack-prompt']).text, 'Tex "x" uses the texture pack "My Pack".'); assert.equal(p['require-resource-pack'], 'false');
  t.require(s.cfg.id, true); assert.equal(m.readProps(s.cfg.id)['require-resource-pack'], 'true'); const at = `http://127.0.0.1:${t.port}`; for (const u of ['/', '/../blockdeck.json', `/${'a'.repeat(40)}.zip`, `/${p['resource-pack-sha1']}.zip/../x`]) assert.equal((await fetch(at + u)).status, 404); assert.equal((await fetch(p['resource-pack'], { method: 'POST' })).status, 404);
  t.clear(s.cfg.id); assert.equal(m.readProps(s.cfg.id)['resource-pack'], ''); assert.equal((await fetch(`${at}/${p['resource-pack-sha1']}.zip`)).status, 404); t.close(); fs.writeFileSync(src, zip([['x.txt', 'x']])); await assert.rejects(t.own(s.cfg.id, src), /no pack.mcmeta/);
});
test('Bedrock texture packs are switched on for the world', async () => {
  const s = await make({ name: 'bt', type: 'bedrock', version: '1.26.71.1' }), t = new Texture(m), src = path.join(base, 'b.mcpack'); fs.writeFileSync(src, zip([['manifest.json', JSON.stringify({ header: { name: 'Shiny', uuid: U, version: [1, 2, 3] }, modules: [{ type: 'resources' }] })], ['textures/a.png', 'p']]));
  await t.own(s.cfg.id, src); const w = path.join(s.dir, 'worlds/world/world_resource_packs.json'); assert.deepEqual(JSON.parse(fs.readFileSync(w)), [{ pack_id: U, version: [1, 2, 3] }]); assert.ok(fs.existsSync(path.join(s.dir, 'resource_packs', `blockdeck_${U}`, 'manifest.json'))); t.clear(s.cfg.id); assert.deepEqual(JSON.parse(fs.readFileSync(w)), []); assert.ok(!fs.existsSync(path.join(s.dir, 'resource_packs', `blockdeck_${U}`)));
});
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
