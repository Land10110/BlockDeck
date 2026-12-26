'use strict';
// One hidden PowerShell process answers CPU/RAM questions and pins servers to their cores.
// Starting a new PowerShell for every sample would cost more CPU than most servers use.
const { spawn } = require('child_process');
const SCRIPT = `
while (($l = [Console]::In.ReadLine()) -ne $null) {
  $a = $l.Split(' ')
  try {
    $p = [Diagnostics.Process]::GetProcessById([int]$a[1])
    if ($a[0] -eq 'S') { [Console]::Out.WriteLine('S ' + $a[1] + ' ' + [long]$p.TotalProcessorTime.TotalMilliseconds + ' ' + $p.WorkingSet64) }
    elseif ($a[0] -eq 'A') { $p.ProcessorAffinity = [IntPtr][long]$a[2]; [Console]::Out.WriteLine('A ' + $a[1] + ' ' + [long]$p.ProcessorAffinity) }
    elseif ($a[0] -eq 'N') { [Console]::Out.WriteLine('N ' + $a[1] + ' ' + $p.ProcessName) }
    $p.Dispose()
  } catch { [Console]::Out.WriteLine('X ' + $a[1]) }
}`;
let child = null, buf = '', waiting = [];

function start() {
  child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { windowsHide: true });
  const mine = child;
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      waiting.shift()?.(line.split(' '));
    }
  });
  const end = () => { if (child !== mine) return; child = null; buf = ''; for (const w of waiting.splice(0)) w(['X']); };
  child.on('error', end); child.on('close', end); child.stdin.on('error', () => {});
}
function ask(line) {
  if (!child) start();
  return new Promise((res) => { waiting.push(res); child.stdin.write(line + '\n'); });
}
async function sample(pid) {
  const r = await ask(`S ${pid}`);
  return r[0] === 'S' ? { cpuMs: Number(r[2]), rss: Number(r[3]) } : null;
}
/** Limit a process to the first `cores` logical processors. */
async function pin(pid, cores, total) {
  if (cores >= total || total > 63) return true;
  const r = await ask(`A ${pid} ${(1n << BigInt(cores)) - 1n}`);
  return r[0] === 'A';
}
async function nameOf(pid) { const r = await ask(`N ${pid}`); return r[0] === 'N' ? r[2] : null; }
function stop() { child?.stdin.end(); }
module.exports = { sample, pin, nameOf, stop };
