'use strict';
const { io } = require('socket.io-client');
const PORT = process.env.PORT || 4000;
const URL = `http://127.0.0.1:${PORT}`;
const connect = () => io(URL, { transports: ['websocket'], forceNew: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function once(socket, event, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout: ${event}`)), timeout);
    socket.once(event, (value) => { clearTimeout(timer); resolve(value); });
  });
}
function ack(socket, event, data, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout ack: ${event}`)), timeout);
    socket.emit(event, data, (value) => { clearTimeout(timer); resolve(value); });
  });
}
function waitState(socket, predicate, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off('state_update', listener); reject(new Error('Expected state not received')); }, timeout);
    function listener(value) {
      if (!predicate(value)) return;
      clearTimeout(timer); socket.off('state_update', listener); resolve(value);
    }
    socket.on('state_update', listener);
  });
}
const control = (host, action, payload = {}) => ack(host, 'host_control', { action, ...payload });
function assert(value, message) { if (!value) throw new Error(message); }

async function main() {
  const [display, admin, player] = await Promise.all([
    fetch(`${URL}/display.html`).then((r) => r.text()),
    fetch(`${URL}/admin.html`).then((r) => r.text()),
    fetch(`${URL}/player.html`).then((r) => r.text())
  ]);
  assert(display.includes('reveal-columns') && display.includes('powerup-show-overlay'), 'TV reveal/power-up UI missing');
  assert(admin.includes('btn-reset-setup') && admin.includes('timer-control-panel'), 'Admin reset/timer controls missing');
  assert(player.includes('Enter team name') && !player.includes('Select Team'), 'Name-first player join missing');
  console.log('✓ upgraded display, admin, and one-phone team controller served');

  const host = connect(), team1 = connect(), team2 = connect(), intruder = connect();
  const sockets = [host, team1, team2, intruder];
  await Promise.all(sockets.map((socket) => once(socket, 'connect')));
  const extrasPromise = once(host, 'host_extras');
  assert((await ack(host, 'host_auth', { pin: process.env.BUZZROOM_HOST_PIN || 'buzzroom' })).ok, 'Host auth failed');
  const playerPin = (await extrasPromise).playerPin;
  assert(!(await ack(team1, 'join_team', { playerId: 'captain-one', teamName: 'No PIN' })).ok, 'Join succeeded without the player PIN');
  assert(!(await ack(team1, 'player_auth', { pin: 'nope' })).ok, 'Wrong player PIN accepted');
  for (const socket of [team1, team2, intruder]) {
    assert((await ack(socket, 'player_auth', { pin: playerPin })).ok, 'Player PIN gate rejected the live PIN');
  }
  console.log('✓ player screens are PIN gated');
  await control(host, 'reset_game');
  await control(host, 'configure_game', { dayMode: 1, activeTeamCount: 2, enabledCategoryIds: ['general', 'science'] });

  const joined1 = await ack(team1, 'join_team', { playerId: 'captain-one', teamName: 'Alpha Crew' });
  const joined2 = await ack(team2, 'join_team', { playerId: 'captain-two', teamName: 'Beta Squad' });
  assert(joined1.ok && joined2.ok, 'Name-first team creation failed');
  assert(!(await ack(intruder, 'join_team', { playerId: 'intruder', teamId: joined1.teamId })).ok, 'Connected team accepted a second controller');
  let next = waitState(host, (s) => s.teams.find((t) => t.id === joined2.teamId).connected === false);
  await ack(team2, 'exit_team', {});
  await next;
  assert((await ack(team2, 'join_team', { playerId: 'captain-two', teamId: joined2.teamId })).ok, 'Exited team could not rejoin');
  console.log('✓ teams create by name, enforce one controller, exit, and rejoin');

  next = waitState(host, (s) => s.state === 'CATEGORY_SELECT');
  await control(host, 'start_game');
  await next;
  await control(host, 'rename_team', { teamId: joined1.teamId, name: 'Alpha Legends' });
  await control(host, 'set_avatar', { teamId: joined1.teamId, avatarPreset: 6 });
  next = waitState(host, (s) => s.activeTeamCount === 3 && s.teams.some((t) => t.name === 'Late Joiners'));
  await control(host, 'add_team', { name: 'Late Joiners' });
  let state = await next;
  const late = state.teams.find((t) => t.name === 'Late Joiners');
  assert(late.avatarPreset === 2, 'Automatic avatar preset missing');
  next = waitState(host, (s) => !s.teams.find((t) => t.id === late.id).claimed);
  await control(host, 'kick_team', { teamId: late.id });
  state = await next;
  assert(state.teams.find((t) => t.id === joined1.teamId).avatarPreset === 6, 'Admin avatar override failed');
  console.log('✓ admin can rename, add, kick, and change mascot after start');

  await control(host, 'set_default_timer', { seconds: 12 });
  // Picking a question announces the category first and only then rolls the question,
  // and the timer must not start ticking behind the category card.
  const intro = waitState(host, (s) => s.state === 'CATEGORY_SELECT' && s.questionQueued);
  next = waitState(host, (s) => s.state === 'QUESTION_ACTIVE' && s.timerDuration === 12, 8000);
  await control(host, 'pick_question', { categoryId: 'general', questionId: 'gn-e1', timerSeconds: 12 });
  state = await intro;
  assert(state.currentCategory === 'general', 'Category card does not name the picked category');
  assert(!state.currentQuestion, 'Question leaked on screen during the category card');
  assert(state.timerRemaining === 0, 'Timer started behind the category card');
  state = await next;
  assert(state.timerRemaining > 0, 'Timer did not start with the question');
  console.log('✓ category is announced before the question, timer waits for the question');

  next = waitState(host, (s) => s.state === 'QUESTION_ACTIVE');
  await control(host, 'back_to_categories');
  await control(host, 'pick_question', { categoryId: 'general', questionId: 'gn-m1', skipIntro: true, timerSeconds: 12 });
  await next;
  console.log('✓ host can skip straight past the category card');
  next = waitState(host, (s) => s.timerPaused);
  await control(host, 'pause_timer');
  state = await next;
  const pausedAt = state.timerRemaining;
  await sleep(1100);
  next = waitState(host, (s) => s.timerPaused && s.timerRemaining === pausedAt + 5);
  await control(host, 'adjust_timer', { delta: 5 });
  state = await next;
  await control(host, 'resume_timer');
  team1.emit('submit_answer', { optionIndex: 0 });
  team2.emit('submit_answer', { optionIndex: 1 });
  state = await waitState(host, (s) => s.state === 'REVEAL');
  const alphaResult = state.revealResults.results.find((r) => r.teamId === joined1.teamId);
  const betaResult = state.revealResults.results.find((r) => r.teamId === joined2.teamId);
  assert(alphaResult.answer === 0 && betaResult.answer === 1, 'Per-team reveal answers missing');
  console.log('✓ admin timer pause/adjust/resume and per-team answer reveal work');

  await control(host, 'adjust_score', { teamId: joined2.teamId, delta: 500 });
  await control(host, 'open_chance_opt_in');
  await ack(team1, 'chance_vote', { participate: true });
  await ack(team2, 'chance_vote', { participate: true });
  next = waitState(host, (s) => s.state === 'CHANCE_DRAW');
  await control(host, 'close_chance_opt_in');
  await next;
  next = waitState(host, (s) => s.chancePhase === 'TARGET_SELECT' && s.pendingChanceCard);
  await control(host, 'pull_chance', { cardId: 'steal-100' });
  state = await next;
  assert(state.pendingChanceCard.effect === 'STEAL_POINTS', 'Steal did not wait for team target');
  next = waitState(host, (s) => s.chanceDrawLocked && s.chanceHistory.length === 1);
  const targetResult = await ack(team1, 'select_chance_target', { targetTeamId: joined2.teamId });
  assert(targetResult.ok, 'Team-selected steal target failed');
  await next;
  console.log('✓ Chance steal pauses for the drawing team to choose a target');

  next = waitState(host, (s) => s.chanceDrawerTeamId === joined2.teamId && !s.chanceDrawLocked);
  await control(host, 'advance_chance_draw');
  await next;
  next = waitState(host, (s) => s.chanceDrawLocked && s.teams.find((t) => t.id === joined2.teamId).inventory.length === 1);
  await control(host, 'pull_chance', { cardId: 'double-down' });
  state = await next;
  const power = state.teams.find((t) => t.id === joined2.teamId).inventory[0];
  assert(power.type === 'DOUBLE_NEXT', 'Chance power-up was not banked');
  next = waitState(host, (s) => s.teams.find((t) => t.id === joined2.teamId).inventory.length === 0);
  assert((await ack(team2, 'use_powerup', { itemId: power.id })).ok, 'Team could not activate power-up');
  await next;
  console.log('✓ Chance rewards can be banked and activated from the team controller');

  await control(host, 'reset_game');
  sockets.forEach((socket) => socket.close());
  console.log('\nALL MAJOR UX CHECKS PASSED\n');
}
main().catch((error) => { console.error('\nMAJOR UX CHECK FAILED:', error.message); process.exitCode = 1; });
