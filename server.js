'use strict';

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const os = require('os');
const path = require('path');
const fs = require('fs');

const PORT = process.env.PORT || 4000;
const HOST_PIN = String(process.env.BUZZROOM_HOST_PIN || 'buzzroom');

// Explicit public origin wins (set this when deployed behind a tunnel or a host).
// Otherwise we learn it from the first non-local client that connects.
const PUBLIC_BASE_URL = String(process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');

// A phone that sleeps mid-round drops its socket. We keep the team "present" for
// this long so a sleeping screen never loses a seat in the queue or a pending answer.
const PRESENCE_GRACE_MS = Number(process.env.BUZZROOM_PRESENCE_GRACE_MS || 75000);

const STATE_FILE = process.env.BUZZROOM_STATE_FILE || path.join(__dirname, '.game-state.json');
const STATE_VERSION = 2;
const START_FRESH = process.argv.includes('--fresh');

const questionsData = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8')
);

const CHANCE_CONFIG_PATH = path.join(__dirname, 'chance-options.json');
const POWERUP_TTL_QUESTIONS = 5;
const DEFAULT_CHANCE_CARDS = [
  { id: 'bonus-75', label: 'Bonus 75', effect: 'ADD_POINTS', value: 75, color: '#2ecc71' },
  { id: 'bonus-150', label: 'Bonus 150', effect: 'ADD_POINTS', value: 150, color: '#58d68d' },
  { id: 'jackpot-200', label: 'Jackpot 200', effect: 'ADD_POINTS', value: 200, color: '#f1c40f' },
  { id: 'lose-75', label: 'Lose 75', effect: 'DEDUCT_POINTS', value: 75, color: '#e74c3c' },
  { id: 'lose-125', label: 'Lose 125', effect: 'DEDUCT_POINTS', value: 125, color: '#c0392b' },
  { id: 'steal-100', label: 'Steal 100', effect: 'STEAL_POINTS', value: 100, color: '#ff6b35' },
  { id: 'double-down', label: 'Next Answer 2x', effect: 'MULTIPLIER', value: 2, color: '#2ef2c4' },
  { id: 'skip-next', label: 'Freeze a Rival', effect: 'SKIP_NEXT', value: 0, color: '#3498db' },
  { id: 'shield', label: 'Sabotage Shield', effect: 'GRANT_SHIELD', value: 0, color: '#00bcd4' },
  { id: 'share-loot', label: 'Share the Loot', effect: 'SHARE_LOOT', value: 50, color: '#9b59b6' },
  { id: 'underdog', label: 'Underdog Boost', effect: 'UNDERDOG', value: 125, color: '#e67e22' },
  { id: 'streak-keep', label: 'Streak Insurance', effect: 'STREAK_KEEP', value: 0, color: '#1abc9c' }
];

function loadChanceCards() {
  try {
    const parsed = JSON.parse(fs.readFileSync(CHANCE_CONFIG_PATH, 'utf8'));
    const cleaned = (Array.isArray(parsed) ? parsed : []).filter(
      (card) => card && card.effect !== 'SWAP_WITH_FIRST'
    );
    if (!cleaned.length) return DEFAULT_CHANCE_CARDS;
    if (cleaned.length !== parsed.length) {
      try { saveChanceCards(cleaned); } catch (_) {}
    }
    return cleaned;
  } catch (_) {
    return DEFAULT_CHANCE_CARDS;
  }
}

function saveChanceCards(cards) {
  fs.writeFileSync(CHANCE_CONFIG_PATH, `${JSON.stringify(cards, null, 2)}\n`);
}

const DEFAULT_TEAMS = Array.from({ length: 11 }, (_, i) => ({
  id: `team-${i + 1}`,
  name: `Team ${i + 1}`,
  score: 0,
  connected: false,
  claimed: false,
  playerIds: [],
  captainPlayerId: null,
  disconnectedAt: null,
  avatarPreset: i,
  inventory: [],
  shield: false,
  shieldUntilQuestion: null,
  streakKeep: false,
  multiplier: 1,
  skipNext: false,
  lockedOut: false,
  streak: 0,
  bestStreak: 0
}));

function makePlayerPin() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function getLanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return '127.0.0.1';
}

function createGame() {
  const categories = {};
  for (const cat of questionsData.categories) {
    categories[cat.id] = {
      id: cat.id,
      name: cat.name,
      color: cat.color,
      questions: cat.questions.map((q) => ({
        ...q,
        used: false
      }))
    };
  }

  return {
    state: 'LOBBY',
    dayMode: 1,
    setupLocked: false,
    activeTeamCount: 4,
    enabledCategoryIds: Object.keys(categories),
    roundType: 'SIMULTANEOUS',
    round: 1,
    questionNumber: 0,
    settings: {
      music: false,
      sfx: true,
      haptics: true,
      streak: { enabled: true, threshold: 2, bonusPerStep: 50, maxBonus: 200 }
    },
    teams: JSON.parse(JSON.stringify(DEFAULT_TEAMS)),
    audiences: [],
    categories,
    currentCategory: null,
    currentQuestion: null,
    answers: {},
    timer: null,
    timerRemaining: 0,
    timerDuration: 15,
    timerPaused: false,
    defaultTimerSeconds: 20,
    hotSeatTeamId: null,
    buzzerMode: false,
    buzzerWinner: null,
    chanceDrawerTeamId: null,
    chancePhase: null,
    chanceVotes: {},
    chanceQueue: [],
    chanceQueueIndex: 0,
    chanceDrawLocked: false,
    chanceHistory: [],
    lastChanceResult: null,
    pendingChanceCard: null,
    lastPowerupEvent: null,
    chanceCards: loadChanceCards(),
    lastScoreChange: null,
    revealResults: null,
    playerPin: process.env.BUZZROOM_PLAYER_PIN || makePlayerPin(),
    joinsLocked: false,
    categoryPickedAt: null,
    categoryIntroMs: 0,
    stagedQuestion: null,
    baseUrl: PUBLIC_BASE_URL || `http://${getLanIp()}:${PORT}`,
    baseUrlIsPublic: !!PUBLIC_BASE_URL,
    answeredCount: 0
  };
}

function joinUrl() {
  return `${game.baseUrl}/player.html`;
}

function audienceUrl() {
  return `${game.baseUrl}/audience.html`;
}

