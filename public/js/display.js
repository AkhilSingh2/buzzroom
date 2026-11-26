/* Buzzroom — read-only big-screen show renderer */
(function () {
  'use strict';

  const socket = io();
  const $ = (id) => document.getElementById(id);
  const CIRC = 2 * Math.PI * 38;
  let state = null;
  let lastTick = null;
  let currentQuestionId = null;
  let wheelBuilt = false;
  let wheelSignature = '';
  const mascotEls = new Map();
  const OPTION_LETTERS = ['A', 'B', 'C', 'D'];
  const OPTION_CLASSES = ['a', 'b', 'c', 'd'];
  // Reveal runs in two beats: show every team's pick, then reveal the answer.
  const PICKS_HOLD_MS = 5000;
  let revealPhase = null;
  let revealKey = null;
  let revealTimer = null;
  let pendingRevealSound = null;
  let clueImage = null;
  let clueSrc = '';
  let pixelAnim = null;
  let pixelBlock = 1;

  $('sound-gate').addEventListener('pointerdown', () => {
    BuzzAudio.unlock();
    BuzzAudio.setSfxEnabled(!state || !state.settings || state.settings.sfx !== false);
    BuzzAudio.setMusicEnabled(false);
    $('sound-gate').classList.add('hidden');
  });

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showView(id) {
    document.querySelectorAll('.show-view').forEach((el) => {
      el.classList.toggle('active', el.id === id);
    });
  }

  function ensureMascots() {
    const grid = $('mascot-grid');
    const visibleTeams = (state.teams || []).filter((team) => team.claimed);
    const activeIds = new Set(visibleTeams.map((team) => team.id));
    for (const [id, el] of mascotEls) {
      if (!activeIds.has(id)) { el.remove(); mascotEls.delete(id); }
    }
    visibleTeams.forEach((team) => {
      if (mascotEls.has(team.id)) return;
      const el = BuzzMascots.create(team);
      mascotEls.set(team.id, el);
      grid.appendChild(el);
    });
    grid.classList.toggle('trio', visibleTeams.length > 0 && visibleTeams.length <= 3);
  }

  function mascotMode(team) {
    if (!team.connected) return ['idle', ''];
    if (state.state === 'QUESTION_ACTIVE') {
      if (state.buzzerWinner === team.id) return ['buzzed', 'BUZZED!'];
      if (state.hotSeatTeamId === team.id) return ['hotseat', 'HOT SEAT'];
      if (team.lockedOut) return ['wrong', 'LOCKED OUT'];
      if (state.answerStatus && state.answerStatus[team.id] === 'answered') {
        return ['answered', 'LOCKED IN'];
      }
      return ['thinking', 'THINKING…'];
    }
    if (state.state === 'REVEAL' && state.revealResults) {
      const result = state.revealResults.results.find((r) => r.teamId === team.id);
      if (!result || result.answer === null) return ['idle', ''];
      if (revealPhase !== 'answer') return ['answered', 'LOCKED IN'];
      return result.correct
        ? ['correct', result.delta > 0 ? `+${result.delta}` : 'CORRECT!']
        : ['wrong', result.delta < 0 ? `${result.delta}` : 'OH NO!'];
    }
    if (state.state === 'CHANCE_OPT_IN') {
      const vote = state.chanceVotes && state.chanceVotes[team.id];
      if (vote === true) return ['opted-in', "I'M IN!"];
      if (vote === false) return ['opted-out', "I'M OUT"];
      return ['thinking', 'DECIDING…'];
    }
    if (state.state === 'CHANCE_DRAW') {
      if (state.chanceDrawerTeamId === team.id) {
        return ['chance', state.chanceDrawLocked ? 'CARD DRAWN!' : 'MY TURN!'];
      }
      if ((state.chanceQueue || []).includes(team.id)) return ['opted-in', 'IN THE BOWL'];
      return ['opted-out', 'SAFE'];
    }
    return ['idle', ''];
  }

  function renderMascots() {
    ensureMascots();
    (state.teams || []).filter((team) => team.claimed).forEach((team) => {
      const el = mascotEls.get(team.id);
      const [mode, label] = mascotMode(team);
      BuzzMascots.update(el, team, mode, label);
      el.classList.toggle('chance-front', (state.chanceQueue || []).includes(team.id));
      el.classList.toggle('chance-current-team', state.chanceDrawerTeamId === team.id);
      const streak = team.streak || 0;
      let badge = el.querySelector('.streak-badge');
      if (streak >= 2) {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'streak-badge';
          el.appendChild(badge);
        }
        badge.textContent = `🔥 ${streak}`;
        badge.hidden = false;
      } else if (badge) {
        badge.hidden = true;
      }
    });
  }

  function renderHeader() {
    const qn = state.questionNumber || state.round || 0;
    $('round-badge').textContent = qn ? `QUESTION ${qn}` : (state.state === 'GAME_OVER' ? 'FINAL' : 'QUESTION —');
  }

  function renderLobby() {
    showView('view-lobby');
    const count = state.teams.filter((team) => team.connected && team.claimed).length;
    $('lobby-count').textContent = count
      ? `${count} OF ${state.activeTeamCount || state.teams.length} TEAMS CONNECTED`
      : 'WAITING FOR TEAMS';
  }

  // How long the "category locked in" slate plays before it settles into the
  // standing-by card while the host loads a question.
  const CATEGORY_REVEAL_MS = 3200;
  let categoryRevealTimer = null;

  function renderCategory() {
    showView('view-category');
    const picked = state.currentCategory
      ? (state.categories || {})[state.currentCategory]
      : null;

    $('category-marquee').innerHTML = Object.values(state.categories || {})
      .map((cat) => `<span style="--cat:${cat.color}" class="${
        picked && cat.id === picked.id ? 'picked' : ''}">${escapeHtml(cat.name)}</span>`)
      .join('');

    $('category-board').classList.toggle('hidden', !!picked);
    $('category-locked').classList.toggle('hidden', !picked);
    if (!picked) {
      document.body.classList.remove('category-reveal');
      return;
    }

    $('category-locked-name').textContent = picked.name;
    $('category-locked-name').style.setProperty('--cat', picked.color);
    const holdMs = state.categoryIntroMs || CATEGORY_REVEAL_MS;
    const remaining = state.categoryPickedAt
      ? holdMs - (Date.now() - state.categoryPickedAt)
      : 0;
    const fresh = remaining > 0;
    const idleText = state.questionQueued ? 'Question coming up…' : 'Standing by for the question';
    $('category-locked-sub').textContent = fresh
      ? (state.questionQueued ? 'Question coming up…' : 'Get ready…')
      : idleText;
    document.body.classList.toggle('category-reveal', fresh);

    // Drop out of the big reveal on our own clock so the slate doesn't sit
    // flashing until the host happens to send the next state update.
    clearTimeout(categoryRevealTimer);
    if (fresh) {
      categoryRevealTimer = setTimeout(() => {
        document.body.classList.remove('category-reveal');
        $('category-locked-sub').textContent = idleText;
      }, remaining);
    }
  }

  function stopPixelAnim() {
    if (pixelAnim) cancelAnimationFrame(pixelAnim);
    pixelAnim = null;
  }

  function drawPixel(canvas, img, block) {
    if (!canvas || !img || !img.naturalWidth) return;
    const parent = canvas.parentElement;
    const maxW = Math.max(240, (parent && parent.clientWidth) || 860);
    const maxH = Math.max(180, (parent && parent.clientHeight) || 420);
    const ratio = img.naturalWidth / img.naturalHeight;
    let w = maxW;
    let h = w / ratio;
    if (h > maxH) {
      h = maxH;
      w = h * ratio;
    }
    canvas.width = Math.round(w);
    canvas.height = Math.round(h);
    const ctx = canvas.getContext('2d');
    const b = Math.max(1, block);
    ctx.clearRect(0, 0, w, h);
    const crisp = b <= 1.5;
    ctx.imageSmoothingEnabled = crisp;
    if (crisp) {
      ctx.fillStyle = '#f3efe6';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      canvas.classList.add('logo-plate');
      return;
    }
    canvas.classList.remove('logo-plate');
    ctx.imageSmoothingEnabled = false;
    const sw = Math.max(1, Math.round(w / b));
    const sh = Math.max(1, Math.round(h / b));
    ctx.drawImage(img, 0, 0, sw, sh);
    ctx.drawImage(canvas, 0, 0, sw, sh, 0, 0, w, h);
  }

  function paintClue() {
    if (!clueImage || !clueImage.naturalWidth) return;
    const qView = state && state.state === 'QUESTION_ACTIVE';
    const rView = state && state.state === 'REVEAL';
    $('visual-stage').classList.toggle('hidden', !qView);
    $('reveal-visual-stage').classList.toggle('hidden', !rView);
    if (qView) drawPixel($('q-pixel'), clueImage, pixelBlock);
    if (rView) drawPixel($('reveal-pixel'), clueImage, pixelBlock);
  }

  function animatePixelTo(target, duration) {
    stopPixelAnim();
    const start = pixelBlock;
    const from = Date.now();
    function tick() {
      const t = Math.min(1, (Date.now() - from) / duration);
      const ease = 1 - Math.pow(1 - t, 3);
      pixelBlock = start + (target - start) * ease;
      paintClue();
      if (t < 1) pixelAnim = requestAnimationFrame(tick);
      else {
        pixelBlock = target;
        paintClue();
        pixelAnim = null;
      }
    }
    pixelAnim = requestAnimationFrame(tick);
  }

  function setVisualClue(q, { reveal } = {}) {
    const has = !!(q && q.image);
    $('view-question').classList.toggle('has-visual', has);
    if (!has) {
      stopPixelAnim();
      clueSrc = '';
      $('visual-stage').classList.add('hidden');
      $('reveal-visual-stage').classList.add('hidden');
      return;
    }
    const pixelate = q.pixelate === true;
    const mosaic = Number(q.pixelBlocks) || 28;
    const target = !pixelate || reveal ? 1 : mosaic;
    const same = clueSrc === q.image;
    if (!same) {
      clueSrc = q.image;
      stopPixelAnim();
      pixelBlock = target;
      clueImage = new Image();
      clueImage.onload = () => paintClue();
      clueImage.src = q.image;
    } else if (Math.abs(pixelBlock - target) > 0.5) {
      animatePixelTo(target, reveal ? 1100 : 280);
    } else {
      pixelBlock = target;
      paintClue();
    }
    requestAnimationFrame(() => {
      paintClue();
      requestAnimationFrame(paintClue);
    });
  }

  function renderReveal() {
    showView('view-reveal');
    const q = state.currentQuestion;
    if (!q || !state.revealResults) return;
    const answerOut = revealPhase === 'answer';
    const correctIndex = state.revealResults.correctIndex;
    const teamById = new Map(
      state.teams.filter((team) => team.claimed).map((team) => [team.id, team])
    );
    const results = state.revealResults.results.filter((item) => teamById.has(item.teamId));

    $('reveal-category').textContent = q.categoryName || q.category || 'QUESTION';
    $('reveal-question').textContent = q.question;
    $('reveal-cue').textContent = answerOut
      ? `CORRECT ANSWER — ${OPTION_LETTERS[correctIndex]}`
      : 'WHO PICKED WHAT';
    $('reveal-cue').classList.toggle('is-answer', answerOut);

    const columns = $('reveal-columns');
    columns.classList.toggle('answer-out', answerOut);
    columns.innerHTML = (q.options || [])
      .map((option, index) => {
        const stateClass = answerOut
          ? index === correctIndex
            ? ' correct'
            : ' wrong'
          : '';
        const pickers = results.filter((item) => item.answer === index);
        return `<div class="reveal-column ${OPTION_CLASSES[index]}${stateClass}" style="--delay:${index * 110}ms">
          <div class="reveal-option">
            <span class="letter">${OPTION_LETTERS[index]}</span>
            <span class="reveal-option-text">${escapeHtml(option)}</span>
            ${answerOut && index === correctIndex ? '<span class="reveal-tick">✓</span>' : ''}
          </div>
          <div class="reveal-pickers">
            ${pickers
              .map(
                (item, order) => `<div class="reveal-picker" style="--delay:${order * 130}ms">
                  <span class="picker-avatar">${BuzzMascots.svgFor(teamById.get(item.teamId))}</span>
                  <span class="picker-name">${escapeHtml(item.name)}</span>
                  ${answerOut && item.delta ? `<em>${item.delta > 0 ? '+' : ''}${item.delta}</em>` : ''}
                  ${answerOut && item.streakBonus ? `<span class="streak-bonus">+${item.streakBonus} STREAK</span>` : ''}
                  ${answerOut && item.streak >= 2 ? `<span class="streak-mini">🔥${item.streak}</span>` : ''}
                </div>`
              )
              .join('')}
          </div>
        </div>`;
      })
      .join('');

    const silent = results.filter((item) => item.answer === null);
    $('reveal-noanswer').innerHTML = silent.length
      ? `<span>NO ANSWER</span>${silent
          .map((item) => `<strong>${escapeHtml(item.name)}</strong>`)
          .join('')}`
      : '';
    setVisualClue(q, { reveal: answerOut });
  }

  function renderQuestion() {
    showView('view-question');
    const q = state.currentQuestion;
    if (!q) return;
    $('q-category').textContent = q.categoryName || q.category || 'QUESTION';
    $('q-type').textContent = (q.type || 'mcq').toUpperCase();
    $('q-text').textContent = q.question;

    setVisualClue(q, { reveal: false });
    $('audio-clue').classList.toggle('hidden', !(q.melody || q.audioUrl));

    $('answer-grid').innerHTML = (q.options || [])
      .map(
        (option, index) => `<div class="answer-block ${OPTION_CLASSES[index]}">
          <span class="letter">${OPTION_LETTERS[index]}</span>
          <span class="answer-text">${escapeHtml(option)}</span>
        </div>`
      )
      .join('');

    const eligible = state.teams.filter(
      (team) =>
        team.connected &&
        !team.lockedOut &&
        (!state.hotSeatTeamId || state.hotSeatTeamId === team.id)
    ).length;
    $('answered-bar').textContent = state.buzzerMode
      ? state.buzzerWinner
        ? 'ANSWERING NOW'
        : 'BUZZERS ARE OPEN'
      : `${state.answeredCount || 0} / ${eligible} TEAMS LOCKED IN`;

    const banner = $('buzz-banner');
    if (state.buzzerWinner) {
      const team = state.teams.find((item) => item.id === state.buzzerWinner);
      banner.textContent = `${team ? team.name : 'TEAM'} HIT THE BUZZER!`;
      banner.classList.remove('hidden');
    } else if (state.hotSeatTeamId) {
      const team = state.teams.find((item) => item.id === state.hotSeatTeamId);
      banner.textContent = `HOT SEAT: ${team ? team.name : ''}`;
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }

    updateTimer(state.timerRemaining, state.timerDuration);
  }

  function updateTimer(remaining, duration) {
    $('timer-num').textContent = Math.max(0, remaining);
    const progress = $('timer-progress');
    progress.style.strokeDasharray = String(CIRC);
    progress.style.strokeDashoffset = String(
      CIRC * (1 - (duration ? remaining / duration : 0))
    );
    progress.classList.toggle('urgent', remaining > 0 && remaining <= 5);
    $('timer-num').classList.toggle('paused', !!(state && state.timerPaused));
    if (
      state &&
      state.state === 'QUESTION_ACTIVE' &&
      remaining > 0 &&
      remaining <= 5 &&
      remaining !== lastTick
    ) {
      BuzzAudio.play('tick');
    }
    lastTick = remaining;
  }

  function renderOptIn() {
    showView('view-chance-optin');
    const connected = state.teams.filter((team) => team.connected);
    const votes = state.chanceVotes || {};
    const yes = connected.filter((team) => votes[team.id] === true).length;
    const no = connected.filter((team) => votes[team.id] === false).length;
    $('yes-count').textContent = yes;
    $('no-count').textContent = no;
    $('waiting-count').textContent = connected.length - yes - no;
    $('chance-participants').innerHTML = connected
      .filter((team) => votes[team.id] === true)
      .map((team) => `<span>${escapeHtml(team.name)} STEPS FORWARD</span>`)
      .join('');
  }

  function wheelSliceColor(hex) {
    const raw = String(hex || '#888888').replace('#', '');
    const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw.padEnd(6, '0').slice(0, 6);
    const r = parseInt(full.slice(0, 2), 16) || 0;
    const g = parseInt(full.slice(2, 4), 16) || 0;
    const b = parseInt(full.slice(4, 6), 16) || 0;
    // Darken + desaturate so slices stay readable on the yellow stage
    const mix = 0.55;
    const nr = Math.round(r * mix + 20);
    const ng = Math.round(g * mix + 16);
    const nb = Math.round(b * mix + 12);
    const luminance = (0.2126 * nr + 0.7152 * ng + 0.0722 * nb) / 255;
    return {
      fill: `rgb(${nr}, ${ng}, ${nb})`,
      text: luminance > 0.55 ? '#101010' : '#ffffff'
    };
  }

  function buildWheel() {
    const cards = state.chanceCards || [];
    const signature = cards.map((card) => `${card.id}:${card.label}:${card.color}`).join('|');
    if (wheelBuilt && signature === wheelSignature) return;
    const n = cards.length || 4;
    const wheel = $('chance-wheel');
    wheel.innerHTML = '';
    const stops = [];
    cards.forEach((card, i) => {
      const slice = wheelSliceColor(card.color);
      const start = (360 / n) * i;
      const end = (360 / n) * (i + 1);
      // Thin black divider between slices
      stops.push(`${slice.fill} ${start}deg ${Math.max(start, end - 1.2)}deg`);
      stops.push(`#050505 ${Math.max(start, end - 1.2)}deg ${end}deg`);
    });
    wheel.style.background = `conic-gradient(from -90deg, ${stops.join(',')})`;
    cards.forEach((card, i) => {
      const slice = wheelSliceColor(card.color);
      const label = document.createElement('span');
      label.className = 'wheel-label';
      label.style.color = slice.text;
      label.style.transform = `rotate(${(360 / n) * i + 360 / n / 2 - 90}deg)`;
      label.textContent = card.label;
      wheel.appendChild(label);
    });
    wheelBuilt = true;
    wheelSignature = signature;
  }

  function spinWheel(cardId) {
    const cards = state.chanceCards || [];
    const index = cards.findIndex((card) => card.id === cardId);
    if (index < 0) return;
    const wheel = $('chance-wheel');
    const mid = (360 / cards.length) * index + 360 / cards.length / 2;
    wheel.style.transition = 'none';
    wheel.style.transform = 'rotate(0deg)';
    void wheel.offsetWidth;
    wheel.style.transition = 'transform 4.8s cubic-bezier(.08,.72,.06,1)';
    wheel.style.transform = `rotate(${5 * 360 + 360 - mid}deg)`;
  }

  function renderChanceDraw() {
    showView('view-chance-draw');
    const summary = state.chancePhase === 'SUMMARY';
    // The summary beat pulls the wheel out of the way so the wide shot of every
    // team and the badges they won is the whole screen.
    document.body.classList.toggle('chance-fullscreen', !summary);
    document.body.classList.toggle('chance-summary', summary);
    if (!wheelBuilt) buildWheel();

    if (summary) {
      $('chance-drawer-label').textContent = 'EVERY TEAM HAS DRAWN';
      $('chance-progress').textContent = `${state.chanceQueue.length} TEAMS TOOK THE RISK`;
      $('chance-result-text').innerHTML = (state.chanceQueue || [])
        .map((id) => state.teams.find((team) => team.id === id))
        .filter(Boolean)
        .map((team) => `<div class="chance-summary-row"><strong>${escapeHtml(team.name)}</strong><span>${
          (team.chanceBadges || []).map((badge) =>
            `<i style="--cat:${badge.color}">${escapeHtml(badge.label)}</i>`).join('') || '<em>nothing</em>'
        }</span><b>${team.score}</b></div>`)
        .join('');
      return;
    }

    const drawer = state.teams.find((team) => team.id === state.chanceDrawerTeamId);
    $('chance-drawer-label').textContent = drawer
      ? `${drawer.name}, STEP UP!`
      : 'CHANCE BOWL COMPLETE';
    $('chance-progress').textContent = state.chanceQueue.length
      ? `DRAW ${Math.min(state.chanceQueueIndex + 1, state.chanceQueue.length)} OF ${state.chanceQueue.length}`
      : '';
    $('chance-result-text').textContent = state.lastChanceResult
      ? state.lastChanceResult.message
      : state.chancePhase === 'TARGET_SELECT'
        ? `${drawer ? drawer.name : 'The team'} is choosing a steal target…`
      : drawer
        ? 'THE ADMIN WILL SPIN THE WHEEL'
        : '';
  }

  function flyChit(result) {
    const chit = $('chance-chit');
    if (!chit || !result || !result.card) return;
    chit.textContent = result.card.label;
    chit.style.setProperty('--card-color', result.card.color || '#2ef2c4');
    chit.classList.remove('fly');
    void chit.offsetWidth;
    chit.classList.add('fly');
    setTimeout(() => chit.classList.remove('fly'), 4700);
  }

  const BAR_COLORS = ['#2ef2c4', '#ff5f6d', '#36d1dc', '#7ef29d', '#b68cff', '#ff9a62', '#65f4ff', '#f784d7', '#d5ff52', '#ffc46b', '#f5f5f5'];

  function renderLeaderboard(finals) {
    showView('view-leaderboard');
    document.body.classList.toggle('game-finals', !!finals);
    const kicker = $('leaderboard-kicker');
    const title = $('leaderboard-title');
    if (kicker) kicker.textContent = finals ? 'AND THE WINNERS ARE' : 'CURRENT STANDINGS';
    if (title) title.textContent = finals ? 'FINAL FOUR' : 'LEADERBOARD';
    const teams = (state.teams || []).filter((team) => team.claimed || team.score > 0);
    const shown = finals ? teams.slice(0, 4) : teams.slice(0, 11);
    const maxScore = Math.max(1, ...shown.map((team) => Number(team.score) || 0));
    $('podium').classList.toggle('finals-podium', !!finals);
    $('podium').innerHTML = shown.map((team, index) => {
      const pct = Math.max(18, Math.round(((Number(team.score) || 0) / maxScore) * 100));
      const color = BAR_COLORS[index % BAR_COLORS.length];
      const streak = team.streak || 0;
      return `<div class="podium-row place-${index + 1}" style="--bar:${color};--fill:${pct}%">
          <span class="podium-rank">${index === 0 ? '<b class="crown">👑</b>' : ''}${index + 1}</span>
          <span class="podium-name">${escapeHtml(team.name)}${streak >= 2 ? `<em class="streak-chip">🔥 ${streak}</em>` : ''}</span>
          <strong>${team.score}</strong>
        </div>`;
    }).join('');
    if (finals) {
      if (!finalsLive) {
        finalsLive = true;
        startConfetti();
      }
    } else {
      finalsLive = false;
      stopConfetti();
    }
  }

  let confettiTimer = null;
  let confettiBits = [];
  let finalsLive = false;
  function startConfetti() {
    const canvas = $('fx-confetti');
    if (!canvas) return;
    canvas.classList.remove('hidden');
    const ctx = canvas.getContext('2d');
    const resize = () => {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    };
    resize();
    if (!confettiBits.length) {
      confettiBits = Array.from({ length: 140 }, () => ({
        x: Math.random(),
        y: Math.random() * -1,
        s: 6 + Math.random() * 8,
        v: 0.35 + Math.random() * 0.7,
        r: Math.random() * Math.PI,
        c: BAR_COLORS[Math.floor(Math.random() * 8)]
      }));
    }
    if (confettiTimer) return;
    function tick() {
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);
      confettiBits.forEach((bit) => {
        bit.y += bit.v * 0.012;
        bit.x += Math.sin(bit.y * 8 + bit.r) * 0.002;
        if (bit.y > 1.1) bit.y = -0.05;
        ctx.save();
        ctx.translate(bit.x * w, bit.y * h);
        ctx.rotate(bit.r + bit.y * 6);
        ctx.fillStyle = bit.c;
        ctx.fillRect(-bit.s / 2, -bit.s / 4, bit.s, bit.s / 2);
        ctx.restore();
      });
      confettiTimer = requestAnimationFrame(tick);
    }
    tick();
    if (window.BuzzStage3D && BuzzStage3D.celebrate) BuzzStage3D.celebrate();
  }
  function stopConfetti() {
    const canvas = $('fx-confetti');
    if (canvas) canvas.classList.add('hidden');
    if (confettiTimer) cancelAnimationFrame(confettiTimer);
    confettiTimer = null;
    confettiBits = [];
    finalsLive = false;
  }

  function render() {
    renderHeader();
    renderMascots();
    if (window.BuzzStage3D) {
      try { BuzzStage3D.sync(state); } catch (error) { console.warn('stage3d', error); }
    }
    if (state.state !== 'CHANCE_DRAW') {
      document.body.classList.remove('chance-fullscreen');
      document.body.classList.remove('chance-summary');
    }
    if (state.state !== 'GAME_OVER') {
      document.body.classList.remove('game-finals');
      stopConfetti();
    }
    switch (state.state) {
      case 'LOBBY':
        renderLobby();
        break;
      case 'CATEGORY_SELECT':
        renderCategory();
        break;
      case 'QUESTION_ACTIVE':
        renderQuestion();
        break;
      case 'REVEAL':
        renderReveal();
        break;
      case 'CHANCE_OPT_IN':
        renderOptIn();
        break;
      case 'CHANCE_DRAW':
        renderChanceDraw();
        break;
      case 'LEADERBOARD':
        renderLeaderboard(false);
        break;
      case 'GAME_OVER':
        renderLeaderboard(true);
        break;
      default:
        renderLobby();
    }
  }

  function syncRevealPhase() {
    if (state.state !== 'REVEAL' || !state.revealResults) {
      clearTimeout(revealTimer);
      revealPhase = null;
      revealKey = null;
      pendingRevealSound = null;
      return;
    }
    const key = (state.currentQuestion && state.currentQuestion.id) || 'question';
    if (revealKey === key) return;
    revealKey = key;
    revealPhase = 'picks';
    clearTimeout(revealTimer);
    revealTimer = setTimeout(() => {
      revealPhase = 'answer';
      if (state) render();
      BuzzAudio.play(pendingRevealSound || 'chime');
      pendingRevealSound = null;
    }, PICKS_HOLD_MS);
  }

  function spawnHype(emoji) {
    const particle = document.createElement('span');
    particle.className = 'hype-particle';
    particle.textContent = emoji;
    particle.style.left = `${8 + Math.random() * 84}%`;
    particle.style.bottom = '5%';
    $('hype-layer').appendChild(particle);
    setTimeout(() => particle.remove(), 2300);
  }

  socket.on('state_update', (next) => {
    const nextQuestionId = next.currentQuestion && next.currentQuestion.id;
    state = next;
    if (state.settings) {
      BuzzAudio.setSfxEnabled(state.settings.sfx !== false);
      BuzzAudio.setMusicEnabled(false);
    }
    if (state.chanceCards) buildWheel();
    syncRevealPhase();
    render();
    currentQuestionId = nextQuestionId || currentQuestionId;
  });

  socket.on('timer_tick', ({ remaining, duration, paused }) => {
    if (state) {
      state.timerRemaining = remaining;
      state.timerDuration = duration;
      if (typeof paused === 'boolean') state.timerPaused = paused;
      updateTimer(remaining, duration);
    }
  });

  function playQuestionAudio(question) {
    if (!question) return;
    if (question.audioUrl) BuzzAudio.playClip(question.audioUrl, { force: true });
    else if (question.melody) BuzzAudio.playMelody(question.melody);
  }

  socket.on('question_start', ({ question }) => {
    if (question && question.id !== currentQuestionId) {
      setTimeout(() => playQuestionAudio(question), 400);
    }
    currentQuestionId = question && question.id;
  });

  socket.on('replay_audio', (payload) => {
    playQuestionAudio(payload || (state && state.currentQuestion));
  });

  // The 3D stage is an ES module, so it boots after this script. If a state
  // update already landed, push it across as soon as the stage is live.
  window.addEventListener('stage3d-ready', () => {
    if (!state || !window.BuzzStage3D) return;
    try { BuzzStage3D.sync(state); } catch (error) { console.warn('stage3d', error); }
  });

  socket.on('category_picked', (category) => {
    if (!category) return;
    BuzzAudio.play('chime');
    if (window.BuzzStage3D && BuzzStage3D.categoryPicked) {
      BuzzStage3D.categoryPicked(category);
    }
  });

  socket.on('chance_summary', (payload) => {
    BuzzAudio.play('applause');
    if (window.BuzzStage3D && BuzzStage3D.chanceSummary) {
      BuzzStage3D.chanceSummary(payload);
    }
  });

  socket.on('reveal', (results) => {
    const won = (results.results || []).some((result) => result.correct);
    pendingRevealSound = won ? 'chime' : 'wrong';
  });

  socket.on('buzz_accepted', (result) => {
    BuzzAudio.play(result && result.wrong ? 'wrong' : 'buzzer');
  });

  socket.on('chance_result', (result) => {
    if (!result || !result.card) return;
    if (!result.alreadySpun) {
      BuzzAudio.play('wheelSpin');
      spinWheel(result.card.id);
      if (window.BuzzStage3D && BuzzStage3D.spinToCard) {
        BuzzStage3D.spinToCard(result.card.id);
      }
    }
    flyChit(result);
    setTimeout(() => {
      $('chance-result-text').textContent = result.message;
      BuzzAudio.play('chime');
    }, 4000);
  });

  socket.on('chance_card_drawn', (result) => {
    if (!result || !result.card) return;
    BuzzAudio.play('wheelSpin');
    spinWheel(result.card.id);
    if (window.BuzzStage3D && BuzzStage3D.spinToCard) {
      BuzzStage3D.spinToCard(result.card.id);
    }
    setTimeout(() => {
      $('chance-result-text').textContent = 'STEAL CARD — CHOOSE A TARGET';
      BuzzAudio.play('buzzer');
    }, 4800);
  });

  socket.on('powerup_used', (result) => {
    const overlay = $('powerup-show-overlay');
    $('powerup-show-title').textContent = 'POWER-UP ACTIVATED';
    $('powerup-show-message').textContent = result.message;
    overlay.classList.add('show');
    BuzzAudio.play('buzzer');
    if (window.BuzzStage3D && BuzzStage3D.powerup) {
      BuzzStage3D.powerup(result);
    }
    setTimeout(() => overlay.classList.remove('show'), 3800);
  });

  socket.on('hype_burst', ({ emoji, type }) => {
    spawnHype(emoji || '★');
    BuzzAudio.play(
      { airhorn: 'airhorn', fire: 'fire', applause: 'applause' }[type] || 'hype'
    );
  });

  window.addEventListener('resize', () => paintClue());
})();
