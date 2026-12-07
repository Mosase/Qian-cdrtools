'use strict';
// Integration harness for the shared-backend multi-window runtime without a real CDR:
// a fake named-pipe host speaks the CDR protocol, watches pluginWindow registrations,
// delivers spawn entries, and asserts new feature windows register from the SAME
// runtime process — including after a window whose renderer never finishes loading
// (P0-1: the polling loop must survive a stuck window instead of deadlocking).
const net = require('node:net');
const { spawn } = require('node:child_process');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
// Must be a live pid: the runtime exits when its CDR host disappears.
const PID = String(process.pid);
const TOKEN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const PIPE = `\\\\.\\pipe\\CdrTools-${PID}`;
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');

let failures = 0;
const fail = message => { failures++; console.error('FAIL:', message); };

// Runs one child runtime process against a fake CDR host built from `onRequest`, and
// resolves once `check(registered)` is true or `timeoutMs` elapses (a failure).
function runScenario({ label, extraEnv, onRequest, check, timeoutMs }) {
  return new Promise(resolveScenario => {
    const registered = [];
    let settled = false;
    const server = net.createServer(socket => {
      socket.setEncoding('utf8');
      let buffer = '';
      socket.on('data', chunk => {
        buffer += chunk;
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
          let request;
          try { request = JSON.parse(line); } catch { continue; }
          if (request.command === 'pluginWindow') {
            registered.push({ windowKey: request.windowKey, pid: request.runtimePid });
            console.log(`[${label}] registered window`, request.windowKey, 'pid', request.runtimePid);
          }
          const response = onRequest(request, registered) || { ok: true, panel: 'tools', tool: 'group', revision: 1, action: 0, theme: 'light', embedded: false, shortcutError: '' };
          socket.write(JSON.stringify(response) + '\n');
        }
      });
    });

    const child = spawn(ELECTRON, [
      ROOT,
      `--cdr-pid=${PID}`,
      `--cdr-session=${TOKEN}`,
      '--panel=tools', '--tool=group', '--window-key=group',
    ], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...extraEnv } });
    child.stdout.on('data', d => process.stdout.write(`[${label}][runtime] ` + d));
    child.stderr.on('data', d => process.stderr.write(`[${label}][runtime-err] ` + d));

    const finish = failMessage => {
      if (settled) return;
      settled = true;
      if (failMessage) fail(`${label}: ${failMessage}`);
      clearTimeout(deadline);
      clearInterval(watcher);
      try { child.kill(); } catch {}
      server.close(() => resolveScenario());
    };

    const deadline = setTimeout(() => finish('timed out waiting for expected registrations'), timeoutMs);
    const watcher = setInterval(() => { if (check(registered)) finish(); }, 200);

    server.listen(PIPE, () => console.log(`[${label}] fake CDR host listening on`, PIPE));
  });
}

async function scenarioBasicSpawn() {
  let spawnDelivered = false;
  await runScenario({
    label: 'basic-spawn',
    extraEnv: {},
    timeoutMs: 35000,
    onRequest(request, registered) {
      if (request.command === 'pluginState' && registered.length >= 1 && !spawnDelivered) {
        spawnDelivered = true;
        console.log('delivered spawn for ocr');
        return { ok: true, panel: 'tools', tool: 'group', revision: 1, action: 0, theme: 'light', embedded: false, shortcutError: '', spawn: [{ panel: 'ocr', tool: '', windowKey: 'ocr', revision: 7 }] };
      }
    },
    check(registered) {
      const first = registered[0], ocr = registered.find(r => r.windowKey === 'ocr');
      if (!first || !ocr) return false;
      if (first.pid !== ocr.pid) fail('ocr window belongs to a different process — shared backend broken');
      console.log('MULTIWINDOW PASSED: both feature windows share one runtime process');
      return true;
    },
  });
}

