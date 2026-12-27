const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bdm-')); process.env.BLOCKDECK_DATA = base;
const paths = require('../src/main/paths'); paths.ensure();
const { Servers, RE } = require('../src/main/servers'), { Mods } = require('../src/main/mods'), { Backups } = require('../src/main/backups'), { Move } = require('../src/main/move'), { Packs, needs, serversDat } = require('../src/main/packs'), { commands, lagProbe } = require('../src/main/controls'), { Automation, tidy } = require('../src/main/automation'), discord = require('../src/main/discord'), updates = require('../src/main/updates'), { zip } = require('../src/main/zip');
const tar = (...a) => execFileSync('C:/Windows/System32/tar.exe', a).toString();
const J = (v, type = 'paper') => ({ type, version: v }), B = { type: 'bedrock', version: '1.26.71.1' };
const m = new Servers(), mods = new Mods(m), backups = new Backups(m), move = new Move(m, backups);
const make = async (o, files = {}) => { m.install = async () => {}; const v = await m.create({ type: 'fabric', version: '1.21.11', eula: true, ...o }), s = m.get(v.id); for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(s.dir, f)), { recursive: true }); fs.writeFileSync(path.join(s.dir, f), t); } s.cfg.installed = true; s.cfg.build = '0.18.4'; s.status = 'offline'; m.save(s); return s; };