// Behind a tunnel or a cloud host the LAN IP is unreachable, so the QR codes must
// carry the origin the clients actually reached us on.
function learnBaseUrl(handshake) {
  if (PUBLIC_BASE_URL || game.baseUrlIsPublic) return;
  const headers = (handshake && handshake.headers) || {};
  let candidate = headers.origin;
  if (!candidate && headers.host) {
    const proto = String(headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'http';
    candidate = `${proto}://${headers.host}`;
  }
  if (!candidate || !/^https?:\/\//i.test(candidate)) return;
  candidate = candidate.replace(/\/+$/, '');
  const host = candidate.replace(/^https?:\/\//i, '').split(':')[0].toLowerCase();
  const isLocal =
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (isLocal) return;
  game.baseUrl = candidate;
  game.baseUrlIsPublic = true;
  console.log(`  Public origin detected: ${candidate}`);
}

let game = createGame();
let timerInterval = null;
const hostSockets = new Set();

/* ---------- crash/restart survival ----------
   The whole game lives in memory. Without this, a restart mid-event loses every
   score, team and used question with no way back. */

// stagedQuestion is driven by a live setTimeout, so restoring one would leave the
// big screen stuck on a category card that never resolves. baseUrl is also skipped:
// a previous LAN session must never overwrite PUBLIC_BASE_URL / a live tunnel origin.
const SNAPSHOT_SKIP = new Set([
  'timer',
  'categories',
  'chanceCards',
  'stagedQuestion',
  'categoryPickedAt',
  'baseUrl',
  'baseUrlIsPublic'
]);
let snapshotTimer = null;

function scheduleSnapshot() {
  if (snapshotTimer) return;
  snapshotTimer = setTimeout(() => {
    snapshotTimer = null;
    writeSnapshot();
  }, 400);
}

function writeSnapshot() {
  try {
    const payload = { version: STATE_VERSION, savedAt: Date.now(), game: {} };
    for (const [key, value] of Object.entries(game)) {
      if (SNAPSHOT_SKIP.has(key)) continue;
      payload.game[key] = value;
    }
    // Questions carry the answer key, so persist only which ones are spent.
    payload.usedQuestionIds = [];
    for (const cat of Object.values(game.categories)) {
      for (const q of cat.questions) if (q.used) payload.usedQuestionIds.push(q.id);
    }
    fs.writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(payload));
    fs.renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
  } catch (error) {
    console.warn('  Could not save game snapshot:', error.message);
  }
}

function restoreSnapshot() {
  if (START_FRESH) {
    try { fs.unlinkSync(STATE_FILE); } catch (_) {}
    return false;
  }
  let payload;
  try {
    payload = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch (_) {
    return false;
  }
  if (!payload || payload.version !== STATE_VERSION || !payload.game) return false;

  const restored = createGame();
  for (const [key, value] of Object.entries(payload.game)) {
    if (SNAPSHOT_SKIP.has(key)) continue;
    restored[key] = value;
  }
  restored.categories = createGame().categories;
  const used = new Set(payload.usedQuestionIds || []);
  for (const cat of Object.values(restored.categories)) {
    for (const q of cat.questions) q.used = used.has(q.id);
  }

  // Nothing is actually connected after a restart, but teams keep their seats
  // and scores so every phone can just rejoin.
  restored.timer = null;
  restored.timerRemaining = 0;
  restored.timerPaused = false;
  for (const team of restored.teams) {
    team.connected = false;
    team.playerIds = [];
    team.disconnectedAt = null;
  }
  if (restored.state === 'QUESTION_ACTIVE') restored.state = 'CATEGORY_SELECT';

  // Always honour the current process env / fresh createGame() origin. A snapshot
  // saved on venue LAN must not pin QR codes to an unreachable private IP when we
  // later boot behind a tunnel.
  if (PUBLIC_BASE_URL) {
    restored.baseUrl = PUBLIC_BASE_URL;
    restored.baseUrlIsPublic = true;
  } else {
    restored.baseUrl = createGame().baseUrl;
    restored.baseUrlIsPublic = false;
  }

  game = restored;
  console.log(`  Restored saved game from ${new Date(payload.savedAt).toLocaleTimeString()}`);
  return true;
}

function dropSnapshot() {
  try { fs.unlinkSync(STATE_FILE); } catch (_) {}
}

/* ---------- presence ----------
   A dropped socket starts a countdown rather than instantly benching the team. */

let occupiedTeamIds = new Set();

function refreshOccupancy() {
  occupiedTeamIds = new Set();
  for (const socket of io.sockets.sockets.values()) {
    if (socket.data && socket.data.teamId) occupiedTeamIds.add(socket.data.teamId);
  }
  return occupiedTeamIds;
}

function teamHasLiveSocket(teamId) {
  for (const socket of io.sockets.sockets.values()) {
    if (socket.data && socket.data.teamId === teamId) return true;
  }
  return false;
}

function sweepPresence() {
  const now = Date.now();
  let changed = false;
  for (const team of game.teams) {
    if (!team.disconnectedAt) continue;
    if (teamHasLiveSocket(team.id)) {
      team.disconnectedAt = null;
      changed = true;
      continue;
    }
    if (now - team.disconnectedAt >= PRESENCE_GRACE_MS) {
      team.disconnectedAt = null;
      team.connected = false;
      team.playerIds = [];
      changed = true;
    }
  }
  if (changed) broadcastState();
}

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  // Phones on flaky venue wifi need a longer leash than the defaults give.
  pingInterval: 20000,
  pingTimeout: 40000,
  // Socket.IO restores rooms, missed packets and socket.data after a brief drop.
  connectionStateRecovery: {
    maxDisconnectionDuration: PRESENCE_GRACE_MS,
    skipMiddlewares: true
  }
});

// A tunnel or cloud host terminates TLS for us; without this the x-forwarded-*
// headers are ignored and the QR codes come out as http:// links.
app.set('trust proxy', true);

app.get('/', (_req, res) => {
  res.redirect('/display.html');
});

app.get('/host.html', (_req, res) => {
  res.redirect('/admin.html');
});

app.use(express.static(path.join(__dirname, 'public')));

// Everything this team won in the current Chance Bowl, in draw order, so the big
// screen can pin a badge above their desk the moment their card lands.
function chanceBadgesFor(teamId) {
  const badges = [];
  for (const entry of game.chanceHistory || []) {
    if (entry.drawerTeamId !== teamId || !entry.card) continue;
    badges.push({
      cardId: entry.card.id,
      label: entry.card.label,
      color: entry.card.color,
      effect: entry.card.effect,
      value: entry.card.value,
      drawIndex: badges.length
    });
  }
  return badges;
}

function publicTeam(t) {
  return {
    id: t.id,
    name: t.name,
    score: t.score,
    connected: t.connected,
    claimed: t.claimed,
    // connected stays true through the grace window; this says "socket is gone right now"
    awaitingReconnect: !!t.disconnectedAt,
    // A seat is only free to claim when no live socket is holding it.
    rejoinable: t.claimed && !occupiedTeamIds.has(t.id),
    avatarPreset: t.avatarPreset,
    inventory: t.inventory,
    chanceBadges: chanceBadgesFor(t.id),
    shield: t.shield,
    shieldUntilQuestion: t.shieldUntilQuestion || null,
    streakKeep: !!t.streakKeep,
    multiplier: t.multiplier,
    skipNext: t.skipNext,
    lockedOut: t.lockedOut,
    streak: t.streak || 0,
    bestStreak: t.bestStreak || 0
  };
}

function stripQuestion(q) {
  if (!q) return null;
  const { correct, hint, ...rest } = q;
  return rest;
}

function revealQuestion(q) {
  if (!q) return null;
  const { hint, ...rest } = q;
  return rest;
}

function publicState() {
  refreshOccupancy();
  const cats = {};
  for (const [id, cat] of Object.entries(game.categories)) {
    if (!game.enabledCategoryIds.includes(id)) continue;
    cats[id] = {
      id: cat.id,
      name: cat.name,
      color: cat.color,
      questions: cat.questions.map((q) => ({
        id: q.id,
        points: q.points,
        difficulty: q.difficulty,
        type: q.type,
        used: q.used
      }))
    };
  }

  return {
    state: game.state,
    dayMode: game.dayMode,
    setupLocked: game.setupLocked,
    activeTeamCount: game.activeTeamCount,
    enabledCategoryIds: game.enabledCategoryIds,
    roundType: game.roundType,
    round: game.round,
    questionNumber: game.questionNumber,
    settings: game.settings,
    teams: game.teams.slice(0, game.activeTeamCount).map(publicTeam).sort((a, b) => b.score - a.score),
    audienceCount: game.audiences.length,
    categories: cats,
    allCategories: Object.fromEntries(
      Object.values(game.categories).map((cat) => [cat.id, { id: cat.id, name: cat.name, color: cat.color }])
    ),
    currentCategory: game.currentCategory,
    currentQuestion: game.state === 'REVEAL'
      ? revealQuestion(game.currentQuestion)
      : stripQuestion(game.currentQuestion),
    timerRemaining: game.timerRemaining,
    timerDuration: game.timerDuration,
    timerPaused: game.timerPaused,
    defaultTimerSeconds: game.defaultTimerSeconds,
    hotSeatTeamId: game.hotSeatTeamId,
    buzzerMode: game.buzzerMode,
    buzzerWinner: game.buzzerWinner,
    answerStatus: Object.fromEntries(
      game.teams.map((team) => [
        team.id,
        game.answers[team.id] ? 'answered' : 'pending'
      ])
    ),
    chanceDrawerTeamId: game.chanceDrawerTeamId,
    chancePhase: game.chancePhase,
    chanceVotes: game.chanceVotes,
    chanceQueue: game.chanceQueue,
    chanceQueueIndex: game.chanceQueueIndex,
    chanceDrawLocked: game.chanceDrawLocked,
    chanceHistory: game.chanceHistory,
    lastChanceResult: game.lastChanceResult,
    pendingChanceCard: game.pendingChanceCard,
    lastPowerupEvent: game.lastPowerupEvent,
    revealResults: game.revealResults,
    // The player link is deliberately host-only — the big screen shows audience only.
    audienceUrl: audienceUrl(),
    joinsLocked: game.joinsLocked,
    categoryPickedAt: game.categoryPickedAt,
    categoryIntroMs: game.categoryIntroMs,
    // True while the category card is on screen and a question is already queued
    // behind it — the host UI uses this to offer a skip.
    questionQueued: !!game.stagedQuestion,
    answeredCount: game.answeredCount,
    chanceCards: game.chanceCards,
    lastScoreChange: game.lastScoreChange
  };
}

function hostExtras() {
  const questionBank = {};
  for (const cat of Object.values(game.categories)) {
    questionBank[cat.id] = {
      id: cat.id,
      name: cat.name,
      color: cat.color,
      questions: cat.questions.map((q) => ({
        id: q.id,
        question: q.question,
        options: q.options,
        correct: q.correct,
        difficulty: q.difficulty,
        points: q.points,
        type: q.type,
        image: q.image || null,
        pixelate: !!q.pixelate,
        pixelBlocks: q.pixelBlocks || null,
        audioUrl: q.audioUrl || null,
        melody: q.melody || null,
        hint: q.hint || '',
        used: !!q.used
      }))
    };
  }
  return {
    playerPin: game.playerPin,
    joinUrl: joinUrl(),
    audienceUrl: audienceUrl(),
    baseUrl: game.baseUrl,
    baseUrlIsPublic: game.baseUrlIsPublic,
    joinsLocked: game.joinsLocked,
    questionBank
  };
}

function broadcastState() {
  io.emit('state_update', publicState());
  if (hostSockets.size) io.to('hosts').emit('host_extras', hostExtras());
  scheduleSnapshot();
}

function findTeam(teamId) {
  return game.teams.find((t) => t.id === teamId);
}

function findTeamByPlayer(playerId) {
  return game.teams.find((t) => t.playerIds.includes(playerId));
}

function connectedTeamCount() {
  return game.teams.slice(0, game.activeTeamCount).filter((t) => t.connected).length;
}

function clearTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
  game.timerPaused = false;
}