// P0-1 regression: a spawned window ('ocr') whose renderer never finishes loading must
// not freeze the shared poll loop. Once the 15s createWindow timeout fires for it, a
// later spawn ('proof') must still register normally.
async function scenarioStuckWindowRecovers() {
  let stuckSpawnDelivered = false, stuckSpawnDeliveredAt = 0, recoverySpawnDelivered = false;
  await runScenario({
    label: 'stuck-window-recovery',
    extraEnv: { CDR_TOOLS_TEST_STUCK_WINDOW: 'ocr' },
    timeoutMs: 45000,
    onRequest(request, registered) {
      if (request.command !== 'pluginState') return;
      if (!stuckSpawnDelivered) {
        stuckSpawnDelivered = true; stuckSpawnDeliveredAt = Date.now();
        console.log('delivered spawn for stuck ocr window');
        return { ok: true, panel: 'tools', tool: 'group', revision: 1, action: 0, theme: 'light', embedded: false, shortcutError: '', spawn: [{ panel: 'ocr', tool: '', windowKey: 'ocr', revision: 7 }] };
      }
      // Give the 15s createWindow timeout (main.js P0-1) time to actually fire before
      // asking for a second window — this is the part that proves the poll loop
      // survived, not just that it kept answering pluginState in the meantime.
      if (!recoverySpawnDelivered && Date.now() - stuckSpawnDeliveredAt > 17000) {
        recoverySpawnDelivered = true;
        console.log('delivered recovery spawn for proof');
        return { ok: true, panel: 'tools', tool: 'group', revision: 1, action: 0, theme: 'light', embedded: false, shortcutError: '', spawn: [{ panel: 'proof', tool: '', windowKey: 'proof', revision: 9 }] };
      }
    },
    check(registered) {
      if (registered.some(r => r.windowKey === 'ocr')) fail('a window whose loadFile never resolves must never reach pluginWindow registration');
      const proof = registered.find(r => r.windowKey === 'proof');
      if (!proof) return false;
      console.log('MULTIWINDOW PASSED: poll loop kept spawning windows after a stuck one timed out');
      return true;
    },
  });
}

// P4-1 fix (1) regression: CDR's Views/pluginState can carry a windows[] entry for a
// key this runtime process has no featureWindows entry for (window recycled here, but
// the pluginClosed notice never landed, or CDR simply hasn't caught up yet). Left
// unreconciled, the next toolbar click PostMessages a stale/HWND-recycled handle and
// does nothing. The poll loop must notice and send back a handle-less pluginClosed so
// Docker.cs's Open() retires the stale entry and respawns instead.
async function scenarioOrphanReconciliation() {
  let sawOrphanClose = false;
  await runScenario({
    label: 'orphan-reconciliation',
    extraEnv: {},
    timeoutMs: 20000,
    onRequest(request, registered) {
      if (request.command === 'pluginClosed' && request.windowKey === 'ghost') {
        if ('handle' in request) fail('orphan reconciliation must send pluginClosed WITHOUT a handle (unconditional removal)');
        else { sawOrphanClose = true; console.log('received orphan pluginClosed for ghost (no handle)'); }
      }
      if (request.command === 'pluginState' && registered.length >= 1) {
        const base = { ok: true, panel: 'tools', tool: 'group', revision: 1, action: 0, theme: 'light', embedded: false, shortcutError: '' };
        // 'ghost' is a key this runtime never spawned a window for — simulates a CDR-side
        // Views entry left over from a window this process already destroyed.
        return { ...base, windows: { group: base, ghost: { ...base, tool: 'ghost' } } };
      }
    },
    check() {
      if (!sawOrphanClose) return false;
      console.log('MULTIWINDOW PASSED: orphan CDR-side window entry triggers a handle-less pluginClosed');
      return true;
    },
  });
}

(async () => {
  await scenarioBasicSpawn();
  await scenarioStuckWindowRecovers();
  await scenarioOrphanReconciliation();
  process.exit(failures ? 1 : 0);
})();
