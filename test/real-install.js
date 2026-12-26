// Manual check: node test/real-install.js <type> <version>. Downloads the real server and
// boots it up to the EULA message. It never accepts the EULA.
const path = require('path');
process.env.BLOCKDECK_DATA ||= path.join(__dirname, '..', '.testdata', 'real');
const paths = require('../src/main/paths'); paths.ensure();
const { Servers } = require('../src/main/servers');
const versions = require('../src/main/versions');
const procstats = require('../src/main/procstats');
(async () => {
  const [type, want] = process.argv.slice(2);
  const list = await versions.list(type);
  const version = want || list[0].id;
  const m = new Servers();
  const lines = [];
  m.on('log', (_, l) => lines.push(...l.map((x) => x.t)));
  const v = await m.create({ name: `t ${type} ${version}`, type, version, memoryMb: 1024, cores: 2 });
  const s = m.get(v.id);
  s.cfg.port = 30000 + Math.floor(Math.random() * 9000); m.update(v.id, { properties: { 'server-port': s.cfg.port } });
  const t0 = Date.now();
  while (s.status === 'installing') await new Promise((r) => setTimeout(r, 200));
  const tInstall = Date.now() - t0;
  let result = s.status, hint = s.hint;
  if (s.status === 'offline') {
    await m.start(v.id).catch((e) => { result = `${e.code}`; });
    m.eula = () => true; // skip only BlockDeck's own check so the real server gives its answer
    await m.start(v.id);
    await new Promise((r) => m.once('stopped', r));
    await new Promise((r) => setTimeout(r, 200));
  }
  const fs = require('fs');
  console.log(JSON.stringify({ type, version, versions: list.length, build: s.cfg.build, java: s.cfg.javaMajor, launch: s.cfg.launch, installSec: Math.round(tInstall / 1000), appGate: result, realServerSaidEula: lines.some((l) => /agree to the EULA/i.test(l)), eulaFile: fs.existsSync(path.join(s.dir, 'eula.txt')) && /eula=(\w+)/.exec(fs.readFileSync(path.join(s.dir, 'eula.txt'), 'utf8'))?.[1], hint: s.hint || hint }));
  if (!lines.some((l) => /agree to the EULA/i.test(l))) console.log(lines.slice(-12).join('\n'));
  procstats.stop(); process.exit(0);
})().catch((e) => { console.error('FAILED', process.argv.slice(2).join(' '), e); process.exit(1); });
