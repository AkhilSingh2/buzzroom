'use strict';

/* Verifies the sleeping-phone path: a dropped socket must keep its team seat,
   its answers must still count after an automatic reconnect, and the seat must
   only be released once the grace window actually expires. */

const { io } = require('socket.io-client');

const URL = process.env.TEST_URL || 'http://localhost:4000';
const results = [];

function check(name, condition, detail) {
  results.push({ name, pass: !!condition, detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition ? '' : ` — ${detail || ''}`}`);
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function connect(opts) {
  return new Promise((resolve, reject) => {
    const socket = io(URL, { transports: ['websocket'], forceNew: true, ...opts });
    socket.on('state_update', (state) => { socket.latestState = state; });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

function emit(socket, event, payload) {
  return new Promise((resolve) => socket.emit(event, payload, resolve));
}

// Resolves against the state we already hold if it matches, so the harness can't
// race past a broadcast that landed before the listener was attached.
function nextState(socket, predicate, timeout = 4000) {
  if (socket.latestState && (!predicate || predicate(socket.latestState))) {
    return Promise.resolve(socket.latestState);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('state_update', handler);
      reject(new Error('timed out waiting for state'));
    }, timeout);
    function handler(state) {
      if (!predicate || predicate(state)) {
        clearTimeout(timer);
        socket.off('state_update', handler);
        resolve(state);
      }
    }
    socket.on('state_update', handler);
  });
}

// Forces a fresh broadcast, then returns it.
async function freshState(host, predicate, timeout = 4000) {
  host.latestState = null;
  await emit(host, 'host_control', { action: 'update_settings', sfx: true });
  return nextState(host, predicate, timeout);
}

async function main() {
  const host = await connect({});
  const extras = new Promise((resolve) => host.once('host_extras', resolve));
  const auth = await emit(host, 'host_auth', { pin: process.env.BUZZROOM_HOST_PIN || 'buzzroom' });
  check('host auth accepted', auth && auth.ok, JSON.stringify(auth));

  const hostInfo = await extras;
  check('host receives player PIN privately', !!hostInfo.playerPin, JSON.stringify(hostInfo));
  check('host receives player join URL', /player\.html$/.test(hostInfo.joinUrl || ''), hostInfo.joinUrl);

  const publicState = await freshState(host);
  check('player PIN is NOT in the public state', publicState.playerPin === undefined);
  check('player join URL is NOT in the public state', publicState.joinUrl === undefined);
  check('audience URL IS in the public state', /audience\.html$/.test(publicState.audienceUrl || ''));

  await emit(host, 'host_control', { action: 'reset_game' });
  await wait(150);

  // --- PIN gate -----------------------------------------------------------
  const playerId = 'test-player-1';
  let player = await connect({ auth: { playerId } });

  const blocked = await emit(player, 'join_team', { playerId, teamName: 'Grace Test' });
  check('join is refused without the PIN', blocked && !blocked.ok && blocked.needPin, JSON.stringify(blocked));

  const badPin = await emit(player, 'player_auth', { pin: '0000-nope' });
  check('wrong PIN is rejected', badPin && !badPin.ok, JSON.stringify(badPin));

  const goodPin = await emit(player, 'player_auth', { pin: hostInfo.playerPin });
  check('correct PIN is accepted', goodPin && goodPin.ok, JSON.stringify(goodPin));

  const joined = await emit(player, 'join_team', { playerId, teamName: 'Grace Test' });
  check('join succeeds after PIN', joined && joined.ok, JSON.stringify(joined));
  const teamId = joined.teamId;

  // --- the phone goes to sleep -------------------------------------------
  player.disconnect();
  await wait(400);

  const state = await freshState(host, null, 6000).catch(() => null);
  const seatDuringSleep = (state ? state.teams : []).find((t) => t.id === teamId);
  check('team stays connected through the grace window', seatDuringSleep && seatDuringSleep.connected === true,
    JSON.stringify(seatDuringSleep));
  check('team is flagged as awaiting reconnect', seatDuringSleep && seatDuringSleep.awaitingReconnect === true,
    JSON.stringify(seatDuringSleep));
  check('seat is marked rejoinable while asleep', seatDuringSleep && seatDuringSleep.rejoinable === true,
    JSON.stringify(seatDuringSleep));

  // --- the phone wakes up on a brand new socket ---------------------------
  player = await connect({ auth: { playerId } });
  const restored = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 3000);
    player.once('session_restored', (payload) => { clearTimeout(timer); resolve(payload); });
  });
  check('session is auto-restored without rejoining', restored && restored.teamId === teamId,
    JSON.stringify(restored));

  // --- and its answers must actually count --------------------------------
  await emit(host, 'host_control', { action: 'configure_game', teamCount: 4, dayMode: 1 });
  await emit(host, 'host_control', { action: 'start_game' });
  const hostState = await nextState(host, (s) => s.state === 'CATEGORY_SELECT', 4000);
  const catId = Object.keys(hostState.categories)[0];
  await emit(host, 'host_control', { action: 'open_category', categoryId: catId });

  const picked = await nextState(host, (s) => !!s.categoryPickedAt, 3000).catch(() => null);
  check('picking a category stamps the reveal beat', !!picked, 'no categoryPickedAt');

  const qId = hostState.categories[catId].questions[0].id;
  await emit(host, 'host_control', { action: 'pick_question', categoryId: catId, questionId: qId, timerSeconds: 30 });
  await nextState(host, (s) => s.state === 'QUESTION_ACTIVE', 4000);

  player.emit('submit_answer', { optionIndex: 1 });
  const answered = await nextState(host, (s) => s.answerStatus && s.answerStatus[teamId] === 'answered', 4000)
    .catch(() => null);
  check('answer from the reconnected socket is counted', !!answered,
    'server ignored the answer — session rebind failed');

  // --- a truly dead phone eventually loses the seat -----------------------
  if (process.env.TEST_GRACE_EXPIRY === '1') {
    player.disconnect();
    const graceMs = Number(process.env.BUZZROOM_PRESENCE_GRACE_MS || 75000);
    console.log(`  waiting ${Math.round(graceMs / 1000)}s for the grace window to expire...`);
    const dropped = await nextState(host, (s) => {
      const team = s.teams.find((t) => t.id === teamId);
      return team && team.connected === false;
    }, graceMs + 15000).catch(() => null);
    check('team is released once the grace window expires', !!dropped, 'seat was never released');
  }

  await emit(host, 'host_control', { action: 'reset_game' });
  host.disconnect();
  if (player.connected) player.disconnect();

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => {
  console.error('TEST HARNESS ERROR:', error);
  process.exit(1);
});