function runTimer() {
  if (timerInterval || game.timerPaused || game.timerRemaining <= 0) return;
  timerInterval = setInterval(() => {
    game.timerRemaining -= 1;
    io.emit('timer_tick', { remaining: game.timerRemaining, duration: game.timerDuration, paused: false });
    if (game.timerRemaining <= 0) {
      clearTimer();
      if (game.state === 'QUESTION_ACTIVE') doReveal();
    }
  }, 1000);
}

function startTimer(seconds) {
  clearTimer();
  game.timerDuration = Math.max(5, Math.min(180, Number(seconds) || 20));
  game.timerRemaining = game.timerDuration;
  io.emit('timer_tick', { remaining: game.timerRemaining, duration: game.timerDuration, paused: false });
  runTimer();
}

function pauseTimer() {
  if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
  game.timerPaused = true;
}

function resumeTimer() {
  game.timerPaused = false;
  runTimer();
}

function scoreAnswer(team, correct, elapsedMs, durationSec) {
  if (!correct) {
    if (game.buzzerMode) return -100;
    return 0;
  }

  let points = 0;
  if (game.dayMode === 1) {
    const remaining = Math.max(0, durationSec * 1000 - elapsedMs);
    const speedBonus = Math.round((remaining / (durationSec * 1000)) * 100);
    points = 100 + speedBonus;
  } else if (game.buzzerMode) {
    points = 250;
  } else {
    points = 200;
  }

  const mult = team.multiplier || 1;
  team.multiplier = 1;
  return Math.round(points * mult);
}

function doReveal() {
  clearTimer();
  game.state = 'REVEAL';

  const q = game.currentQuestion;
  const results = [];

  if (q) {
    for (const team of game.teams) {
      const ans = game.answers[team.id];
      if (!ans) {
        team.streak = 0;
        results.push({
          teamId: team.id,
          name: team.name,
          answer: null,
          correct: false,
          delta: 0,
          streakBonus: 0,
          streak: team.streak,
          score: team.score
        });
        continue;
      }

      const correct = ans.optionIndex === q.correct;
      let delta = 0;

      if (game.buzzerMode) {
        if (game.buzzerWinner === team.id) {
          delta = scoreAnswer(team, correct, ans.elapsedMs, game.timerDuration);
          if (!correct) {
            team.lockedOut = true;
          }
        } else if (ans.wrongBuzz) {
          delta = -100;
        }
      } else {
        delta = scoreAnswer(team, correct, ans.elapsedMs, game.timerDuration);
      }

      let streakBonus = 0;
      const streakCfg = (game.settings && game.settings.streak) || {};
      if (streakCfg.enabled !== false) {
        if (correct) {
          team.streak = (team.streak || 0) + 1;
          team.bestStreak = Math.max(team.bestStreak || 0, team.streak);
          const threshold = Math.max(1, Number(streakCfg.threshold) || 2);
          if (team.streak >= threshold) {
            const step = Math.max(0, Number(streakCfg.bonusPerStep) || 50);
            const raw = step * (team.streak - threshold + 1);
            const cap = Math.max(0, Number(streakCfg.maxBonus) || 200);
            streakBonus = Math.min(raw, cap);
          }
        } else if (team.streakKeep) {
          team.streakKeep = false;
        } else {
          team.streak = 0;
        }
      } else if (!correct) {
        if (team.streakKeep) team.streakKeep = false;
        else team.streak = 0;
      }

      delta += streakBonus;
      team.score = Math.max(0, team.score + delta);
      results.push({
        teamId: team.id,
        name: team.name,
        answer: ans.optionIndex,
        correct,
        delta,
        streakBonus,
        streak: team.streak || 0,
        score: team.score
      });
    }
  }

  game.revealResults = {
    correctIndex: q ? q.correct : null,
    results
  };

  io.emit('reveal', game.revealResults);
  broadcastState();
}

function pickChanceCard() {
  return game.chanceCards[Math.floor(Math.random() * game.chanceCards.length)];
}

function openChanceOptIn() {
  clearTimer();
  game.state = 'CHANCE_OPT_IN';
  game.chancePhase = 'VOTING';
  game.chanceVotes = {};
  game.chanceQueue = [];
  game.chanceQueueIndex = 0;
  game.chanceDrawerTeamId = null;
  game.chanceDrawLocked = false;
  game.chanceHistory = [];
  game.lastChanceResult = null;
  game.pendingChanceCard = null;
}

function closeChanceOptIn() {
  game.chanceQueue = game.teams.slice(0, game.activeTeamCount)
    .filter((team) => team.claimed && game.chanceVotes[team.id] === true)
    .map((team) => team.id);
  game.chanceQueueIndex = 0;
  game.lastChanceResult = null;
  game.chanceDrawLocked = false;

  if (game.chanceQueue.length === 0) {
    game.state = 'LEADERBOARD';
    game.chancePhase = 'COMPLETE';
    game.chanceDrawerTeamId = null;
    return;
  }

  game.state = 'CHANCE_DRAW';
  game.chancePhase = 'DRAWING';
  game.chanceDrawerTeamId = game.chanceQueue[0];
}

function advanceChanceDraw() {
  if (game.state !== 'CHANCE_DRAW' || !game.chanceDrawLocked) return false;
  game.chanceQueueIndex += 1;
  game.lastChanceResult = null;
  game.pendingChanceCard = null;
  game.chanceDrawLocked = false;

  if (game.chanceQueueIndex >= game.chanceQueue.length) {
    // Everyone has drawn. Hold on a wide shot of every team with their winnings
    // before the host closes the round out to the leaderboard.
    game.chancePhase = 'SUMMARY';
    game.chanceDrawerTeamId = null;
    io.emit('chance_summary', {
      teams: game.chanceQueue.map((id) => {
        const team = findTeam(id);
        return {
          teamId: id,
          name: team ? team.name : id,
          score: team ? team.score : 0,
          badges: chanceBadgesFor(id)
        };
      })
    });
  } else {
    game.chanceDrawerTeamId = game.chanceQueue[game.chanceQueueIndex];
  }
  return true;
}

