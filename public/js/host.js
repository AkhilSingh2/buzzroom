/* Buzzroom — Host TV display */
(function () {
  'use strict';

  const socket = io();
  let state = null;
  let authed = false;
  let lastTick = null;
  let wheelBuilt = false;

  const CIRC = 2 * Math.PI * 38; // timer ring circumference

  const $ = (id) => document.getElementById(id);

  // ---------- Auth ----------
  const pinInput = $('pin-input');
  $('auth-btn').addEventListener('click', tryAuth);
  pinInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') tryAuth();
  });

  function tryAuth() {
    BuzzAudio.unlock();
    const pin = pinInput.value;
    socket.emit('host_auth', { pin }, (res) => {
      if (res && res.ok) {
        authed = true;
        $('auth-overlay').classList.add('hidden');
        $('auth-err').textContent = '';
      } else {
        $('auth-err').textContent = (res && res.error) || 'Invalid PIN';
      }
    });
  }

  // ---------- Host controls ----------
  function host(action, payload) {
    if (!authed) return;
    socket.emit('host_control', Object.assign({ action }, payload || {}));
  }

  $('btn-start').addEventListener('click', () => host('start_game'));
  $('btn-mode').addEventListener('click', () => {
    if (!state) return;
    host('set_mode', { dayMode: state.dayMode === 1 ? 2 : 1 });
  });
  $('btn-reveal').addEventListener('click', () => host('force_reveal'));
  $('btn-next').addEventListener('click', () => host('next'));
  $('btn-categories').addEventListener('click', () => host('back_to_categories'));
  $('btn-leaderboard').addEventListener('click', () => host('show_leaderboard'));
  $('btn-hotseat').addEventListener('click', () => {
    host('hot_seat', { teamId: $('hotseat-select').value || null });
  });
  $('btn-buzzer').addEventListener('click', () => {
    host('buzzer_battle', { enabled: !(state && state.buzzerMode) });
  });
  $('btn-add').addEventListener('click', () => {
    host('adjust_score', {
      teamId: $('score-team').value,
      delta: Number($('score-delta').value) || 0
    });
  });
  $('btn-sub').addEventListener('click', () => {
    host('adjust_score', {
      teamId: $('score-team').value,
      delta: -(Number($('score-delta').value) || 0)
    });
  });
  $('btn-force-chance').addEventListener('click', () => {
    host('force_chance', { teamId: $('score-team').value || undefined });
  });
  $('btn-reset').addEventListener('click', () => {
    if (confirm('Reset the entire game?')) host('reset_game');
  });
  $('host-pull-chance').addEventListener('click', () => {
    BuzzAudio.play('wheelSpin');
    host('pull_chance', { teamId: state && state.chanceDrawerTeamId });
  });
  $('q-audio-btn').addEventListener('click', () => {
    const q = state && state.currentQuestion;
    if (!q || !(q.audioUrl || q.melody)) return;
    host('replay_audio');
  });

  // ---------- Views ----------
  function showView(id) {
    document.querySelectorAll('.arena-view').forEach((el) => {
      el.classList.toggle('active', el.id === id);
    });
  }

  function renderLeaderboard() {
    const list = $('lb-list');
    list.innerHTML = '';
    (state.teams || []).forEach((t, i) => {
      const row = document.createElement('div');
      row.className =
        'lb-row' +
        (t.connected ? ' connected' : '') +
        (state.hotSeatTeamId === t.id ? ' hotseat' : '');
      row.innerHTML =
        `<span class="lb-rank">${i + 1}</span>` +
        `<span class="lb-dot ${t.connected ? 'on' : ''}"></span>` +
        `<span class="lb-name">${escapeHtml(t.name)}${t.multiplier > 1 ? ' ×' + t.multiplier : ''}${t.skipNext ? ' ⏭' : ''}</span>` +
        `<span class="lb-score">${t.score}</span>`;
      list.appendChild(row);
    });
  }

  function fillTeamSelects() {
    const opts = (state.teams || [])
      .map(
        (t) =>
          `<option value="${t.id}">${escapeHtml(t.name)} (${t.score})</option>`
      )
      .join('');
    const hs = $('hotseat-select');
    const st = $('score-team');
    const curHs = hs.value;
    const curSt = st.value;
    hs.innerHTML = '<option value="">— None —</option>' + opts;
    st.innerHTML = opts;
    if (curHs) hs.value = curHs;
    if (curSt) st.value = curSt;
  }

  function renderCategories() {
    const grid = $('cat-grid');
    grid.innerHTML = '';
    const cats = Object.values(state.categories || {});
    cats.forEach((cat) => {
      const card = document.createElement('div');
      card.className = 'cat-card';
      card.style.borderColor = cat.color || '#2ef2c4';
      const pills = cat.questions
        .map((q) => {
          return `<button class="q-pill ${q.used ? 'used' : ''}" data-cat="${cat.id}" data-qid="${q.id}" ${q.used ? 'disabled' : ''}>${q.points}</button>`;
        })
        .join('');
      card.innerHTML = `<h3 style="color:${cat.color}">${escapeHtml(cat.name)}</h3><div class="q-pills">${pills}</div>`;
      grid.appendChild(card);
    });
    grid.querySelectorAll('.q-pill:not(.used)').forEach((btn) => {
      btn.addEventListener('click', () => {
        BuzzAudio.unlock();
        host('pick_question', {
          categoryId: btn.dataset.cat,
          questionId: btn.dataset.qid
        });
      });
    });
  }

  function renderQuestion() {
    const q = state.currentQuestion;
    if (!q) return;
    $('q-cat-badge').textContent = q.categoryName || q.category || 'Q';
    $('q-type-badge').textContent = (q.type || 'mcq').toUpperCase();
    $('q-text').textContent = q.question;

    const img = $('q-visual');
    if (q.image) {
      img.src = q.image;
      img.classList.remove('hidden');
    } else {
      img.classList.add('hidden');
    }

    const audioBtn = $('q-audio-btn');
    if (q.melody || q.audioUrl) audioBtn.classList.remove('hidden');
    else audioBtn.classList.add('hidden');

    const letters = ['a', 'b', 'c', 'd'];
    const grid = $('answer-grid');
    grid.innerHTML = '';
    (q.options || []).forEach((opt, i) => {
      const div = document.createElement('div');
      div.className = 'answer-block ' + letters[i];
      div.dataset.i = i;
      div.innerHTML = `<span class="letter">${letters[i].toUpperCase()}</span><span>${escapeHtml(opt)}</span>`;
      grid.appendChild(div);
    });

    if (state.state === 'REVEAL' && state.revealResults) {
      const correct = state.revealResults.correctIndex;
      grid.querySelectorAll('.answer-block').forEach((el) => {
        const i = Number(el.dataset.i);
        if (i === correct) el.classList.add('correct');
        else el.classList.add('wrong');
      });
      const deltas = $('reveal-deltas');
      deltas.innerHTML = '';
      (state.revealResults.results || [])
        .filter((r) => r.delta !== 0 || r.answer !== null)
        .forEach((r) => {
          const chip = document.createElement('span');
          chip.className =
            'delta-chip ' + (r.delta > 0 ? 'up' : r.delta < 0 ? 'down' : '');
          chip.textContent = `${r.name}: ${r.delta >= 0 ? '+' : ''}${r.delta}`;
          deltas.appendChild(chip);
        });
    } else {
      $('reveal-deltas').innerHTML = '';
    }

    const connected = (state.teams || []).filter((t) => t.connected).length;
    $('answered-bar').textContent = state.buzzerMode
      ? state.buzzerWinner
        ? 'Waiting for answer…'
        : 'Buzzers open!'
      : `Answered: ${state.answeredCount || 0} / ${connected}`;

    updateBuzzBanner();
  }

  function updateBuzzBanner() {
    const banner = $('buzz-banner');
    if (state.buzzerMode && state.buzzerWinner) {
      const team = (state.teams || []).find((t) => t.id === state.buzzerWinner);
      banner.textContent = `${team ? team.name : 'Team'} BUZZED IN!`;
      banner.classList.remove('hidden');
    } else if (state.hotSeatTeamId) {
      const team = (state.teams || []).find((t) => t.id === state.hotSeatTeamId);
      banner.textContent = `HOT SEAT: ${team ? team.name : ''}`;
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }
  }

  function updateTimer(remaining, duration) {
    const num = $('timer-num');
    const prog = $('timer-progress');
    num.textContent = Math.max(0, remaining);
    const ratio = duration ? remaining / duration : 0;
    prog.style.strokeDasharray = String(CIRC);
    prog.style.strokeDashoffset = String(CIRC * (1 - ratio));
    prog.classList.toggle('urgent', remaining <= 5 && remaining > 0);
    if (
      remaining <= 5 &&
      remaining > 0 &&
      remaining !== lastTick &&
      state &&
      state.state === 'QUESTION_ACTIVE'
    ) {
      BuzzAudio.play('tick');
    }
    lastTick = remaining;
  }

  function buildWheel() {
    const wheel = $('chance-wheel');
    wheel.innerHTML = '';
    const cards = state.chanceCards || [];
    const n = cards.length || 4;
    const stops = cards
      .map((c, i) => {
        const a0 = (360 / n) * i;
        const a1 = (360 / n) * (i + 1);
        return `${c.color} ${a0}deg ${a1}deg`;
      })
      .join(',');
    wheel.style.background = `conic-gradient(from -90deg, ${stops})`;
    cards.forEach((card, i) => {
      const label = document.createElement('div');
      label.style.cssText =
        'position:absolute;left:50%;top:50%;width:50%;text-align:center;' +
        'transform-origin:0 0;font-family:var(--font);font-size:0.65rem;' +
        'color:#000;text-transform:uppercase;padding-left:28%;font-weight:900;';
      const mid = (360 / n) * i + 360 / n / 2 - 90;
      label.style.transform = `rotate(${mid}deg)`;
      label.textContent = card.label;
      wheel.appendChild(label);
    });
    wheelBuilt = true;
  }

  function spinWheelTo(cardId) {
    const cards = state.chanceCards || [];
    const n = cards.length || 4;
    const idx = cards.findIndex((c) => c.id === cardId);
    if (idx < 0) return;
    const wheel = $('chance-wheel');
    // Pointer at top; conic starts at -90deg so slice 0 is at top.
    // Land middle of slice under pointer: rotate so mid of slice is at 0 (top).
    const mid = (360 / n) * idx + 360 / n / 2;
    const spins = 5;
    const deg = spins * 360 + (360 - mid);
    wheel.style.transition = 'none';
    wheel.style.transform = 'rotate(0deg)';
    void wheel.offsetWidth;
    wheel.style.transition = 'transform 4s cubic-bezier(0.12, 0.75, 0.1, 1)';
    wheel.style.transform = `rotate(${deg}deg)`;
  }

  function renderChance() {
    if (!wheelBuilt) buildWheel();
    const drawer = (state.teams || []).find(
      (t) => t.id === state.chanceDrawerTeamId
    );
    $('chance-drawer-label').textContent = drawer
      ? `${drawer.name} — pull a chance card!`
      : 'Pull a chance card!';
    if (state.lastChanceResult) {
      $('chance-result-text').textContent = state.lastChanceResult.message || '';
    } else {
      $('chance-result-text').textContent = '';
    }
  }

  function renderBigLeaderboard() {
    const box = $('big-scores');
    box.innerHTML = '';
    (state.teams || []).slice(0, 11).forEach((t, i) => {
      const card = document.createElement('div');
      card.className = 'big-score-card';
      card.innerHTML =
        `<div class="place">#${i + 1}</div>` +
        `<div class="name">${escapeHtml(t.name)}</div>` +
        `<div class="pts">${t.score}</div>`;
      box.appendChild(card);
    });
  }

  function renderLobby() {
    const connected = (state.teams || []).filter((t) => t.connected);
    $('lobby-teams').textContent = connected.length
      ? `${connected.length} team(s) connected: ${connected.map((t) => t.name).join(', ')}`
      : 'No teams connected yet';
  }

  function renderAll() {
    if (!state) return;
    $('state-badge').textContent = state.state;
    $('mode-badge').textContent = `DAY ${state.dayMode}`;
    $('round-badge').textContent = `ROUND ${state.round}`;
    $('join-url').textContent = state.joinUrl || '';
    $('audience-count').textContent = `${state.audienceCount || 0} audience`;

    if (state.joinUrl) {
      try {
        BuzzQR.drawToCanvas($('qr-canvas'), state.joinUrl, { size: 128 });
      } catch (e) {
        console.warn('QR error', e);
      }
    }

    renderLeaderboard();
    fillTeamSelects();

    switch (state.state) {
      case 'LOBBY':
        showView('view-lobby');
        renderLobby();
        break;
      case 'CATEGORY_SELECT':
        showView('view-categories');
        renderCategories();
        break;
      case 'QUESTION_ACTIVE':
      case 'REVEAL':
        showView('view-question');
        renderQuestion();
        updateTimer(state.timerRemaining, state.timerDuration);
        break;
      case 'CHANCE_OPT_IN':
      case 'CHANCE_DRAW':
        showView('view-chance');
        renderChance();
        break;
      case 'LEADERBOARD':
        showView('view-leaderboard');
        renderBigLeaderboard();
        break;
      default:
        showView('view-lobby');
    }

    $('btn-buzzer').textContent = state.buzzerMode
      ? 'Buzzer ON'
      : 'Buzzer Battle';
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ---------- Hype particles ----------
  function spawnHype(emoji) {
    const layer = $('hype-layer');
    const el = document.createElement('div');
    el.className = 'hype-particle';
    el.textContent = emoji;
    el.style.left = 10 + Math.random() * 80 + '%';
    el.style.bottom = '10%';
    layer.appendChild(el);
    setTimeout(() => el.remove(), 2300);
  }

  // ---------- Socket ----------
  socket.on('state_update', (s) => {
    const prev = state && state.state;
    state = s;
    if (!wheelBuilt && s.chanceCards) buildWheel();
    renderAll();

    if (prev === 'QUESTION_ACTIVE' && s.state === 'REVEAL') {
      // chime handled on reveal event too
    }
  });

  socket.on('timer_tick', ({ remaining, duration }) => {
    if (state) {
      state.timerRemaining = remaining;
      state.timerDuration = duration;
    }
    updateTimer(remaining, duration);
  });

  socket.on('question_start', (payload) => {
    BuzzAudio.unlock();
    playHostQuestionAudio(payload && payload.question);
  });

  socket.on('replay_audio', (payload) => {
    BuzzAudio.unlock();
    playHostQuestionAudio(payload);
  });

  function playHostQuestionAudio(question) {
    if (!question) return;
    if (question.audioUrl && BuzzAudio.playClip) BuzzAudio.playClip(question.audioUrl, { force: true });
    else if (question.melody) BuzzAudio.playMelody(question.melody);
  }

  socket.on('reveal', (results) => {
    const anyCorrect = (results.results || []).some((r) => r.correct && r.delta > 0);
    BuzzAudio.play(anyCorrect ? 'chime' : 'wrong');
  });

  socket.on('buzz_accepted', (data) => {
    if (data && data.teamId) {
      BuzzAudio.play('buzzer');
    } else if (data && data.wrong) {
      BuzzAudio.play('wrong');
    }
  });

  socket.on('chance_result', (result) => {
    if (result && result.card) {
      spinWheelTo(result.card.id);
      setTimeout(() => {
        $('chance-result-text').textContent = result.message || '';
        BuzzAudio.play('chime');
      }, 4000);
    }
  });

  socket.on('hype_burst', (data) => {
    spawnHype(data.emoji || '🎉');
    const map = {
      hype: 'hype',
      airhorn: 'airhorn',
      fire: 'fire',
      applause: 'applause'
    };
    BuzzAudio.play(map[data.type] || 'hype');
  });

  socket.on('error_msg', (e) => {
    console.warn(e.message);
  });
})();
