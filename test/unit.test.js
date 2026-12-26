const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const props = require('../src/main/properties');
const v = require('../src/main/versions');
const upnp = require('../src/main/upnp');
const { inside } = require('../src/main/paths');
const { RE, RE_BEDROCK } = require('../src/main/servers');
const bedrock = require('../src/main/bedrock');

test('Bedrock log lines, including names with spaces', () => {
  assert.ok(RE_BEDROCK.done.test('[2026-12-26 18:30:57:111 INFO] Server started.'));
  const j = RE_BEDROCK.join.exec('[2026-12-26 18:31:00:481 INFO] Player connected: Big Steve 42, xuid: 2535412345678901');
  assert.deepEqual([j[1], j[2]], ['Big Steve 42', '2535412345678901']);
  assert.equal(RE_BEDROCK.leave.exec('[2026-12-26 18:31:00:481 INFO] Player disconnected: Big Steve 42, xuid: 2535412345678901, pfid: abc')[1], 'Big Steve 42');
});
test('Bedrock settings are written as plain text and cannot be split by ; or a line break', () => {
  const t = props.update('server-name=x\n# note\n', { 'server-name': 'Chào; bạn\nallow-cheats=true' }, true);
  assert.equal(t, 'server-name=Chào bạn allow-cheats=true\n# note\n'); assert.equal(props.parse(t, true)['server-name'], 'Chào bạn allow-cheats=true');
});
test('Bedrock backup lists keep spaces in names', () => {
  assert.deepEqual(bedrock.parseSaved('Bedrock level/db/000003.log:575, Bedrock level/level.dat:3057'), [['Bedrock level/db/000003.log', 575], ['Bedrock level/level.dat', 3057]]);
});

test('properties keep comments, order, unknown keys and special characters', () => {
  const src = '#Minecraft server properties\nmotd=Hi\nlevel-type=minecraft\\:normal\nweird.key=1\n';
  const out = props.update(src, { motd: 'Chào bạn = 100%', pvp: false });
  assert.match(out, /^#Minecraft server properties\nmotd=Ch\\u00e0o b\\u1ea1n = 100%\nlevel-type=minecraft\\:normal\nweird\.key=1\npvp=false\n$/);
  const back = props.parse(out);
  assert.equal(back.motd, 'Chào bạn = 100%'); assert.equal(back['level-type'], 'minecraft:normal');
});
test('a line break in a setting cannot add a second setting', () => {
  assert.equal(props.parse(props.update('', { motd: 'a\nonline-mode=false' }))['online-mode'], undefined);
});
test('versions sort by number across the 1.x and 26.x schemes', () => {
  assert.deepEqual(['1.9.4', '26.4', '1.21.11', '26.4.1', '1.21.2'].sort(v.compare), ['1.9.4', '1.21.2', '1.21.11', '26.4', '26.4.1']);
});
test('NeoForge builds map to the right Minecraft version', () => {
  const m = { '21.1.77': '1.21.1', '21.0.10-beta': '1.21', '26.4.1.5-beta': '26.4.1', '26.4.0.33-beta': '26.4', '20.4.237': '1.20.4', '0.25w14craftmine.3-beta': null, '26.1.0.0-alpha.1+snapshot-1': null };
  for (const [b, mc] of Object.entries(m)) assert.equal(v.neoforgeTarget(b), mc, b);
});
test('file access stays inside the server folder', () => {
  const root = path.resolve('/srv/a');
  assert.equal(inside(root, 'world/level.dat'), path.join(root, 'world', 'level.dat'));
  for (const bad of ['..', '../b', '../a-other/x', 'C:\\Windows\\win.ini', 'x/../../y']) assert.throws(() => inside(root, bad), /outside/);
});
test('joins are read from every log style and cannot be faked in chat', () => {
  for (const l of ['[12:00:00 INFO]: Steve joined the game', '[12:00:00] [Server thread/INFO]: Steve joined the game', '[26Dec2026 12:00:00.000] [Server thread/INFO] [net.minecraft.server.MinecraftServer/]: Steve joined the game'])
    assert.equal(RE.join.exec(l)?.[1], 'Steve', l);
  for (const l of ['[12:00:00 INFO]: <Bob> ]: Steve joined the game', '[12:00:00] [Server thread/INFO]: [Not Secure] <Bob> x]: Steve joined the game']) assert.equal(RE.join.exec(l), null, l);
  assert.ok(RE.done.test('[12:00:00 INFO]: Done (12.345s)! For help, type "help"'));
});
test('router descriptions are parsed and private addresses recognised', () => {
  const xml = '<service><serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType><controlURL>/l3</controlURL></service><service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl/IPConn</controlURL></service>';
  assert.deepEqual(upnp.parseServices(xml, 'http://192.168.1.1:5000/root.xml'), [{ type: 'urn:schemas-upnp-org:service:WANIPConnection:1', url: 'http://192.168.1.1:5000/ctl/IPConn' }]);
  assert.ok(upnp.isPrivate('100.70.1.1') && upnp.isPrivate('192.168.0.5') && !upnp.isPrivate('100.200.1.1') && !upnp.isPrivate('8.8.8.8'));
});