function applyChance(card, drawerTeamId, targetTeamId) {
  const drawer = findTeam(drawerTeamId);
  const participants = new Set(game.chanceQueue);
  if (!drawer || !participants.has(drawerTeamId)) {
    return { error: 'Drawer is not a Chance Bowl participant' };
  }

  const result = {
    card,
    drawerTeamId,
    drawerName: drawer.name,
    targetTeamId: null,
    targetName: null,
    message: ''
  };

  const value = Math.max(0, Number(card.value) || 0);
  switch (card.effect) {
    case 'ADD_POINTS':
      drawer.score += value;
      result.message = `${drawer.name} gains ${value} points!`;
      break;
    case 'DEDUCT_POINTS': {
      const amount = Math.min(value, drawer.score);
      drawer.score -= amount;
      result.message = `${drawer.name} loses ${amount} points.`;
      break;
    }
    case 'STEAL_POINTS': {
      const requestedTarget = targetTeamId ? findTeam(targetTeamId) : null;
      const target = requestedTarget &&
        requestedTarget.id !== drawerTeamId &&
        participants.has(requestedTarget.id) ? requestedTarget : null;
      if (!target) {
        if (participants.size <= 1) {
          result.message = `${drawer.name} found no rival to steal from — no effect.`;
          break;
        }
        return { error: 'Choose another participating team to steal from' };
      }
      const amount = Math.min(value, target.score);
      target.score -= amount;
      drawer.score += amount;
      result.targetTeamId = target.id;
      result.targetName = target.name;
      result.message = `${drawer.name} stole ${amount} pts from ${target.name}!`;
      break;
    }
    case 'MULTIPLIER': {
      bankPower(drawer, 'DOUBLE_NEXT', `${Math.max(2, value)}x Next Answer`, Math.max(2, value));
      result.message = `${drawer.name} banked a ${Math.max(2, value)}x for the next 5 questions!`;
      break;
    }
    case 'SKIP_NEXT': {
      bankPower(drawer, 'FREEZE_RIVAL', 'Freeze a Rival', 1);
      result.message = `${drawer.name} banked Freeze Rival — use it within 5 questions!`;
      break;
    }
    case 'GRANT_SHIELD': {
      bankPower(drawer, 'SHIELD', 'Sabotage Shield', 1);
      result.message = `${drawer.name} banked a Shield — lasts 5 questions once raised!`;
      break;
    }
    case 'SHARE_LOOT': {
      drawer.score += value;
      let extras = 0;
      for (const id of participants) {
        if (id === drawerTeamId) continue;
        const mate = findTeam(id);
        if (!mate) continue;
        mate.score += Math.round(value / 2);
        extras += 1;
      }
      result.message = extras
        ? `${drawer.name} pockets ${value} and shares ${Math.round(value / 2)} with ${extras} other bowl teams!`
        : `${drawer.name} pockets ${value} — nobody else in the bowl to share with.`;
      break;
    }
    case 'UNDERDOG': {
      const ranked = game.teams.slice(0, game.activeTeamCount)
        .filter((team) => team.claimed)
        .sort((a, b) => b.score - a.score);
      const isLeader = ranked[0] && ranked[0].id === drawer.id && (ranked.length === 1 || ranked[0].score > ((ranked[1] && ranked[1].score) || 0));
      const gain = isLeader ? Math.round(value * 0.3) : value;
      drawer.score += gain;
      result.message = isLeader
        ? `${drawer.name} is already first — consolation +${gain}.`
        : `${drawer.name} hits the underdog boost for +${gain}!`;
      break;
    }
    case 'STREAK_KEEP': {
      bankPower(drawer, 'STREAK_KEEP', 'Streak Insurance', 1);
      result.message = `${drawer.name} banked Streak Insurance — the next miss will not reset their streak!`;
      break;
    }
    default:
      result.message = 'Unknown chance card.';
  }

  game.lastChanceResult = result;
  game.chanceHistory.push(result);
  return result;
}

function bankPower(team, type, label, value) {
  team.inventory.push({
    id: `power-${Date.now()}-${team.id}-${Math.random().toString(36).slice(2, 7)}`,
    type,
    label,
    value,
    expiresAtQuestion: (game.questionNumber || 0) + POWERUP_TTL_QUESTIONS
  });
}

function expireTimedEffects() {
  const qn = game.questionNumber || 0;
  for (const team of game.teams) {
    team.inventory = (team.inventory || []).filter((item) => {
      if (item.expiresAtQuestion == null) return true;
      return item.expiresAtQuestion >= qn;
    });
    if (team.shieldUntilQuestion != null && team.shieldUntilQuestion < qn) {
      team.shield = false;
      team.shieldUntilQuestion = null;
    }
  }
}

function resetQuestionFields() {
  game.currentQuestion = null;
  game.answers = {};
  game.answeredCount = 0;
  game.buzzerWinner = null;
  game.revealResults = null;
  game.timerRemaining = 0;
  for (const t of game.teams) {
    t.lockedOut = false;
  }
}

function allConnectedAnswered() {
  const eligible = game.teams.slice(0, game.activeTeamCount).filter((t) => {
    if (!t.connected) return false;
    if (t.skipNext) return false;
    if (game.hotSeatTeamId && t.id !== game.hotSeatTeamId) return false;
    if (t.lockedOut) return false;
    return true;
  });
  if (eligible.length === 0) return false;
  return eligible.every((t) => game.answers[t.id]);
}

// How long the "category locked in" card holds the big screen before the question
// rolls. Long enough to read and react to, short enough not to stall the show.
const CATEGORY_INTRO_MS = Number(process.env.BUZZROOM_CATEGORY_INTRO_MS || 3200);
let categoryIntroTimer = null;

function clearCategoryIntro() {
  if (categoryIntroTimer) {
    clearTimeout(categoryIntroTimer);
    categoryIntroTimer = null;
  }
  game.stagedQuestion = null;
  game.categoryPickedAt = null;
}

// Puts the chosen category on screen, holds, then starts the question for real.
function stageQuestion(catId, qId, timerSeconds, skipIntro) {
  const cat = game.categories[catId];
  clearCategoryIntro();
  game.currentCategory = catId;
  game.stagedQuestion = { categoryId: catId, questionId: qId, timerSeconds };
  if (skipIntro) {
    beginStagedQuestion();
    return;
  }
  game.state = 'CATEGORY_SELECT';
  game.categoryPickedAt = Date.now();
  game.categoryIntroMs = CATEGORY_INTRO_MS;
  io.emit('category_picked', { id: cat.id, name: cat.name, color: cat.color, holdMs: CATEGORY_INTRO_MS });
  categoryIntroTimer = setTimeout(() => {
    categoryIntroTimer = null;
    beginStagedQuestion();
    broadcastState();
  }, CATEGORY_INTRO_MS);
}

function beginStagedQuestion() {
  const staged = game.stagedQuestion;
  if (!staged) return;
  if (categoryIntroTimer) {
    clearTimeout(categoryIntroTimer);
    categoryIntroTimer = null;
  }
  const cat = game.categories[staged.categoryId];
  const q = cat && cat.questions.find((x) => x.id === staged.questionId);
  if (!q || q.used) {
    game.stagedQuestion = null;
    game.categoryPickedAt = null;
    return;
  }

  game.stagedQuestion = null;
  game.categoryPickedAt = null;
  game.currentCategory = staged.categoryId;
  game.currentQuestion = { ...q, categoryId: staged.categoryId, categoryName: cat.name };
  game.answers = {};
  game.answeredCount = 0;
  game.buzzerWinner = null;
  game.revealResults = null;
  game.questionNumber = (game.questionNumber || 0) + 1;
  game.round = game.questionNumber;
  expireTimedEffects();
  for (const t of game.teams) {
    t.lockedOut = t.skipNext;
    t.skipNext = false;
  }

  game.state = 'QUESTION_ACTIVE';

  let duration = Math.max(5, Math.min(180, Number(staged.timerSeconds) || game.defaultTimerSeconds));
  game.buzzerMode = game.dayMode === 2 && game.roundType === 'BUZZER';
  if (game.buzzerMode) duration = 30;

  markQuestionUsed(q);
  io.emit('question_start', {
    question: stripQuestion(game.currentQuestion),
    duration,
    buzzerMode: game.buzzerMode,
    hotSeatTeamId: game.hotSeatTeamId
  });
  startTimer(duration);
}

