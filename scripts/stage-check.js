'use strict';

/* Drives a real Chrome through the show so the 3D stage, the module graph and the
   GLB cast are verified end to end. Captures console errors, failed requests and
   a screenshot of every beat into /tmp/buzzroom-shots. */

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const { io } = require('socket.io-client');

const URL = process.env.TEST_URL || 'http://localhost:4000';
const CHROME = process.env.CHROME_PATH ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOTS = process.env.SHOT_DIR || '/tmp/buzzroom-shots';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function emit(socket, event, payload) {
  return new Promise((resolve) => socket.emit(event, payload, resolve));
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const file of fs.readdirSync(SHOTS)) fs.unlinkSync(path.join(SHOTS, file));

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
      '--no-sandbox', '--window-size=1600,900']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 900 });

  const errors = [];
  const failedRequests = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (error) => errors.push(`PAGEERROR: ${error.message}`));
  page.on('requestfailed', (req) => failedRequests.push(`${req.url()} — ${req.failure().errorText}`));
  page.on('response', (res) => {
    if (res.status() >= 400) failedRequests.push(`${res.url()} — HTTP ${res.status()}`);
  });

  // The page holds a websocket open forever, so network-idle never fires.
  console.log('  loading display...');
  await page.goto(`${URL}/display.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(
    () => window.BuzzStage3D && window.BuzzStage3D.isActive(),
    { timeout: 25000 }
  ).catch(() => console.log('  WARNING: stage never reported active'));
  // The audio gate dims the whole screen until a real click unlocks Web Audio.
  await page.evaluate(() => {
    const gate = document.getElementById('sound-gate');
    if (gate) gate.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  });
  console.log('  display loaded');

  // Host drives the show while the display is watched.
  const host = new (require('events').EventEmitter)();
  const hostSocket = io(URL, { transports: ['websocket'] });
  // These land before the ack callbacks resolve, so latch them continuously
  // rather than racing to attach a one-shot listener afterwards.
  let latestExtras = null;
  let latestState = null;
  hostSocket.on('host_extras', (payload) => { latestExtras = payload; });
  hostSocket.on('state_update', (payload) => { latestState = payload; });

  await new Promise((resolve) => hostSocket.once('connect', resolve));
  await emit(hostSocket, 'host_auth', { pin: process.env.BUZZROOM_HOST_PIN || 'buzzroom' });
  await emit(hostSocket, 'host_control', { action: 'reset_game' });
  await wait(300);
  const extras = latestExtras;
  if (!extras) throw new Error('never received host_extras');
  console.log(`  host ready, player PIN ${extras.playerPin}`);

  // Seat a few teams so the arena is populated.
  const players = [];
  for (let i = 0; i < 4; i += 1) {
    const playerId = `stage-check-${i}`;
    const socket = io(URL, { transports: ['websocket'], auth: { playerId }, forceNew: true });
    await new Promise((resolve) => socket.once('connect', resolve));
    await emit(socket, 'player_auth', { pin: extras.playerPin });
    const joined = await emit(socket, 'join_team', {
      playerId,
      teamName: ['Bug Hunters', 'The Extraordinarily Long Team Name', 'Pixel Pushers', 'QA'][i]
    });
    players.push({ socket, teamId: joined.teamId });
  }

  const shots = [];
  async function beat(name, settle = 2200) {
    await wait(settle);
    const file = path.join(SHOTS, `${String(shots.length + 1).padStart(2, '0')}-${name}.png`);
    await page.screenshot({ path: file });
    shots.push(file);
    console.log(`  shot: ${path.basename(file)}`);
  }

  await beat('lobby', 4500);

  await emit(hostSocket, 'host_control', { action: 'configure_game', dayMode: 1, activeTeamCount: 4 });
  await emit(hostSocket, 'host_control', { action: 'start_game' });
  await beat('categories');

  const state = latestState;
  const catId = Object.keys(state.categories)[0];
  await emit(hostSocket, 'host_control', { action: 'open_category', categoryId: catId });
  await beat('category-picked', 1200);

  const qId = state.categories[catId].questions[0].id;
  await emit(hostSocket, 'host_control', {
    action: 'pick_question', categoryId: catId, questionId: qId, timerSeconds: 60
  });
  await beat('question');

  players[0].socket.emit('submit_answer', { optionIndex: 0 });
  players[1].socket.emit('submit_answer', { optionIndex: 1 });
  await beat('answering', 1800);

  await emit(hostSocket, 'host_control', { action: 'force_reveal' });
  await beat('reveal', 4200);

  await emit(hostSocket, 'host_control', { action: 'open_chance_opt_in' });
  for (const player of players) player.socket.emit('chance_vote', { participate: true });
  await beat('chance-optin', 1800);

  await emit(hostSocket, 'host_control', { action: 'close_chance_opt_in' });
  await beat('chance-draw', 1500);

  // Run the whole queue so the summary beat is reached.
  for (let i = 0; i < players.length; i += 1) {
    const drew = await emit(hostSocket, 'host_control', { action: 'pull_chance', cardId: 'bonus-100' });
    if (!drew || !drew.ok) break;
    await wait(1200);
    await emit(hostSocket, 'host_control', { action: 'advance_chance_draw' });
  }
  await beat('chance-summary', 2500);

  await emit(hostSocket, 'host_control', { action: 'end_chance_bowl' });
  await beat('leaderboard');

  // Did the 3D stage actually come up, and is the cast on screen?
  const diag = await page.evaluate(() => ({
    stageActive: !!(window.BuzzStage3D && window.BuzzStage3D.isActive()),
    three: !!window.THREE,
    canvasOpacity: getComputedStyle(document.getElementById('stage3d-canvas')).opacity,
    bodyClasses: document.body.className,
    // Confirm the Kenney palette texture actually reached the GPU rather than
    // silently falling back to untextured white.
    cast: (() => {
      const report = { meshes: 0, textured: 0, images: [] };
      const seen = new Set();
      if (!window.__buzzScene) return report;
      window.__buzzScene.traverse((node) => {
        if (!node.isMesh && !node.isSkinnedMesh) return;
        if (!node.material || !node.material.map) return;
        report.meshes += 1;
        const img = node.material.map.image;
        if (img && img.width) {
          report.textured += 1;
          const key = `${img.width}x${img.height}`;
          if (!seen.has(key)) { seen.add(key); report.images.push(key); }
        }
      });
      return report;
    })()
  }));

  await emit(hostSocket, 'host_control', { action: 'reset_game' });
  for (const player of players) player.socket.disconnect();
  hostSocket.disconnect();
  await browser.close();
  host.emit('done');

  console.log('\n--- diagnostics ---');
  console.log(JSON.stringify(diag, null, 2));
  console.log(`\nscreenshots: ${SHOTS}`);

  const modelFailures = failedRequests.filter((f) => /\.glb|\.png|\.js/.test(f));
  if (failedRequests.length) {
    console.log('\n--- failed requests ---');
    for (const f of new Set(failedRequests)) console.log(`  ${f}`);
  }
  if (errors.length) {
    console.log('\n--- console errors ---');
    for (const e of new Set(errors)) console.log(`  ${e}`);
  }

  const ok = diag.stageActive && diag.three && !errors.length && !modelFailures.length;
  console.log(`\n${ok ? 'STAGE CHECK PASSED' : 'STAGE CHECK FAILED'}`);
  process.exit(ok ? 0 : 1);
}

main().catch((error) => {
  console.error('HARNESS ERROR:', error);
  process.exit(1);
});
