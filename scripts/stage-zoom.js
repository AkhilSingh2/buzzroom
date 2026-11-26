'use strict';
// Ad-hoc visual probe: loads the display, drives it to a given state, and saves a
// tight crop of the team band so desk/avatar framing can be eyeballed.
const puppeteer = require('puppeteer-core');
const { io } = require('socket.io-client');

const CHROME = process.env.CHROME_PATH
  || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = process.env.PORT || 4000;
const URL = `http://localhost:${PORT}`;
const OUT = process.env.OUT || '/tmp/buzzroom-zoom';

const ack = (socket, event, data) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`ack timeout ${event}`)), 5000);
  socket.emit(event, data, (value) => { clearTimeout(timer); resolve(value); });
});
const control = (host, action, payload = {}) => ack(host, 'host_control', { action, ...payload });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  require('fs').mkdirSync(OUT, { recursive: true });
  const host = io(URL, { transports: ['websocket'], forceNew: true });
  let latest = null;
  host.on('state_update', (s) => { latest = s; });
  await new Promise((r) => host.on('connect', r));
  await ack(host, 'host_auth', { pin: process.env.BUZZROOM_HOST_PIN || 'buzzroom' });
  const extras = await new Promise((r) => host.once('host_extras', r));

  await control(host, 'reset_game');
  await control(host, 'configure_game', {
    dayMode: 1, activeTeamCount: 4, enabledCategoryIds: ['tech', 'general', 'science']
  });

  const names = ['Bug Hunters', 'The Extraordinarily Long Team Name', 'Pixel Pushers', 'QA'];
  const players = [];
  for (const name of names) {
    const p = io(URL, { transports: ['websocket'], forceNew: true });
    await new Promise((r) => p.on('connect', r));
    await ack(p, 'player_auth', { pin: extras.playerPin });
    await ack(p, 'join_team', { playerId: `zoom-${name}`, teamName: name });
    players.push(p);
  }

  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 2 });
  await page.goto(`${URL}/display.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.BuzzStage3D && window.BuzzStage3D.isActive(), { timeout: 25000 });
  await page.evaluate(() => {
    const gate = document.getElementById('sound-gate');
    if (gate) gate.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  });

  await control(host, 'start_game');
  await sleep(1500);

  const cat = Object.values(latest.categories).find((c) => latest.enabledCategoryIds.includes(c.id));
  await control(host, 'pick_question', { categoryId: cat.id, questionId: cat.questions[0].id, timerSeconds: 60 });

  await sleep(1200);
  await page.screenshot({ path: `${OUT}/intro-full.png` });
  await sleep(3000);
  await page.screenshot({ path: `${OUT}/question-full.png` });
  // Bottom band only, where the desks live.
  await page.screenshot({ path: `${OUT}/band.png`, clip: { x: 150, y: 520, width: 1300, height: 380 } });

  // Two teams answer so the reveal shows both a happy and a sad crew.
  players[0].emit('submit_answer', { optionIndex: 0 });
  players[1].emit('submit_answer', { optionIndex: 1 });
  await sleep(1200);
  await page.screenshot({ path: `${OUT}/answered.png` });

  await control(host, 'force_reveal');
  await sleep(3500);
  await page.screenshot({ path: `${OUT}/reveal.png` });

  await control(host, 'open_chance_opt_in');
  for (const p of players) p.emit('chance_vote', { participate: true });
  await sleep(1200);
  await page.screenshot({ path: `${OUT}/chance-optin.png` });

  await control(host, 'close_chance_opt_in');
  await sleep(1200);
  await page.screenshot({ path: `${OUT}/chance-draw.png` });

  // A losing card, so the sad reaction is on screen.
  await control(host, 'pull_chance', { cardId: 'lose-250' });
  await sleep(1600);
  await page.screenshot({ path: `${OUT}/chance-bad.png` });

  console.log('wrote', OUT);
  await browser.close();
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
