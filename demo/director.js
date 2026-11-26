'use strict';
/* Demo director: plays the host and four simulated teams against the real game
   logic so the big screen runs a full show on one device. A visitor can take the
   fifth seat from the phone panel; the director never waits on them. */

const bank = require('../questions.json');

const HOST_PIN = 'buzzroom';
const PLAYER_PIN = '2468';
const BOTS = ['Quizzly Bears', 'Pixel Pushers', 'Brainstormers', 'Night Owls'];
const SKILL = { easy: 0.85, medium: 0.6, hard: 0.38 };
const QUESTIONS_PER_SHOW = 10;
const CHANCE_EVERY = 3;
const TIMER_SECONDS = 15;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const emit = (socket, event, data) => new Promise((resolve) => socket.emit(event, data, resolve));
const connected = (socket) => new Promise((resolve) => (socket.connected ? resolve() : socket.once('connect', resolve)));

const answerKey = new Map();
for (const cat of bank.categories) for (const q of cat.questions) answerKey.set(q.id, q);

function shuffle(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

async function start(bus, hooks = {}) {
  const host = bus.connect({});
  let state = null;
  host.on('state_update', (next) => { state = next; });
  await connected(host);
  await emit(host, 'host_auth', { pin: HOST_PIN });
  const control = (action, payload = {}) => emit(host, 'host_control', { action, ...payload });
  const until = async (predicate, timeout) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (state && predicate(state)) return true;
      await wait(150);
    }
    return false;
  };

  const categoryIds = bank.categories.map((c) => c.id);
  await control('configure_game', { dayMode: 1, activeTeamCount: BOTS.length + 1, enabledCategoryIds: categoryIds });

  const bots = [];
  for (const [i, teamName] of BOTS.entries()) {
    const playerId = `demo-bot-${i}`;
    const socket = bus.connect({ auth: { playerId } });
    await connected(socket);
    await emit(socket, 'player_auth', { pin: PLAYER_PIN });
    const joined = await emit(socket, 'join_team', { playerId, teamName });
    bots.push({ socket, teamId: joined && joined.teamId, name: teamName });
    await wait(900);
  }

  await wait(5000);
  await control('start_game');

  const order = shuffle(categoryIds);
  for (let n = 0; n < QUESTIONS_PER_SHOW; n += 1) {
    await wait(2600);
    const catId = order[n % order.length];
    await control('open_category', { categoryId: catId });
    await wait(1800);

    const difficulty = n < 3 ? 'easy' : n < 7 ? 'medium' : 'hard';
    const cat = state.categories[catId];
    const open = cat.questions.filter((q) => !q.used);
    const q = open.find((item) => item.difficulty === difficulty) || open[0];
    if (!q) continue;
    await control('pick_question', { categoryId: catId, questionId: q.id, timerSeconds: TIMER_SECONDS });
    await until((s) => s.state === 'QUESTION_ACTIVE', 8000);

    const key = answerKey.get(q.id);
    for (const bot of bots) {
      const delay = 2500 + Math.random() * (TIMER_SECONDS * 1000 - 5500);
      setTimeout(() => {
        if (!state || state.state !== 'QUESTION_ACTIVE') return;
        const right = Math.random() < (SKILL[key.difficulty] || 0.5);
        const wrong = [0, 1, 2, 3].filter((i) => i !== key.correct);
        bot.socket.emit('submit_answer', { optionIndex: right ? key.correct : pick(wrong) });
      }, delay);
    }

    const revealed = await until((s) => s.state === 'REVEAL', (TIMER_SECONDS + 4) * 1000);
    if (!revealed) await control('force_reveal');
    await wait(7000);

    if ((n + 1) % CHANCE_EVERY === 0) {
      await control('open_chance_opt_in');
      for (const bot of bots) setTimeout(() => bot.socket.emit('chance_vote', { participate: Math.random() < 0.75 }), 600 + Math.random() * 2400);
      await wait(5500);
      await control('close_chance_opt_in');
      for (let guard = 0; guard < 8 && state.state === 'CHANCE_DRAW' && state.chancePhase !== 'SUMMARY'; guard += 1) {
        await wait(2200);
        await control('pull_chance');
        await wait(600);
        if (state.chancePhase === 'TARGET_SELECT') {
          await wait(1800);
          const rivals = state.teams.filter((t) => t.claimed && t.id !== state.chanceDrawerTeamId);
          if (state.chancePhase === 'TARGET_SELECT' && rivals.length) {
            await control('select_chance_target', { targetTeamId: pick(rivals).id });
          }
        }
        await wait(3200);
        await control('advance_chance_draw');
      }
      await wait(3500);
      await control('end_chance_bowl');
      await wait(6000);
    }
    await control('back_to_categories');
  }

  await control('show_leaderboard');
  await wait(6000);
  await control('finish_game');
  await wait(12000);
  if (hooks.onShowEnd) hooks.onShowEnd();
}

module.exports = { start, PLAYER_PIN };