function markQuestionUsed(q) {
  for (const cat of Object.values(game.categories)) {
    const found = cat.questions.find((x) => x.id === q.id);
    if (found) {
      found.used = true;
      return;
    }
  }
}

function categoryComplete(catId) {
  const cat = game.categories[catId];
  if (!cat) return false;
  return cat.questions.every((q) => q.used);
}

function isActiveTeam(team) {
  const index = game.teams.findIndex((item) => item.id === team.id);
  return index >= 0 && index < game.activeTeamCount;
}

function validateChanceCard(card) {
  const effects = ['ADD_POINTS', 'DEDUCT_POINTS', 'STEAL_POINTS', 'MULTIPLIER', 'SKIP_NEXT', 'GRANT_SHIELD', 'SHARE_LOOT', 'UNDERDOG', 'STREAK_KEEP'];
  if (!card || !String(card.label || '').trim()) return 'Card label is required';
  if (!effects.includes(card.effect)) return 'Invalid card effect';
  if (['ADD_POINTS', 'DEDUCT_POINTS', 'STEAL_POINTS', 'MULTIPLIER', 'SHARE_LOOT', 'UNDERDOG'].includes(card.effect) &&
      (!Number.isFinite(Number(card.value)) || Number(card.value) <= 0)) return 'This effect needs a positive value';
  return null;
}

