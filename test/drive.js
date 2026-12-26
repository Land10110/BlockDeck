// Opens the real app against a throwaway folder and drives it over the DevTools protocol.
// node test/drive.js <steps.js> [exe]
const { spawn } = require('child_process'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), shots = path.join(root, '.testdata', 'shots'); fs.mkdirSync(shots, { recursive: true });
const port = 9300 + Math.floor(Math.random() * 500), exe = process.argv[3] || path.join(root, 'node_modules/electron/dist/electron.exe');
const app = spawn(exe, [...(process.argv[3] ? [] : [root]), ...(process.env.INSPECT ? ['--inspect=9788'] : []), `--remote-debugging-port=${port}`], { env: { ...process.env, BLOCKDECK_DEBUG: '1' } });
let log = ''; app.stdout.on('data', (d) => (log += d)); app.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  let t; for (let i = 0; i < 60 && !t; i++) { await sleep(250); t = (await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => [])).find((x) => x.type === 'page'); }
  if (!t) throw new Error('app did not open: ' + log);
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let n = 0; const wait = new Map(), problems = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) wait.get(m.id)?.(m); else if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') problems.push(m.params.entry.text + ' ' + (m.params.entry.url || '')); };
  const cdp = (method, params = {}) => new Promise((r) => { const id = ++n; wait.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  await cdp('Runtime.enable'); await cdp('Log.enable');
  const js = async (code) => { const r = await cdp('Runtime.evaluate', { expression: `(async()=>{${code}})()`, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception.description); return r.result.result.value; };
  const d = { js, sleep, cdp, problems,
    shot: async (name) => { await sleep(250); const r = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(r.result.data, 'base64')); },
    click: (text, sel = 'button,[role=tab],a,label') => js(`const e=[...document.querySelectorAll(${JSON.stringify(sel)})].filter(x=>x.offsetParent!==null||x.closest('dialog')).find(x=>x.textContent.trim().startsWith(${JSON.stringify(text)}));if(!e)throw new Error('no button: '+${JSON.stringify(text)});if(e.disabled)throw new Error('disabled: '+${JSON.stringify(text)});e.click()`),
    fill: (sel, v) => js(`const e=document.querySelector(${JSON.stringify(sel)});e.value=${JSON.stringify(v)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))`),
    until: async (code, ms = 20000) => { const s = Date.now(); while (!(await js(`return !!(${code})`))) { if (Date.now() - s > ms) throw new Error('timed out: ' + code); await sleep(100); } },
    text: (sel) => js(`return document.querySelector(${JSON.stringify(sel)})?.innerText`) };
  try { await require(path.resolve(process.argv[2]))(d); } catch (e) { console.log('STEP FAILED', e.message); await d.shot('failure'); process.exitCode = 1; }
  console.log('page errors:', problems.length ? problems : 'none'); if (log.trim()) console.log('app log:', log.split('\n').filter((l) => !/DevTools listening|^\s*$/.test(l)).slice(0, 12).join('\n'));
  app.kill(); process.exit();
})().catch((e) => { console.error(e); app.kill(); process.exit(1); });
