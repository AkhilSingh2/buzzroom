'use strict';
/* Boots a throwaway server on a spare port with its own snapshot file, runs the
   socket-level test suites against it, and shuts it down. */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

const root = path.join(__dirname, '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

function run(file, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(__dirname, file)], { cwd: root, env, stdio: 'inherit' });
    child.on('exit', (code) => resolve(code || 0));
  });
}

async function waitForHealth(url, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { if ((await fetch(`${url}/healthz`)).ok) return; } catch (_) {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('server did not become healthy');
}

(async () => {
  const port = await freePort();
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'buzzroom-')), 'state.json');
  const env = { ...process.env, PORT: String(port), BUZZROOM_STATE_FILE: stateFile, TEST_URL: `http://127.0.0.1:${port}` };
  const server = spawn(process.execPath, [path.join(root, 'server.js'), '--fresh'], { cwd: root, env, stdio: ['ignore', 'ignore', 'inherit'] });
  let code = 1;
  try {
    await waitForHealth(env.TEST_URL);
    code = await run('validate-bank.js', env)
      || await run('smoke-test.js', env)
      || await run('reconnect-test.js', env);
  } catch (err) {
    console.error(err.message);
  } finally {
    server.kill('SIGKILL');
  }
  process.exit(code);
})();
