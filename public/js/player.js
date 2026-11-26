/* Buzzroom — Mobile player / audience controller */
(function () {
  'use strict';

  const playerId =
    localStorage.getItem('buzzroom_player_id') ||
    'p-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
  localStorage.setItem('buzzroom_player_id', playerId);

  // The playerId travels in the handshake so a socket that dies while the phone is
  // asleep gets re-bound to its team the instant it comes back.
  const socket = io({
    auth: { playerId },
    reconnection: true,
    reconnectionDelay: 400,
    reconnectionDelayMax: 3000,
    reconnectionAttempts: Infinity
  });

  let state = null;
  let role = 'team';
  let teamId = null;
  let teamName = null;
  let answered = false;
  let answeredIndex = null;
  let buzzed = false;
  let selectedPowerup = null;
  let pinOk = false;

  const $ = (id) => document.getElementById(id);
  const escapeHtml = (value) => String(value || '').replace(/[&<>"]/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'
  })[char]);

  function haptic(ms) {
    try {
      if (state && state.settings && !state.settings.haptics) return;
      if (navigator.vibrate) navigator.vibrate(ms || 30);
    } catch (_) {}
  }

  function show(id) {
    ['view-pin', 'view-team-pick', 'view-team'].forEach((vid) => {
      const el = $(vid);
      if (!el) return;
      if (vid === id) {
        el.classList.remove('hidden');
        el.style.display = vid === 'view-team' ? 'flex' : '';
      } else {
        el.classList.add('hidden');
        if (vid === 'view-team') el.style.display = 'none';
      }
    });
  }

  /* ---------- keeping the phone alive ----------
     A locked screen drops the socket mid-question. We hold a screen wake lock
     while the controller is open, and re-acquire it whenever the tab comes back. */

  let wakeLock = null;

  async function requestWakeLock() {
    try {
      if (!('wakeLock' in navigator)) return;
      if (wakeLock && !wakeLock.released) return;
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch (_) {
      // Denied (unsupported browser, or not served over https) — reconnect still covers us.
    }
  }

  function setConnState(kind, text) {
    const pill = $('conn-pill');
    if (!pill) return;
    pill.dataset.conn = kind;
    $('conn-text').textContent = text;
    pill.classList.toggle('conn-quiet', kind === 'online');
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    requestWakeLock();
    // Waking from sleep: nudge the socket instead of waiting out the backoff.
    if (!socket.connected) socket.connect();
  });

  window.addEventListener('pageshow', () => {
    requestWakeLock();
    if (!socket.connected) socket.connect();
  });

  /* ---------- PIN gate ---------- */

  function submitPin(pin) {
    const value = String(pin || '').trim();
    if (!value) return;
    socket.emit('player_auth', { pin: value }, (res) => {
      if (res && res.ok) {
        pinOk = true;
        localStorage.setItem('buzzroom_player_pin', value);
        $('pin-error').classList.add('hidden');
        BuzzAudio.unlock();
        requestWakeLock();
        afterPin();
      } else {
        localStorage.removeItem('buzzroom_player_pin');
        $('pin-error').textContent = (res && res.error) || 'Wrong PIN';
        $('pin-error').classList.remove('hidden');
        show('view-pin');
      }
    });
  }

  function afterPin() {
    const savedTeamId = localStorage.getItem('buzzroom_team_id');
    const savedTeamName = localStorage.getItem('buzzroom_team_name');
    if (savedTeamId && savedTeamName) {
      joinTeam(savedTeamId, savedTeamName, true);
      return;
    }
    show('view-team-pick');
    renderTeamList();
  }

  $('btn-pin-submit').addEventListener('click', () => submitPin($('pin-input').value));
  $('pin-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') submitPin($('pin-input').value);
  });
  // When the soft keyboard opens, keep the Enter button above it.
  $('pin-input').addEventListener('focus', () => {
    setTimeout(() => {
      const btn = $('btn-pin-submit');
      if (btn) btn.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, 320);
  });

  function renderTeamList() {
    const list = $('team-list');
    list.innerHTML = '';
    const teams = (state && state.teams) || [];
    // A seat is offered when no live phone is holding it — a team whose screen
    // just went dark is still shown, so they can hop onto another device.
    const source = teams.filter((team) => team.rejoinable);
    $('rejoin-wrap').classList.toggle('hidden', source.length === 0);
    source.forEach((t) => {
      const btn = document.createElement('button');
      btn.className = 'team-pick';
      btn.textContent = `REJOIN ${t.name}`;
      btn.addEventListener('click', () => joinTeam(t.id, t.name));
      list.appendChild(btn);
    });
  }

  $('btn-custom-join').addEventListener('click', () => {
    const name = $('custom-name').value.trim();
    if (!name) return;
    joinTeam(null, name);
  });

  function joinTeam(id, name, silent) {
    BuzzAudio.unlock();
    if (!silent) haptic(25);
    socket.emit(
      'join_team',
      { playerId, teamId: id, teamName: name },
      (res) => {
        if (res && res.ok) {
          role = 'team';
          teamId = res.teamId;
          teamName = res.teamName;
          localStorage.setItem('buzzroom_team_id', teamId);
          localStorage.setItem('buzzroom_team_name', teamName);
          $('player-status').textContent = teamName;
          $('my-score').classList.remove('hidden');
          requestWakeLock();
          show('view-team');
          renderTeamView();
          return;
        }
        if (res && res.needPin) {
          pinOk = false;
          show('view-pin');
          return;
        }
        if (silent) {
          // Auto-rejoin failed (seat taken, or the game was reset) — fall back
          // to the picker rather than firing an alert at a phone nobody is holding.
          localStorage.removeItem('buzzroom_team_id');
          localStorage.removeItem('buzzroom_team_name');
          show('view-team-pick');
          renderTeamList();
          return;
        }
        alert((res && res.error) || 'Could not join team');
      }
    );
  }

  // ---------- Team controls ----------
  function renderTeamView() {
    if (role !== 'team') return;

    const myTeam = ((state && state.teams) || []).find((t) => t.id === teamId);
    if (myTeam) {
      if (teamName !== myTeam.name) {
        teamName = myTeam.name;
        $('player-status').textContent = teamName;
        localStorage.setItem('buzzroom_team_name', teamName);
      }
      $('my-score').textContent = myTeam.score + ' pts';
    }

    const wait = $('team-wait');
    const pads = $('pad-grid');
    const buzzer = $('buzzer-btn');
    const chanceVote = $('chance-vote');
    const chanceTarget = $('chance-target-controller');

    pads.classList.add('hidden');
    buzzer.classList.add('hidden');
    chanceVote.classList.add('hidden');
    chanceTarget.classList.add('hidden');
    wait.classList.remove('hidden');

    if (!state) return;
    renderPowerups(myTeam);

    if (state.state === 'CHANCE_OPT_IN') {
      wait.classList.add('hidden');
      chanceVote.classList.remove('hidden');
      const vote = state.chanceVotes && state.chanceVotes[teamId];
      const status = $('chance-vote-status');
      const buttons = chanceVote.querySelectorAll('button');
      if (vote === true || vote === false) {
        status.textContent = vote
          ? "YOU'RE IN — WATCH THE ADMIN RUN THE DRAW"
          : "YOU'RE OUT — YOU ARE SAFE THIS ROUND";
        status.classList.remove('hidden');
        buttons.forEach((button) => {
          button.disabled = true;
          button.classList.toggle(
            'selected',
            (vote && button.id === 'chance-yes') ||
              (!vote && button.id === 'chance-no')
          );
        });
      } else {
        status.classList.add('hidden');
        buttons.forEach((button) => {
          button.disabled = false;
          button.classList.remove('selected');
        });
      }
      return;
    }

    if (state.state === 'CHANCE_DRAW') {
      if (state.chancePhase === 'TARGET_SELECT' && state.chanceDrawerTeamId === teamId) {
        wait.classList.add('hidden');
        chanceTarget.classList.remove('hidden');
        $('chance-target-list').innerHTML = (state.chanceQueue || [])
          .filter((id) => id !== teamId)
          .map((id) => state.teams.find((team) => team.id === id))
          .filter(Boolean)
          .map((team) => `<button class="btn chance-target-pick" data-chance-target="${team.id}">${escapeHtml(team.name)}</button>`)
          .join('');
        chanceTarget.querySelectorAll('[data-chance-target]').forEach((button) => button.addEventListener('pointerdown', () => {
          socket.emit('select_chance_target', { targetTeamId: button.dataset.chanceTarget }, (result) => {
            if (!result || !result.ok) alert(result && result.error || 'Could not apply target');
          });
        }));
        return;
      }
      const participating = (state.chanceQueue || []).includes(teamId);
      const current = state.chanceDrawerTeamId === teamId;
      const myResult = (state.chanceHistory || []).find((item) => item.drawerTeamId === teamId);
      wait.textContent = myResult
        ? myResult.message
        : current
          ? 'Your team is at the front — the admin is spinning now!'
          : participating
            ? `You are ${(state.chanceQueue || []).indexOf(teamId) + 1} in the draw queue — watch the big screen`
        : 'You opted out — safe from all Chance Bowl effects';
      return;
    }

    if (state.state !== 'QUESTION_ACTIVE' && state.state !== 'REVEAL') {
      wait.textContent = 'Waiting for the next question…';
      return;
    }

    const q = state.currentQuestion;
    if (!q) return;

    // Hot seat lockout
    if (state.hotSeatTeamId && state.hotSeatTeamId !== teamId) {
      wait.textContent = 'Another team is in the Hot Seat';
      return;
    }

    if (myTeam && myTeam.lockedOut) {
      wait.textContent = 'Locked out this question';
      return;
    }

    if (state.state === 'REVEAL') {
      wait.textContent = 'Answer revealed on the big screen!';
      pads.classList.add('hidden');
      buzzer.classList.add('hidden');
      return;
    }

    // Active question
    wait.classList.add('hidden');

    if (state.buzzerMode) {
      if (!state.buzzerWinner) {
        buzzer.classList.remove('hidden');
        buzzer.disabled = buzzed || (myTeam && myTeam.lockedOut);
      } else if (state.buzzerWinner === teamId) {
        // Show answer pads for the buzzer winner
        showPads(q, true);
      } else {
        wait.classList.remove('hidden');
        wait.textContent = 'Someone else buzzed in…';
      }
    } else {
      showPads(q, false);
    }
  }

  function renderPowerups(myTeam) {
    const tray = $('powerup-tray');
    const items = myTeam && myTeam.inventory || [];
    tray.classList.toggle('hidden', items.length === 0);
    tray.innerHTML = items.length ? `<span>POWER-UPS</span>${items.map((item) => {
      const left = item.expiresAtQuestion == null
        ? ''
        : ` · ${Math.max(0, item.expiresAtQuestion - (state.questionNumber || 0) + 1)}Q LEFT`;
      return `<button data-powerup="${item.id}"><strong>${item.label}</strong><small>TAP TO USE${left}</small></button>`;
    }).join('')}` : '';
    tray.querySelectorAll('[data-powerup]').forEach((button) => button.addEventListener('pointerdown', () => {
      const item = items.find((entry) => entry.id === button.dataset.powerup);
      if (['FREEZE_RIVAL', 'STEAL_TOKEN'].includes(item.type)) {
        selectedPowerup = item;
        showPowerupTargets();
      } else {
        usePowerup(item.id, null);
      }
    }));
  }

  function showPowerupTargets() {
    const panel = $('powerup-target');
    panel.classList.remove('hidden');
    $('powerup-target-title').textContent = `${selectedPowerup.label}: choose a rival`;
    $('powerup-target-list').innerHTML = (state.teams || [])
      .filter((team) => team.id !== teamId && team.claimed && team.connected)
      .map((team) => `<button class="btn" data-power-target="${team.id}">${escapeHtml(team.name)}</button>`).join('');
    panel.querySelectorAll('[data-power-target]').forEach((button) => button.addEventListener('pointerdown', () => {
      usePowerup(selectedPowerup.id, button.dataset.powerTarget);
    }));
  }

  function usePowerup(itemId, targetTeamId) {
    socket.emit('use_powerup', { itemId, targetTeamId }, (result) => {
      if (!result || !result.ok) alert(result && result.error || 'Could not use power-up');
      $('powerup-target').classList.add('hidden');
      selectedPowerup = null;
    });
  }

  $('btn-cancel-powerup').addEventListener('click', () => {
    selectedPowerup = null;
    $('powerup-target').classList.add('hidden');
  });

  $('btn-exit-team').addEventListener('click', () => {
    if (!confirm('Exit this team? You can rejoin it from this screen.')) return;
    socket.emit('exit_team', {}, () => {
      localStorage.removeItem('buzzroom_team_id');
      localStorage.removeItem('buzzroom_team_name');
      role = 'team'; teamId = null; teamName = null;
      $('my-score').classList.add('hidden');
      $('player-status').textContent = 'Create a team';
      renderTeamList();
      show('view-team-pick');
    });
  });

  function showPads(q, isBuzzerAnswer) {
    const pads = $('pad-grid');
    pads.classList.remove('hidden');
    const labels = ['pad-a', 'pad-b', 'pad-c', 'pad-d'];
    (q.options || []).forEach((opt, i) => {
      $(labels[i]).textContent = opt;
    });
    // Buzzer answers are one-shot; in a normal round the pick stays editable
    // until the timer runs out, so a mis-tap can be corrected.
    pads.querySelectorAll('.pad').forEach((btn) => {
      btn.disabled = isBuzzerAnswer && answered;
      btn.classList.toggle('selected', answeredIndex === Number(btn.dataset.i));
      btn.dataset.buzzerAnswer = isBuzzerAnswer ? '1' : '0';
    });
    const hint = $('pad-hint');
    if (hint) {
      hint.textContent = isBuzzerAnswer
        ? ''
        : answered ? 'Locked in — tap another to change it' : '';
      hint.classList.toggle('hidden', !hint.textContent);
    }
  }

  $('pad-grid').addEventListener('pointerdown', (e) => {
    const btn = e.target.closest('.pad');
    if (!btn || btn.disabled) return;
    e.preventDefault();
    BuzzAudio.unlock();
    haptic(40);
    const i = Number(btn.dataset.i);
    const isBuzzerAnswer = btn.dataset.buzzerAnswer === '1';
    answered = true;
    answeredIndex = i;
    $('pad-grid').querySelectorAll('.pad').forEach((p) => {
      p.classList.toggle('selected', Number(p.dataset.i) === i);
      if (isBuzzerAnswer) p.disabled = true;
    });

    if (isBuzzerAnswer) {
      socket.emit('submit_buzzer_answer', { optionIndex: i });
    } else {
      socket.emit('submit_answer', { optionIndex: i });
      const hint = $('pad-hint');
      if (hint) {
        hint.textContent = 'Locked in — tap another to change it';
        hint.classList.remove('hidden');
      }
    }
    BuzzAudio.play('tick');
  });

  $('buzzer-btn').addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (buzzed) return;
    BuzzAudio.unlock();
    haptic([40, 30, 40]);
    buzzed = true;
    $('buzzer-btn').disabled = true;
    socket.emit('press_buzzer');
    BuzzAudio.play('buzzer');
  });

  function voteChance(participate) {
    BuzzAudio.unlock();
    haptic(35);
    socket.emit('chance_vote', { participate }, (result) => {
      if (!result || !result.ok) {
        alert((result && result.error) || 'Vote could not be submitted');
      }
    });
  }

  $('chance-yes').addEventListener('pointerdown', (event) => {
    event.preventDefault();
    voteChance(true);
  });

  $('chance-no').addEventListener('pointerdown', (event) => {
    event.preventDefault();
    voteChance(false);
  });


  // ---------- Socket ----------
  socket.on('state_update', (s) => {
    const prevState = state && state.state;
    const prevQ = state && state.currentQuestion && state.currentQuestion.id;
    state = s;
    if (state.settings) {
      BuzzAudio.setSfxEnabled(state.settings.sfx);
    }

    if (
      s.state === 'QUESTION_ACTIVE' &&
      s.currentQuestion &&
      s.currentQuestion.id !== prevQ
    ) {
      answered = false;
      answeredIndex = null;
      buzzed = false;
    }
    if (s.state !== prevState && s.state !== 'QUESTION_ACTIVE') {
      answered = false;
      answeredIndex = null;
      buzzed = false;
    }

    if (teamId) renderTeamView();
    if (!$('view-team-pick').classList.contains('hidden')) renderTeamList();
  });

  socket.on('buzz_accepted', (data) => {
    if (role !== 'team') return;
    if (data && data.teamId === teamId) {
      buzzed = true;
      renderTeamView();
    } else if (data && data.wrong && data.wrongTeamId === teamId) {
      buzzed = false;
      answered = false;
      answeredIndex = null;
      renderTeamView();
    } else {
      renderTeamView();
    }
  });

  socket.on('question_start', () => {
    answered = false;
    answeredIndex = null;
    buzzed = false;
    if (role === 'team') renderTeamView();
  });

  socket.on('team_kicked', () => {
    localStorage.removeItem('buzzroom_team_id');
    localStorage.removeItem('buzzroom_team_name');
    role = 'team'; teamId = null; teamName = null;
    $('my-score').classList.add('hidden');
    $('player-status').textContent = 'Team removed';
    renderTeamList();
    show('view-team-pick');
    alert('The admin removed this team from the game.');
  });

  // The server re-bound us from the handshake playerId — nothing more to do.
  socket.on('session_restored', (data) => {
    if (!data || !data.teamId) return;
    pinOk = true;
    role = 'team';
    teamId = data.teamId;
    teamName = data.teamName;
    localStorage.setItem('buzzroom_team_id', teamId);
    localStorage.setItem('buzzroom_team_name', teamName);
    $('player-status').textContent = teamName;
    $('my-score').classList.remove('hidden');
    show('view-team');
    renderTeamView();
  });

  socket.on('connect', () => {
    setConnState('online', 'Connected');
    requestWakeLock();
    // Re-assert the PIN, then re-claim the seat. The server may already have done
    // this from the handshake, in which case these are cheap no-ops.
    const savedPin = localStorage.getItem('buzzroom_player_pin');
    if (!savedPin) {
      show('view-pin');
      return;
    }
    socket.emit('player_auth', { pin: savedPin }, (res) => {
      if (!res || !res.ok) {
        pinOk = false;
        localStorage.removeItem('buzzroom_player_pin');
        show('view-pin');
        return;
      }
      pinOk = true;
      const savedTeamId = localStorage.getItem('buzzroom_team_id');
      const savedTeamName = localStorage.getItem('buzzroom_team_name');
      if (savedTeamId && savedTeamName) joinTeam(savedTeamId, savedTeamName, true);
      else if ($('view-team').classList.contains('hidden')) { show('view-team-pick'); renderTeamList(); }
    });
  });

  socket.on('disconnect', () => {
    setConnState('offline', 'Reconnecting…');
  });

  socket.io.on('reconnect_attempt', () => setConnState('offline', 'Reconnecting…'));

  setConnState('offline', 'Connecting…');
  show('view-pin');
  const storedPin = localStorage.getItem('buzzroom_player_pin');
  if (storedPin) $('pin-input').value = storedPin;
})();