io.on('connection', (socket) => {
  learnBaseUrl(socket.handshake);

  // A sleeping phone reconnects on a brand new socket. Re-bind it to its team from
  // the persistent playerId, otherwise its answers silently vanish into nothing.
  const authPlayerId = socket.handshake.auth && socket.handshake.auth.playerId;
  if (authPlayerId && !socket.data.teamId) {
    const team = findTeamByPlayer(authPlayerId);
    if (team && team.claimed) {
      socket.data.playerId = authPlayerId;
      socket.data.teamId = team.id;
      socket.data.role = 'team';
      team.connected = true;
      team.disconnectedAt = null;
      socket.emit('session_restored', { teamId: team.id, teamName: team.name });
      broadcastState();
    }
  }

  socket.emit('state_update', publicState());

  socket.on('host_auth', (data, cb) => {
    const pin = (data && data.pin) || '';
    if (pin === HOST_PIN) {
      socket.data.isHost = true;
      hostSockets.add(socket.id);
      socket.join('hosts');
      if (typeof cb === 'function') cb({ ok: true });
      socket.emit('host_extras', hostExtras());
      broadcastState();
    } else {
      if (typeof cb === 'function') cb({ ok: false, error: 'Invalid PIN' });
      socket.emit('error_msg', { message: 'Invalid host PIN' });
    }
  });

  socket.on('player_auth', (data, cb) => {
    const pin = String((data && data.pin) || '').trim();
    if (pin && pin === String(game.playerPin)) {
      socket.data.playerAuthed = true;
      if (typeof cb === 'function') cb({ ok: true });
    } else if (typeof cb === 'function') {
      cb({ ok: false, error: 'Wrong PIN — check the admin screen' });
    }
  });

  socket.on('join_team', (data, cb) => {
    if (!socket.data.playerAuthed) {
      if (typeof cb === 'function') cb({ ok: false, error: 'Enter the game PIN first', needPin: true });
      return;
    }

    const playerId = (data && data.playerId) || socket.id;
    const teamName = String((data && data.teamName) || '').trim().slice(0, 24);
    const teamId = data && data.teamId;

    const prev = findTeamByPlayer(playerId);
    if (prev && prev.id !== teamId) {
      prev.playerIds = prev.playerIds.filter((id) => id !== playerId);
      prev.connected = prev.playerIds.length > 0;
      if (!prev.connected) prev.disconnectedAt = null;
    }

    let team = null;
    if (teamId) {
      team = findTeam(teamId);
      // Held by someone else's live socket, and it isn't this player's own seat.
      if (team && (!team.claimed || teamHasLiveSocket(team.id)) && team.captainPlayerId !== playerId) team = null;
    }
    if (!team && teamName) {
      team = game.teams.find(
        (t) => isActiveTeam(t) && t.claimed && !teamHasLiveSocket(t.id) &&
          t.name.toLowerCase() === teamName.toLowerCase()
      );
    }
    if (!team && teamName) {
      if (game.joinsLocked) {
        if (typeof cb === 'function') cb({ ok: false, error: 'The host has locked new joins' });
        return;
      }
      team = game.teams.find((t) => isActiveTeam(t) && !t.claimed && !teamHasLiveSocket(t.id));
      if (team) {
        if (game.teams.some((item) => item.claimed && item.name.toLowerCase() === teamName.toLowerCase())) {
          if (typeof cb === 'function') cb({ ok: false, error: 'That team name is already in use' });
          return;
        }
        team.name = teamName;
        team.claimed = true;
      }
    }

    if (!team) {
      if (typeof cb === 'function') cb({ ok: false, error: 'Team not found' });
      return;
    }
    if (!isActiveTeam(team)) {
      if (typeof cb === 'function') cb({ ok: false, error: 'That team is not enabled for this game' });
      return;
    }

    team.playerIds = [playerId];
    team.captainPlayerId = playerId;
    team.connected = true;
    team.disconnectedAt = null;
    socket.data.playerId = playerId;
    socket.data.teamId = team.id;
    socket.data.role = 'team';
    socket.join(`team:${team.id}`);

    if (typeof cb === 'function') {
      cb({ ok: true, teamId: team.id, teamName: team.name, playerId });
    }
    broadcastState();
  });

  socket.on('exit_team', (_data, cb) => {
    const team = findTeam(socket.data.teamId);
    if (team) {
      team.playerIds = [];
      team.connected = false;
      team.disconnectedAt = null;
    }
    socket.data.teamId = null;
    socket.data.role = null;
    if (typeof cb === 'function') cb({ ok: true });
    broadcastState();
  });

  socket.on('use_powerup', (data, cb) => {
    const team = findTeam(socket.data.teamId);
    const item = team && team.inventory.find((entry) => entry.id === (data && data.itemId));
    if (!team || !team.connected || !item) {
      if (typeof cb === 'function') cb({ ok: false, error: 'Power-up unavailable' });
      return;
    }
    const target = data && data.targetTeamId ? findTeam(data.targetTeamId) : null;
    let message = '';
    if (item.type === 'DOUBLE_NEXT') {
      team.multiplier = Math.max(2, item.value || 2);
      message = `${team.name} activated ${team.multiplier}x for their next correct answer!`;
    } else if (item.type === 'STREAK_KEEP') {
      team.streakKeep = true;
      message = `${team.name} armed streak insurance — the next miss will not break their streak!`;
    } else if (item.type === 'SHIELD') {
      team.shield = true;
      team.shieldUntilQuestion = item.expiresAtQuestion == null
        ? (game.questionNumber || 0) + POWERUP_TTL_QUESTIONS
        : item.expiresAtQuestion;
      message = `${team.name} raised a sabotage shield (drops after question ${team.shieldUntilQuestion})!`;
    } else if (item.type === 'FREEZE_RIVAL' || item.type === 'STEAL_TOKEN') {
      if (!target || target.id === team.id || !isActiveTeam(target) || !target.claimed || !target.connected) {
        if (typeof cb === 'function') cb({ ok: false, error: 'Choose another active team' });
        return;
      }
      if (target.shield) {
        target.shield = false;
        message = `${target.name}'s shield blocked ${team.name}'s sabotage!`;
      } else if (item.type === 'FREEZE_RIVAL') {
        target.skipNext = true;
        message = `${team.name} froze ${target.name} out of the next question!`;
      } else {
        const amount = Math.min(Number(item.value) || 100, target.score);
        target.score -= amount;
        team.score += amount;
        message = `${team.name} used a token to steal ${amount} from ${target.name}!`;
      }
    }
    team.inventory = team.inventory.filter((entry) => entry.id !== item.id);
    game.lastPowerupEvent = { teamId: team.id, teamName: team.name, targetTeamId: target && target.id, message, item, at: Date.now() };
    io.emit('powerup_used', game.lastPowerupEvent);
    if (typeof cb === 'function') cb({ ok: true, message });
    broadcastState();
  });

  socket.on('select_chance_target', (data, cb) => {
    if (game.state !== 'CHANCE_DRAW' || game.chancePhase !== 'TARGET_SELECT' ||
        socket.data.teamId !== game.chanceDrawerTeamId || !game.pendingChanceCard) {
      if (typeof cb === 'function') cb({ ok: false, error: 'No target choice is waiting for this team' });
      return;
    }
    const result = applyChance(game.pendingChanceCard, socket.data.teamId, data && data.targetTeamId);
    if (result.error) {
      if (typeof cb === 'function') cb({ ok: false, error: result.error });
      return;
    }
    game.pendingChanceCard = null;
    game.chancePhase = 'DRAWING';
    game.chanceDrawLocked = true;
    io.emit('chance_result', { ...result, alreadySpun: true });
    if (typeof cb === 'function') cb({ ok: true, result });
    broadcastState();
  });

  socket.on('join_audience', (data, cb) => {
    const playerId = (data && data.playerId) || socket.id;
    if (!game.audiences.includes(playerId)) {
      game.audiences.push(playerId);
    }
    socket.data.playerId = playerId;
    socket.data.role = 'audience';
    socket.join('audience');
    if (typeof cb === 'function') cb({ ok: true, playerId });
    broadcastState();
  });

  socket.on('submit_answer', (data) => {
    if (game.state !== 'QUESTION_ACTIVE') return;
    if (game.buzzerMode) return;

    const teamId = socket.data.teamId;
    const team = findTeam(teamId);
    if (!team || !team.connected) return;
    if (team.skipNext) return;
    if (team.lockedOut) return;
    if (game.hotSeatTeamId && team.id !== game.hotSeatTeamId) return;

    const optionIndex = data && typeof data.optionIndex === 'number'
      ? data.optionIndex
      : -1;
    if (optionIndex < 0 || optionIndex > 3) return;

    const elapsedMs =
      game.timerDuration * 1000 - game.timerRemaining * 1000;

    // A team may change its pick while the question is still live — a fat-finger
    // on a phone shouldn't be final. The clock keeps running, so switching costs time.
    const previous = game.answers[team.id];
    game.answers[team.id] = {
      optionIndex,
      elapsedMs: Math.max(0, elapsedMs),
      changed: !!previous,
      at: Date.now()
    };
    game.answeredCount = Object.keys(game.answers).length;
    broadcastState();

    if (allConnectedAnswered()) {
      doReveal();
    }
  });

  socket.on('press_buzzer', (data) => {
    if (game.state !== 'QUESTION_ACTIVE') return;
    if (!game.buzzerMode) return;

    const teamId = socket.data.teamId;
    const team = findTeam(teamId);
    if (!team || !team.connected) return;
    if (team.lockedOut) return;
    if (team.skipNext) return;
    if (game.buzzerWinner) return;

    game.buzzerWinner = team.id;
    io.emit('buzz_accepted', {
      teamId: team.id,
      teamName: team.name
    });
    broadcastState();
  });

  socket.on('submit_buzzer_answer', (data) => {
    if (game.state !== 'QUESTION_ACTIVE') return;
    if (!game.buzzerMode || !game.buzzerWinner) return;

    const teamId = socket.data.teamId;
    if (teamId !== game.buzzerWinner) return;

    const team = findTeam(teamId);
    if (!team) return;

    const optionIndex = data && typeof data.optionIndex === 'number'
      ? data.optionIndex
      : -1;
    if (optionIndex < 0 || optionIndex > 3) return;

    const q = game.currentQuestion;
    const correct = q && optionIndex === q.correct;
    const elapsedMs =
      game.timerDuration * 1000 - game.timerRemaining * 1000;

    game.answers[team.id] = {
      optionIndex,
      elapsedMs: Math.max(0, elapsedMs),
      at: Date.now(),
      wrongBuzz: !correct
    };

    if (!correct) {
      team.lockedOut = true;
      game.buzzerWinner = null;
      delete game.answers[team.id];
      // Deduct immediately for wrong buzz
      team.score = Math.max(0, team.score - 100);
      io.emit('buzz_accepted', { teamId: null, teamName: null, wrong: true, wrongTeamId: team.id });
      broadcastState();
      return;
    }

    doReveal();
  });

  socket.on('chance_vote', (data, cb) => {
    if (game.state !== 'CHANCE_OPT_IN' || game.chancePhase !== 'VOTING') {
      if (typeof cb === 'function') cb({ ok: false, error: 'Chance voting is closed' });
      return;
    }

    const teamId = socket.data.teamId;
    const team = findTeam(teamId);
    if (!team || !team.connected) {
      if (typeof cb === 'function') cb({ ok: false, error: 'Join a team first' });
      return;
    }
    if (Object.prototype.hasOwnProperty.call(game.chanceVotes, teamId)) {
      if (typeof cb === 'function') {
        cb({ ok: false, error: 'Vote already locked in' });
      }
      return;
    }

    game.chanceVotes[teamId] = !!(data && data.participate);
    if (typeof cb === 'function') {
      cb({ ok: true, participate: game.chanceVotes[teamId] });
    }
    broadcastState();
  });

  socket.on('send_hype', (data) => {
    const type = (data && data.type) || 'hype';
    const emojiMap = {
      hype: '🎉',
      airhorn: '🎺',
      fire: '🔥',
      applause: '👏'
    };
    io.emit('hype_burst', {
      type,
      emoji: emojiMap[type] || '🎉',
      from: socket.data.role || 'audience'
    });
  });

  socket.on('host_control', (data, cb) => {
    if (!socket.data.isHost) {
      socket.emit('error_msg', { message: 'Host auth required' });
      if (typeof cb === 'function') cb({ ok: false, error: 'Unauthorized' });
      return;
    }

    const action = data && data.action;
    let ok = true;
    let error = null;

    switch (action) {
      case 'set_mode': {
        const mode = Number(data.dayMode);
        if (!game.setupLocked && (mode === 1 || mode === 2)) {
          game.dayMode = mode;
          game.roundType = mode === 1 ? 'SIMULTANEOUS' : 'SOLO';
          game.hotSeatTeamId = null;
          game.buzzerMode = false;
        }
        break;
      }
      case 'configure_game': {
        if (game.setupLocked || game.state !== 'LOBBY') {
          ok = false;
          error = 'Setup is locked after the game starts';
          break;
        }
        const mode = Number(data.dayMode);
        const count = Number(data.activeTeamCount);
        const validCategories = Array.isArray(data.enabledCategoryIds)
          ? [...new Set(data.enabledCategoryIds.filter((id) => game.categories[id]))]
          : null;
        if (![1, 2].includes(mode) ||
            !Number.isInteger(count) || count < 2 || count > 11 ||
            !validCategories || validCategories.length === 0) {
          ok = false;
          error = 'Choose Day 1 or 2, 2–11 teams, and at least one valid category';
          break;
        }
        game.dayMode = mode;
        game.roundType = mode === 1 ? 'SIMULTANEOUS' : 'SOLO';
        game.hotSeatTeamId = null;
        game.buzzerMode = false;
        game.activeTeamCount = count;
        game.enabledCategoryIds = validCategories;
        break;
      }
      case 'rename_team': {
        const team = findTeam(data.teamId);
        const name = String(data.name || '').trim().slice(0, 24);
        if (!team || !isActiveTeam(team) || !name) {
          ok = false; error = 'Choose an enabled team and a valid name'; break;
        }
        if (game.teams.some((item) => item.id !== team.id && item.name.toLowerCase() === name.toLowerCase())) {
          ok = false; error = 'Team names must be unique'; break;
        }
        team.name = name;
        team.claimed = true;
        break;
      }
      case 'add_team': {
        const name = String(data.name || '').trim().slice(0, 24);
        if (!name || game.teams.some((team) => team.claimed && team.name.toLowerCase() === name.toLowerCase())) {
          ok = false; error = 'Enter a unique team name'; break;
        }
        let team = game.teams.slice(0, game.activeTeamCount).find((item) => !item.claimed);
        if (!team && game.activeTeamCount < game.teams.length) {
          game.activeTeamCount += 1;
          team = game.teams[game.activeTeamCount - 1];
        }
        if (!team) { ok = false; error = 'Maximum of 11 teams reached'; break; }
        team.name = name;
        team.claimed = true;
        break;
      }
      case 'kick_team': {
        const team = findTeam(data.teamId);
        if (!team || !isActiveTeam(team)) { ok = false; error = 'Team not found'; break; }
        io.to(`team:${team.id}`).emit('team_kicked', { teamId: team.id });
        const number = Number(team.id.split('-')[1]);
        team.name = `Team ${number}`;
        team.score = 0;
        team.connected = false;
        team.claimed = false;
        team.playerIds = [];
        team.captainPlayerId = null;
        team.inventory = [];
        team.multiplier = 1;
        team.skipNext = false;
        delete game.answers[team.id];
        game.chanceQueue = game.chanceQueue.filter((id) => id !== team.id);
        break;
      }
      case 'set_avatar': {
        const team = findTeam(data.teamId);
        const preset = Number(data.avatarPreset);
        if (!team || !isActiveTeam(team) || !Number.isInteger(preset) || preset < 0 || preset > 10) {
          ok = false; error = 'Invalid team or avatar preset'; break;
        }
        team.avatarPreset = preset;
        break;
      }
      case 'save_chance_card': {
        if (game.setupLocked || game.state !== 'LOBBY') {
          ok = false; error = 'Chance options lock when the game starts'; break;
        }
        const card = {
          id: String(data.card && data.card.id || `card-${Date.now()}`).replace(/[^a-z0-9-]/gi, '-'),
          label: String(data.card && data.card.label || '').trim().slice(0, 32),
          effect: data.card && data.card.effect,
          value: Number(data.card && data.card.value) || 0,
          color: String(data.card && data.card.color || '#2ef2c4')
        };
        error = validateChanceCard(card);
        if (error) { ok = false; break; }
        const index = game.chanceCards.findIndex((item) => item.id === card.id);
        if (index >= 0) game.chanceCards[index] = card;
        else game.chanceCards.push(card);
        saveChanceCards(game.chanceCards);
        break;
      }
      case 'delete_chance_card': {
        if (game.setupLocked || game.chanceCards.length <= 1) {
          ok = false; error = 'Keep at least one card and edit only in the lobby'; break;
        }
        game.chanceCards = game.chanceCards.filter((card) => card.id !== data.cardId);
        saveChanceCards(game.chanceCards);
        break;
      }
      case 'set_streak_config': {
        const cur = (game.settings && game.settings.streak) || {};
        game.settings.streak = {
          enabled: typeof data.enabled === 'boolean' ? data.enabled : cur.enabled !== false,
          threshold: Math.max(1, Math.min(10, Number(data.threshold) || cur.threshold || 2)),
          bonusPerStep: Math.max(0, Math.min(500, Number(data.bonusPerStep) || cur.bonusPerStep || 50)),
          maxBonus: Math.max(0, Math.min(2000, Number(data.maxBonus) || cur.maxBonus || 200))
        };
        break;
      }
      case 'update_settings': {
        game.settings = {
          // Background music is intentionally disabled; keep only event SFX.
          music: false,
          sfx:
            typeof data.sfx === 'boolean'
              ? data.sfx
              : game.settings.sfx,
          haptics:
            typeof data.haptics === 'boolean'
              ? data.haptics
              : game.settings.haptics,
          streak: game.settings.streak
        };
        break;
      }
      case 'start_game': {
        game.setupLocked = true;
        if (game.state === 'LOBBY') {
          game.state = 'CATEGORY_SELECT';
          if (!game.questionNumber) game.round = 1;
          resetQuestionFields();
        }
        break;
      }
      case 'open_category': {
        const catId = data.categoryId;
        const cat = game.categories[catId];
        if (!cat || !game.enabledCategoryIds.includes(catId)) {
          ok = false; error = 'Category not found'; break;
        }
        game.currentCategory = catId;
        game.state = 'CATEGORY_SELECT';
        // Stamps the pick so the big screen can play the "category chosen" beat
        // before the host loads a question.
        game.categoryPickedAt = Date.now();
        io.emit('category_picked', { id: cat.id, name: cat.name, color: cat.color });
        break;
      }
      case 'clear_category': {
        game.currentCategory = null;
        clearCategoryIntro();
        game.state = 'CATEGORY_SELECT';
        break;
      }
      case 'return_to_lobby': {
        clearTimer();
        resetQuestionFields();
        game.state = 'LOBBY';
        game.currentCategory = null;
        clearCategoryIntro();
        game.buzzerMode = false;
        game.hotSeatTeamId = null;
        game.chancePhase = null;
        game.chanceDrawerTeamId = null;
        game.lastChanceResult = null;
        if (data.unlockSetup) game.setupLocked = false;
        break;
      }
      case 'set_joins_locked': {
        game.joinsLocked = !!data.locked;
        break;
      }
      case 'rotate_player_pin': {
        game.playerPin = makePlayerPin();
        break;
      }
      case 'undo_score': {
        const last = game.lastScoreChange;
        if (!last || last.undone) { ok = false; error = 'Nothing to undo'; break; }
        const team = findTeam(last.teamId);
        if (!team) { ok = false; error = 'That team is gone'; break; }
        team.score = Math.max(0, team.score - (Number(last.delta) || 0));
        game.lastScoreChange = { ...last, undone: true };
        break;
      }
      case 'pick_question': {
        const catId = data.categoryId || game.currentCategory;
        const qId = data.questionId;
        const cat = game.categories[catId];
        if (!cat || !game.enabledCategoryIds.includes(catId)) {
          ok = false;
          error = 'Category not found';
          break;
        }
        const q = cat.questions.find((x) => x.id === qId);
        if (!q || q.used) {
          ok = false;
          error = 'Question unavailable';
          break;
        }
        // Announce the category on the big screen first, then roll the question.
        // The timer only starts once the question is actually on screen.
        stageQuestion(catId, qId, data.timerSeconds, data.skipIntro);
        break;
      }
      case 'skip_category_intro': {
        if (!game.stagedQuestion) { ok = false; error = 'No question is queued'; break; }
        beginStagedQuestion();
        break;
      }
      case 'start_timer': {
        if (game.state === 'QUESTION_ACTIVE') {
          const dur = Number(data.seconds) || game.timerDuration;
          startTimer(dur);
        } else {
          ok = false; error = 'No active question';
        }
        break;
      }
      case 'set_default_timer': {
        const seconds = Number(data.seconds);
        if (!Number.isFinite(seconds) || seconds < 5 || seconds > 180) {
          ok = false; error = 'Timer must be between 5 and 180 seconds';
        } else game.defaultTimerSeconds = Math.round(seconds);
        break;
      }
      case 'pause_timer': {
        if (game.state !== 'QUESTION_ACTIVE' || game.timerPaused) {
          ok = false; error = 'Timer is not running';
        } else pauseTimer();
        break;
      }
      case 'resume_timer': {
        if (game.state !== 'QUESTION_ACTIVE' || !game.timerPaused) {
          ok = false; error = 'Timer is not paused';
        } else resumeTimer();
        break;
      }
      case 'adjust_timer': {
        if (game.state !== 'QUESTION_ACTIVE') { ok = false; error = 'No active question'; break; }
        game.timerRemaining = Math.max(1, Math.min(180, game.timerRemaining + Number(data.delta || 0)));
        game.timerDuration = Math.max(game.timerDuration, game.timerRemaining);
        io.emit('timer_tick', { remaining: game.timerRemaining, duration: game.timerDuration, paused: game.timerPaused });
        break;
      }
      case 'force_reveal': {
        if (game.state === 'QUESTION_ACTIVE') doReveal();
        else { ok = false; error = 'No active question to reveal'; }
        break;
      }
      case 'next': {
        clearTimer();
        resetQuestionFields();
        game.hotSeatTeamId = null;
        game.buzzerMode = false;
        game.lastChanceResult = null;

        clearCategoryIntro();
        if (game.currentCategory && categoryComplete(game.currentCategory)) {
          openChanceOptIn();
        } else {
          game.state = 'CATEGORY_SELECT';
        }
        break;
      }
      case 'hot_seat': {
        game.hotSeatTeamId = data.teamId || null;
        game.buzzerMode = false;
        break;
      }
      case 'set_round_type': {
        if (game.dayMode !== 2 || !['SOLO', 'BUZZER'].includes(data.roundType)) {
          ok = false; error = 'Round type is only available in Day 2'; break;
        }
        game.roundType = data.roundType;
        game.buzzerMode = data.roundType === 'BUZZER';
        game.hotSeatTeamId = data.roundType === 'SOLO' && isActiveTeam(findTeam(data.teamId) || {}) ? data.teamId : null;
        if (data.roundType === 'SOLO' && !game.hotSeatTeamId) {
          ok = false; error = 'Choose the team taking the Solo Turn';
        }
        break;
      }
      case 'buzzer_battle': {
        game.buzzerMode = !!data.enabled;
        if (game.buzzerMode) game.hotSeatTeamId = null;
        break;
      }
      case 'adjust_score': {
        const team = findTeam(data.teamId);
        if (team && isActiveTeam(team)) {
          const delta = Number(data.delta) || 0;
          const before = team.score;
          team.score = Math.max(0, team.score + delta);
          // Record what actually landed after clamping, so undo reverses it exactly.
          game.lastScoreChange = {
            teamId: team.id,
            teamName: team.name,
            delta: team.score - before,
            requested: delta,
            score: team.score,
            at: Date.now()
          };
        }
        break;
      }
      case 'force_chance':
      case 'open_chance_opt_in': {
        if (game.state === 'QUESTION_ACTIVE') {
          ok = false; error = 'Reveal or skip this question first, then open Chance Bowl';
          break;
        }
        if (game.state === 'CHANCE_OPT_IN' || game.state === 'CHANCE_DRAW') {
          ok = false; error = 'Chance Bowl is already open';
          break;
        }
        game.setupLocked = true;
        openChanceOptIn();
        break;
      }
      case 'close_chance_opt_in': {
        if (game.state !== 'CHANCE_OPT_IN') {
          ok = false;
          error = 'Chance voting is not open';
        } else {
          closeChanceOptIn();
        }
        break;
      }
      case 'pull_chance': {
        if (game.state !== 'CHANCE_DRAW' || game.chanceDrawLocked || game.chancePhase === 'SUMMARY') {
          ok = false;
          error = game.chancePhase === 'SUMMARY'
            ? 'Every team has drawn — end the Chance Bowl'
            : 'No unlocked Chance Bowl draw';
          break;
        }
        const teamId = game.chanceDrawerTeamId;
        const requestedCard = data.cardId && game.chanceCards.find((item) => item.id === data.cardId);
        const card = requestedCard || pickChanceCard();
        if (card.effect === 'STEAL_POINTS' && game.chanceQueue.filter((id) => id !== teamId).length) {
          game.pendingChanceCard = card;
          game.chancePhase = 'TARGET_SELECT';
          io.emit('chance_card_drawn', { card, drawerTeamId: teamId, needsTarget: true });
        } else {
          game.chanceDrawLocked = true;
          const result = applyChance(card, teamId, data.targetTeamId);
          io.emit('chance_result', result);
        }
        break;
      }
      case 'select_chance_target': {
        if (game.chancePhase !== 'TARGET_SELECT' || !game.pendingChanceCard) {
          ok = false; error = 'No Chance target is waiting'; break;
        }
        const result = applyChance(game.pendingChanceCard, game.chanceDrawerTeamId, data.targetTeamId);
        if (result.error) { ok = false; error = result.error; break; }
        game.pendingChanceCard = null;
        game.chancePhase = 'DRAWING';
        game.chanceDrawLocked = true;
        io.emit('chance_result', { ...result, alreadySpun: true });
        break;
      }
      case 'advance_chance_draw': {
        if (!advanceChanceDraw()) {
          ok = false;
          error = game.chancePhase === 'SUMMARY'
            ? 'All draws are done — end the Chance Bowl'
            : 'Draw a card before advancing';
        }
        break;
      }
      case 'end_chance_bowl': {
        game.state = 'LEADERBOARD';
        game.chancePhase = 'COMPLETE';
        game.chanceDrawerTeamId = null;
        break;
      }
      case 'show_leaderboard': {
        game.state = 'LEADERBOARD';
        break;
      }
      case 'finish_game': {
        clearTimer();
        resetQuestionFields();
        game.state = 'GAME_OVER';
        break;
      }
      case 'back_to_categories': {
        clearTimer();
        resetQuestionFields();
        game.state = 'CATEGORY_SELECT';
        game.currentCategory = null;
        clearCategoryIntro();
        game.buzzerMode = false;
        game.hotSeatTeamId = null;
        break;
      }
      case 'reset_round': {
        clearTimer();
        resetQuestionFields();
        game.state = 'CATEGORY_SELECT';
        clearCategoryIntro();
        break;
      }
      case 'reset_game': {
        clearTimer();
        clearCategoryIntro();
        const keptPin = game.playerPin;
        dropSnapshot();
        game = createGame();
        game.playerPin = keptPin;
        break;
      }
      case 'replay_audio': {
        const q = game.currentQuestion;
        if (!q || !(q.audioUrl || (q.melody && q.melody.length))) {
          ok = false;
          error = 'No audio on the current question';
          break;
        }
        io.emit('replay_audio', { audioUrl: q.audioUrl || null, melody: q.melody || null });
        break;
      }
      default:
        ok = false;
        error = `Unknown action: ${action}`;
    }

    broadcastState();
    if (typeof cb === 'function') cb({ ok, error });
  });

  socket.on('disconnect', () => {
    hostSockets.delete(socket.id);
    const playerId = socket.data.playerId;
    if (socket.data.role === 'team' && playerId) {
      const team = findTeamByPlayer(playerId);
      // Hold the seat: a locked phone screen must not cost a team its answers,
      // its place in the Chance Bowl queue, or its avatar on the big screen.
      if (team && !team.disconnectedAt) team.disconnectedAt = Date.now();
      broadcastState();
      return;
    }
    if (socket.data.role === 'audience' && playerId) {
      game.audiences = game.audiences.filter((id) => id !== playerId);
    }
    broadcastState();
  });
});