test('Minecraft 26 log lines are understood', () => {
  assert.equal(RE.join.exec('[12:00:00 INFO]: System chat: Steve joined the game')[1], 'Steve'); assert.equal(RE.leave.exec('[12:00:00] [Server thread/INFO]: System chat: Steve left the game')[1], 'Steve'); assert.ok(RE.saved.test('[12:00:00 INFO]: System chat: Saved the game'));
  assert.equal(RE.join.exec('[12:00:00 INFO]: System chat: <Bob> ]: Steve joined the game'), null);
});
test('buttons use the wording each version knows', () => {
  assert.deepEqual(commands(J('1.21.11'), 'rule', { rule: 'keepInventory', on: true }), ['gamerule keep_inventory true']); assert.deepEqual(commands(J('1.21.10'), 'rule', { rule: 'keepInventory', on: true }), ['gamerule keepInventory true']); assert.deepEqual(commands(J('26.3'), 'rule', { rule: 'time', on: true }), ['gamerule advance_time false']); assert.deepEqual(commands(B, 'rule', { rule: 'time', on: false }), ['gamerule dodaylightcycle true']);
  assert.deepEqual(commands(B, 'gamemode', { name: 'Big Steve', to: 'creative' }), ['gamemode creative "Big Steve"']); assert.deepEqual(commands(J('26.3'), 'give', { name: 'Steve', item: 'Cooked Beef', amount: 500 }), ['give Steve cooked_beef 64']);
  assert.deepEqual(commands(J('26.3'), 'say', { text: 'hi "all"\nstop', big: true }), ['title @a title {"text":"hi \\"all\\" stop"}']);
  for (const a of [['gamemode', { name: 'a b', to: 'creative' }], ['gamemode', { name: '@a', to: 'creative' }], ['give', { name: 'Steve', item: 'x{nbt}' }], ['time', { to: 'day\nstop' }], ['nope', {}]]) assert.throws(() => commands(J('26.3'), ...a));
});
test('lag is read from both kinds of answer', () => {
  const p = lagProbe(J('26.3')); assert.deepEqual(p.read(['[x INFO]: System chat: Target tick rate: 20.0 per second.', 'Average time per tick: 62.5ms (Target: 50.0ms)']), { ms: 62.5, tps: 16 }); assert.equal(lagProbe(J('1.20.1')).read(['[x INFO]: TPS from last 1m, 5m, 15m: 18.2, 19.9, 20.0']).tps, 18.2); assert.equal(lagProbe(B), null); assert.equal(lagProbe(J('1.20.1', 'fabric')), null);
});
test('automation: warnings, daily restart, empty stop and repeats', async () => {
  const cmds = [], did = []; let now = new Date(2026, 11, 27, 4, 50, 5); const s = { cfg: { id: 'x', auto: tidy({ restartAt: '05:00', emptyStop: 30, tasks: [{ every: 10, run: '/say hi\nstop' }] }) }, status: 'running', players: new Map([['A', 1]]), startedAt: now.getTime() - 5 * 60e3 };
  const a = new Automation({ map: new Map([['x', s]]), command: (_, c) => cmds.push(c), note: () => {}, restart: async () => did.push('restart'), stop: () => did.push('stop') }, () => now); const at = (h, min) => { now = new Date(2026, 11, 27, h, min, 10); a.tick(); a.tick(); };
  at(4, 50); at(4, 55); at(4, 59); assert.deepEqual(cmds, ['say The server restarts in 10 minutes', 'say The server restarts in 5 minutes', 'say hi stop', 'say The server restarts in 1 minute']); at(5, 0); assert.deepEqual(did, ['restart']);
  s.players.clear(); at(6, 0); at(6, 29); assert.deepEqual(did, ['restart']); at(6, 30); assert.deepEqual(did, ['restart', 'stop']);
  assert.deepEqual(tidy({ restartAt: '25:00', emptyStop: 1, tasks: [{ every: 0, run: ' ' }] }), { restartAt: '', emptyStop: 5, withApp: false, tasks: [] });
});
test('Discord: only real webhooks, no pings, link never shown', async () => {
  const url = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_ABCDEFGH-123'; assert.equal(discord.check(` ${url} `), url); for (const bad of ['https://evil.com/api/webhooks/123456789/abcdefghijklmnopqrstuvwxyz', 'http://discord.com/api/webhooks/123456789012/abcdefghijklmnopqrstuvwxyz', '']) assert.throws(() => discord.check(bad));
  const sent = [], post = async (u, o) => { sent.push([u, JSON.parse(o.body)]); return { ok: true, status: 204 }; }, s = await make({ name: 'Disc *o*' }); m.setExtra(s.cfg.id, { discord: { url, players: false } });
  assert.equal(await discord.tell(s, 'join', { who: 'A', count: 1 }, post), false); await discord.tell(s, 'ready', { address: 'a.b' }, post); assert.match(sent[0][1].content, /\*\*Disc \\\*o\\\*\*\* is on\. Join: `a\.b`/); assert.deepEqual(sent[0][1].allowed_mentions, { parse: [] });
  assert.ok(!JSON.stringify(m.view(s)).includes('webhooks')); await assert.rejects(discord.send(url, 'x', async () => ({ ok: false, status: 404 })), /no longer exists/);
});
test('app updates are only offered when newer, from the right place, with a checksum', async () => {
  const r = (tag, o = {}) => async () => ({ tag_name: tag, body: '**New**\n- x\n\n**Install:** y', assets: [{ name: 'BlockDeck-Setup-9.9.9.exe', digest: `sha256:${'a'.repeat(64)}`, browser_download_url: 'https://github.com/Land10110/BlockDeck/releases/download/v9.9.9/BlockDeck-Setup-9.9.9.exe', ...o }] });
  const u = await updates.look('1.4.0', r('v9.9.9')); assert.equal(u.version, '9.9.9'); assert.equal(u.notes, '**New**\n- x'); assert.equal(await updates.look('1.4.0', r('v1.4.0')), null); assert.equal(await updates.look('1.4.0', r('v9.9.9', { digest: null })), null); assert.equal(await updates.look('1.4.0', r('v9.9.9', { browser_download_url: 'https://evil.example/x.exe' })), null);
});
test('friend pack holds the homemade mod, links the rest and lists the server', async () => {
  const s = await make({ name: 'Tuff', type: 'fabric' }, { 'mods/casino.jar': 'homemade' }), p = new Packs(m, mods); p.forFriends = async () => ({ link: [{ name: 'Fabric API', file: 'fabric-api.jar', url: 'https://cdn.modrinth.com/x/fabric-api.jar', size: 5, sha1: '1', sha512: '2' }], own: [{ name: 'casino', file: 'casino.jar' }], skip: ['Geyser'] });
  const r = await p.friendPack(s.cfg.id, 'tuff.example.gg'), f = path.join(base, 'p.zip'); fs.writeFileSync(f, r.data); assert.deepEqual(tar('-tf', f).trim().split(/\r?\n/), ['modrinth.index.json', 'overrides/mods/casino.jar', 'overrides/servers.dat']);
  const ix = JSON.parse(tar('-xOf', f, 'modrinth.index.json')); assert.deepEqual(ix.dependencies, { minecraft: '1.21.11', 'fabric-loader': '0.18.4' }); assert.equal(ix.files[0].path, 'mods/fabric-api.jar'); assert.equal(tar('-xOf', f, 'overrides/mods/casino.jar'), 'homemade'); assert.ok(serversDat('Tuff', 'tuff.example.gg').includes('tuff.example.gg'));
  assert.throws(() => needs({ dependencies: { minecraft: '1.20.1', 'quilt-loader': '1' } }), /does not support/); assert.throws(() => paths.inside(s.dir, '../../evil.jar'), /outside/);
});
test('moving a server keeps its world and settings, and carries nothing that could run a program', async () => {
  const s = await make({ name: 'Move me', memoryMb: 3072, maxPlayers: 7 }, { 'world/level.dat': 'L', 'mods/a.jar': 'A', 'config/a.toml': 'c', 'ops.json': '[]' }); m.setExtra(s.cfg.id, { auto: tidy({ withApp: true, tasks: [{ every: 5, run: 'say hi' }, { every: 5, run: 'op Mallory' }] }), discord: { url: 'https://discord.com/api/webhooks/secret' }, crossplay: { port: 1, token: 'pnx1.secret', files: [] }, launch: { jar: 'server.jar' } });
  const f = path.join(base, 'moved.zip'); await move.export(s.cfg.id, f); const names = tar('-tf', f); assert.ok(!/eula\.txt|(^|\n)\.?\/?blockdeck\.json/.test(names), names); assert.ok(!/secret|pnx1|launch/.test(tar('-xOf', f, 'blockdeck-server.json')));
  assert.deepEqual(await move.inspect(f), { kind: 'blockdeck', name: 'Move me', type: 'fabric', version: '1.21.11' });
  const v = await move.import(f, { eula: true }), n = m.get(v.id); fs.writeFileSync(path.join(n.dir, 'server.jar'), 'fresh'); await move.unpack(n, () => {}); assert.notEqual(v.id, s.cfg.id); assert.equal(fs.readFileSync(path.join(n.dir, 'world/level.dat'), 'utf8'), 'L'); assert.equal(fs.readFileSync(path.join(n.dir, 'mods/a.jar'), 'utf8'), 'A'); assert.equal(fs.readFileSync(path.join(n.dir, 'server.jar'), 'utf8'), 'fresh'); assert.equal(m.readProps(v.id)['max-players'], '7'); assert.equal(Number(m.readProps(v.id)['server-port']), n.cfg.port); assert.equal(n.cfg.memoryMb, 3072); assert.deepEqual(n.cfg.auto, { restartAt: '', emptyStop: 0, withApp: false, tasks: [{ every: 5, run: 'say hi' }] }); assert.equal(n.cfg.from, undefined);
  const evil = path.join(base, 'evil.zip'); fs.writeFileSync(evil, zip([['blockdeck-server.json', JSON.stringify({ name: 'E', type: 'fabric', version: '1.21.11', launch: { exe: 'calc.exe' }, extra: 1 })], ['run.bat', 'calc'], ['server.jar', 'bad'], ['world/level.dat', 'x']])); const e = m.get((await move.import(evil, { eula: true })).id); await move.unpack(e, () => {}); assert.equal(e.cfg.launch, undefined); assert.ok(!fs.existsSync(path.join(e.dir, 'run.bat')) && !fs.existsSync(path.join(e.dir, 'server.jar')));
});
test('own worlds: found inside folders, matched to the edition, old one backed up', async () => {
  const s = await make({ name: 'W' }, { 'world/level.dat': 'old', 'world_nether/x': '1' }), f = path.join(base, 'w.zip'); fs.writeFileSync(f, zip([['My Save/level.dat', 'new'], ['My Save/region/r.0.0.mca', 'r'], ['My Save/session.lock', 'l']])); await move.useWorld(s.cfg.id, f);
  assert.equal(fs.readFileSync(path.join(s.dir, 'world/level.dat'), 'utf8'), 'new'); assert.ok(!fs.existsSync(path.join(s.dir, 'world_nether')) && !fs.existsSync(path.join(s.dir, 'world/session.lock'))); assert.equal(backups.list(s.cfg.id).length, 1); assert.deepEqual(fs.readdirSync(s.dir).filter((x) => x.startsWith('.')), []);
  const b = path.join(base, 'b.mcworld'); fs.writeFileSync(b, zip([['level.dat', 'x'], ['db/CURRENT', 'x']])); await assert.rejects(move.useWorld(s.cfg.id, b), /Bedrock world/); assert.equal(fs.readFileSync(path.join(s.dir, 'world/level.dat'), 'utf8'), 'new');
  await new Promise((r) => setTimeout(r, 1100)); await move.newWorld(s.cfg.id, 'abc'); assert.ok(!fs.existsSync(path.join(s.dir, 'world'))); assert.equal(m.readProps(s.cfg.id)['level-seed'], 'abc');
});
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