app.get('/healthz', (_req, res) => {
  res.json({ ok: true, state: game.state, teams: game.activeTeamCount, uptime: process.uptime() });
});

restoreSnapshot();
setInterval(sweepPresence, 5000);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    writeSnapshot();
    process.exit(0);
  });
}

server.listen(PORT, '0.0.0.0', () => {
  const ip = getLanIp();
  const base = game.baseUrl;
  console.log('');
  console.log('  BUZZROOM — GAME SHOW LIVE');
  console.log('  ------------------------------');
  console.log('');
  console.log(`  Big TV:   ${base}/display.html`);
  console.log(`  Players:  ${base}/player.html   (PIN ${game.playerPin})`);
  console.log(`  Audience: ${base}/audience.html`);
  console.log(`  Admin:    http://localhost:${PORT}/admin.html`);
  console.log('');
  console.log(`  Local TV: http://localhost:${PORT}/display.html   (LAN ${ip})`);
  console.log(`  Host PIN: ${HOST_PIN}`);
  if (!PUBLIC_BASE_URL) {
    console.log('  Tip: set PUBLIC_BASE_URL when deploying so QR codes point at the public origin.');
  }
  if (HOST_PIN === 'buzzroom') {
    console.log('  WARNING: default host PIN in use. Set BUZZROOM_HOST_PIN before going public.');
  }
  console.log('');
});
