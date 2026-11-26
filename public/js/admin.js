/* Buzzroom — clear, state-aware admin console */
(function () {
  'use strict';
  const socket = io();
  const $ = (id) => document.getElementById(id);
  let state = null;
  // Host-only payload: the player PIN and join link never go into the public state.
  let extras = null;
  let authenticated = false;
  let hostPin = null;
  let activeTab = 'setup';

  const esc = (value) => String(value ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function toast(message, bad) {
    const el = $('admin-toast');
    el.textContent = message;
    el.classList.toggle('bad', !!bad);
    el.classList.add('show');
    setTimeout(() => el.classList.remove('show'), 2400);
  }
  function control(action, payload, done) {
    if (!authenticated) return toast('Reconnecting — try again', true);
    socket.emit('host_control', { action, ...(payload || {}) }, (result) => {
      if (!result || !result.ok) toast(result && result.error || 'Action failed', true);
      else if (done) done(result);
    });
  }
  function authenticate(pin, onFail) {
    socket.emit('host_auth', { pin }, (result) => {
      if (result && result.ok) {
        hostPin = pin; authenticated = true;
        $('auth-overlay').classList.add('hidden');
        $('auth-err').textContent = '';
        if (state) render();
      } else {
        authenticated = false; $('auth-overlay').classList.remove('hidden'); if (onFail) onFail();
      }
    });
  }
  $('auth-form').addEventListener('submit', (event) => {
    event.preventDefault(); BuzzAudio.unlock();
    authenticate($('pin-input').value, () => { $('auth-err').textContent = 'Incorrect host PIN'; });
  });
  socket.on('connect', () => { if (hostPin) authenticate(hostPin); });
  socket.on('disconnect', () => { authenticated = false; });

  document.querySelectorAll('[data-admin-tab]').forEach((button) => {
    button.addEventListener('click', () => {
      activeTab = button.dataset.adminTab;
      renderTabs();
    });
  });
  function renderTabs() {
    document.querySelectorAll('[data-admin-tab]').forEach((b) => b.classList.toggle('active', b.dataset.adminTab === activeTab));
    document.querySelectorAll('.admin-tab').forEach((panel) => panel.classList.toggle('hidden', panel.id !== `tab-${activeTab}`));
  }

  for (let count = 2; count <= 11; count += 1) {
    $('setup-team-count').insertAdjacentHTML('beforeend', `<option value="${count}">${count} teams</option>`);
  }
  $('btn-save-setup').addEventListener('click', () => {
    const enabledCategoryIds = [...document.querySelectorAll('[data-category-check]:checked')].map((el) => el.value);
    if (!enabledCategoryIds.length) return toast('Choose at least one category', true);
    control('configure_game', { dayMode: Number($('setup-day').value), activeTeamCount: Number($('setup-team-count').value), enabledCategoryIds }, () => toast('Setup saved'));
  });
  $('btn-start').addEventListener('click', () => {
    if (state && state.state !== 'LOBBY') {
      activeTab = 'chance';
      renderTabs();
      control('open_chance_opt_in', {}, () => toast('Chance Bowl is open — teams vote Yes/No on their phones'));
      return;
    }
    control('start_game', {}, () => { activeTab = 'live'; renderTabs(); });
  });
  $('btn-skip-intro').addEventListener('click', () => control('skip_category_intro'));
  $('btn-reveal').addEventListener('click', () => control('force_reveal'));
  $('btn-replay-audio').addEventListener('click', () => control('replay_audio'));
  $('btn-next').addEventListener('click', () => control('next'));
  $('btn-categories').addEventListener('click', () => control('back_to_categories'));
  $('btn-leaderboard').addEventListener('click', () => control('show_leaderboard'));
  $('btn-finish-game').addEventListener('click', () => {
    if (confirm('End the show and put the top 4 teams on the big screen?')) control('finish_game');
  });
  $('btn-open-chance').addEventListener('click', () => control('open_chance_opt_in'));
  $('btn-close-voting').addEventListener('click', () => control('close_chance_opt_in'));
  $('btn-admin-draw').addEventListener('click', () => control('pull_chance'));
  $('btn-advance-chance').addEventListener('click', () => control('advance_chance_draw'));
  $('btn-end-chance').addEventListener('click', () => control('end_chance_bowl'));
  function resetGame() {
    if (confirm('Reset the whole game, scores, joins, and used questions?')) control('reset_game', {}, () => { activeTab = 'setup'; });
  }
  $('btn-reset').addEventListener('click', resetGame);
  $('btn-reset-setup').addEventListener('click', resetGame);
  $('btn-save-timer').addEventListener('click', () => control('set_default_timer', { seconds: Number($('timer-seconds').value) }, () => toast('Default timer saved')));
  $('btn-timer-pause').addEventListener('click', () => control(state.timerPaused ? 'resume_timer' : 'pause_timer'));
  $('btn-timer-minus').addEventListener('click', () => control('adjust_timer', { delta: -5 }));
  $('btn-timer-plus').addEventListener('click', () => control('adjust_timer', { delta: 5 }));
  $('btn-timer-restart').addEventListener('click', () => control('start_timer', { seconds: Number($('timer-seconds').value) }));
  $('team-add-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const name = $('new-team-name').value.trim();
    if (name) control('add_team', { name }, () => { $('new-team-name').value = ''; toast('Team added'); });
  });
  $('btn-chance-target').addEventListener('click', () => control('select_chance_target', { targetTeamId: $('chance-target-select').value }));
  for (const key of ['sfx', 'haptics']) {
    $(`btn-${key}`).addEventListener('click', () => control('update_settings', { [key]: !(state.settings && state.settings[key]) }));
  }
  $('btn-apply-round-type').addEventListener('click', () => {
    const type = document.querySelector('input[name="round-type"]:checked').value;
    control('set_round_type', { roundType: type, teamId: $('active-team-select').value }, () => toast(type === 'SOLO' ? 'Solo Turn ready' : 'First-to-Buzz ready'));
  });
  document.querySelectorAll('input[name="round-type"]').forEach((radio) => radio.addEventListener('change', () => {
    $('solo-team-field').classList.toggle('hidden', radio.value === 'BUZZER' && radio.checked);
  }));

  $('chance-card-form').addEventListener('submit', (event) => {
    event.preventDefault();
    control('save_chance_card', { card: {
      id: $('card-id').value || undefined, label: $('card-label').value,
      effect: $('card-effect').value, value: Number($('card-value').value), color: $('card-color').value
    } }, resetCardForm);
  });
  $('btn-card-cancel').addEventListener('click', resetCardForm);
  function resetCardForm() {
    $('chance-card-form').reset(); $('card-id').value = ''; $('card-color').value = '#2ef2c4';
    $('btn-card-cancel').classList.add('hidden');
  }

  function renderSetup() {
    const locked = state.setupLocked;
    $('setup-lock-label').textContent = locked ? 'LOCKED — reset to edit' : 'Editable in lobby';
    $('setup-day').value = state.dayMode;
    $('setup-team-count').value = state.activeTeamCount;
    [...$('tab-setup').querySelectorAll('input,select,button')].forEach((el) => {
      if (!['btn-reset', 'btn-reset-setup'].includes(el.id)) el.disabled = locked;
    });
    $('team-name-editor').innerHTML = state.teams.slice().sort((a,b) => Number(a.id.split('-')[1]) - Number(b.id.split('-')[1])).map((team) => `
      <label><span>${esc(team.id.replace('team-', 'Team '))}</span>
      <input maxlength="24" data-team-name="${team.id}" value="${esc(team.name)}" ${locked ? 'disabled' : ''}/>
      <button class="btn ghost small" data-rename="${team.id}" ${locked ? 'disabled' : ''}>SAVE</button></label>`).join('');
    $('team-name-editor').querySelectorAll('[data-rename]').forEach((button) => button.addEventListener('click', () => {
      const input = document.querySelector(`[data-team-name="${button.dataset.rename}"]`);
      control('rename_team', { teamId: button.dataset.rename, name: input.value }, () => toast('Team name saved'));
    }));
    $('category-checks').innerHTML = Object.values(state.allCategories || state.categories).map((cat) => `
      <label><input data-category-check type="checkbox" value="${cat.id}" ${state.enabledCategoryIds.includes(cat.id) ? 'checked' : ''} ${locked ? 'disabled' : ''}/><span style="--cat:${cat.color}">${esc(cat.name)}</span></label>`).join('');
    $('chance-card-editor').innerHTML = state.chanceCards.map((card) => `
      <div class="chance-card-row"><i style="background:${card.color}"></i><strong>${esc(card.label)}</strong>
      <span>${esc(card.effect.replaceAll('_', ' '))}${card.value ? ` · ${card.value}` : ''}</span>
      <button class="btn ghost small" data-edit-card="${card.id}" ${locked ? 'disabled' : ''}>Edit</button>
      <button class="btn danger small" data-delete-card="${card.id}" ${locked ? 'disabled' : ''}>Delete</button></div>`).join('');
    $('chance-card-editor').querySelectorAll('[data-edit-card]').forEach((button) => button.addEventListener('click', () => {
      const card = state.chanceCards.find((item) => item.id === button.dataset.editCard);
      $('card-id').value = card.id; $('card-label').value = card.label; $('card-effect').value = card.effect;
      $('card-value').value = card.value; $('card-color').value = card.color; $('btn-card-cancel').classList.remove('hidden');
    }));
    $('chance-card-editor').querySelectorAll('[data-delete-card]').forEach((button) => button.addEventListener('click', () => {
      if (confirm('Delete this Chance Bowl option?')) control('delete_chance_card', { cardId: button.dataset.deleteCard });
    }));
  }

  function renderCurrent() {
    const q = state.currentQuestion;
    if (q) {
      $('current-question').innerHTML =
        `<strong>${esc(q.question)}</strong><span>${state.answeredCount || 0} answered · ${state.timerRemaining}s remaining</span>${hintHtml(emceeHintFor(q))}`;
    } else if (state.questionQueued) {
      const cat = (state.categories || {})[state.currentCategory];
      $('current-question').innerHTML =
        `<strong>Announcing ${esc(cat ? cat.name : 'category')}…</strong><span>The question rolls automatically in a moment.</span>`;
    } else {
      $('current-question').innerHTML =
        `<strong>${esc(String(state.state).replaceAll('_', ' '))}</strong><span>${state.state === 'CATEGORY_SELECT' ? 'Choose the next question below.' : 'Use the highlighted next action.'}</span>`;
    }
    $('btn-skip-intro').classList.toggle('hidden', !state.questionQueued);
    const hasAudio = !!(q && (q.audioUrl || (q.melody && q.melody.length)));
    $('btn-replay-audio').classList.toggle('hidden', !hasAudio);
    $('btn-replay-audio').disabled = !hasAudio;
    $('btn-reveal').disabled = state.state !== 'QUESTION_ACTIVE';
    $('btn-next').disabled = state.state !== 'REVEAL';
    $('admin-timer-readout').textContent = `${state.timerRemaining}s${state.timerPaused ? ' · PAUSED' : ''}`;
    $('timer-seconds').value = state.defaultTimerSeconds || 20;
    $('btn-timer-pause').textContent = state.timerPaused ? 'Resume' : 'Pause';
    for (const id of ['btn-timer-pause','btn-timer-minus','btn-timer-plus','btn-timer-restart']) $(id).disabled = state.state !== 'QUESTION_ACTIVE';
    $('day2-round-panel').classList.toggle('hidden', state.dayMode !== 2);
    const teamOptions = state.teams.map((team) => `<option value="${team.id}">${esc(team.name)}</option>`).join('');
    $('active-team-select').innerHTML = teamOptions;
    if (state.hotSeatTeamId) $('active-team-select').value = state.hotSeatTeamId;
    const selectedType = state.roundType === 'BUZZER' ? 'BUZZER' : 'SOLO';
    const radio = document.querySelector(`input[name="round-type"][value="${selectedType}"]`);
    if (radio) radio.checked = true;
    $('solo-team-field').classList.toggle('hidden', selectedType === 'BUZZER');
  }

  function renderCategories() {
    $('cat-grid').innerHTML = Object.values(state.categories || {}).map((category) => `
      <div class="cat-card" style="border-color:${category.color}"><h3 style="color:${category.color}">${esc(category.name)}</h3>
      <div class="difficulty-groups">${['easy','medium','hard'].map((difficulty) => `<div><span>${difficulty}</span><div class="q-pills">${
        category.questions.filter((q) => q.difficulty === difficulty).map((q) => `
          <span class="q-pill-wrap">
            <button class="q-pill ${q.used ? 'used' : ''}" data-category="${category.id}" data-question="${q.id}" ${q.used || state.state === 'LOBBY' ? 'disabled' : ''}>${q.points || difficulty}</button>
            <button class="q-preview-btn" type="button" data-preview-cat="${category.id}" data-preview-q="${q.id}" title="Preview question">👁</button>
          </span>`).join('') || '<em>—</em>'
      }</div></div>`).join('')}</div></div>`).join('');
    $('cat-grid').querySelectorAll('[data-question]:not(:disabled)').forEach((button) => button.addEventListener('click', () => control('pick_question', { categoryId: button.dataset.category, questionId: button.dataset.question, timerSeconds: Number($('timer-seconds').value) || state.defaultTimerSeconds })));
    $('cat-grid').querySelectorAll('[data-preview-q]').forEach((button) => button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openPreview(button.dataset.previewCat, button.dataset.previewQ);
    }));
  }

  let previewTarget = null;
  function findBankQuestion(categoryId, questionId) {
    const cat = extras && extras.questionBank && extras.questionBank[categoryId];
    if (!cat) return { cat: null, question: null };
    return { cat, question: (cat.questions || []).find((item) => item.id === questionId) || null };
  }
  function emceeHintFor(question) {
    if (!question) return '';
    if (question.hint) return question.hint;
    const catId = question.categoryId || question.category;
    const { question: bankQ } = findBankQuestion(catId, question.id);
    return (bankQ && bankQ.hint) || '';
  }
  function hintHtml(hint) {
    if (!hint) return '';
    return `<aside class="admin-emcee-hint"><span>EMCEE NOTES · only on this screen</span><p>${esc(hint)}</p></aside>`;
  }
  function drawPreviewPixel(img, blocks) {
    const canvas = $('preview-pixel');
    const maxW = 520;
    const maxH = 340;
    const ratio = img.naturalWidth / img.naturalHeight;
    let w = maxW;
    let h = w / ratio;
    if (h > maxH) { h = maxH; w = h * ratio; }
    canvas.width = Math.round(w);
    canvas.height = Math.round(h);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    const b = Math.max(1, Number(blocks) || 14);
    const sw = Math.max(1, Math.round(w / b));
    const sh = Math.max(1, Math.round(h / b));
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, sw, sh);
    ctx.drawImage(canvas, 0, 0, sw, sh, 0, 0, w, h);
  }
  function openPreview(categoryId, questionId) {
    const { cat, question } = findBankQuestion(categoryId, questionId);
    if (!question) return toast('Preview is not ready yet — wait a second and try again', true);
    previewTarget = { categoryId, questionId, used: question.used };
    $('preview-cat').textContent = cat.name;
    $('preview-diff').textContent = (question.difficulty || '').toUpperCase();
    $('preview-points').textContent = `${question.points || 0} PTS`;
    $('preview-question').textContent = question.question;
    const letters = ['A', 'B', 'C', 'D'];
    $('preview-options').innerHTML = (question.options || []).map((option, index) =>
      `<div class="${index === question.correct ? 'is-correct' : ''}"><b>${letters[index]}</b><span>${esc(option)}</span>${index === question.correct ? '<em>CORRECT</em>' : ''}</div>`
    ).join('');
    const hintBox = $('preview-emcee-hint');
    const hintText = $('preview-hint-text');
    if (question.hint) {
      hintText.textContent = question.hint;
      hintBox.classList.remove('hidden');
    } else {
      hintText.textContent = '';
      hintBox.classList.add('hidden');
    }
    const pixel = $('preview-pixel');
    const image = $('preview-image');
    const audioBtn = $('btn-preview-audio');
    pixel.classList.add('hidden');
    image.classList.add('hidden');
    audioBtn.classList.toggle('hidden', !(question.audioUrl || (question.melody && question.melody.length)));
    audioBtn.onclick = () => {
      if (question.audioUrl && window.BuzzAudio && BuzzAudio.playClip) BuzzAudio.playClip(question.audioUrl, { force: true });
      else if (question.melody && window.BuzzAudio) BuzzAudio.playMelody(question.melody);
    };
    if (question.image) {
      if (question.pixelate) {
        pixel.classList.remove('hidden');
        const img = new Image();
        img.onload = () => drawPreviewPixel(img, question.pixelBlocks);
        img.src = question.image;
      } else {
        image.classList.remove('hidden');
        image.src = question.image;
      }
    }
    $('btn-preview-play').disabled = !!(question.used || (state && state.state === 'LOBBY'));
    $('btn-preview-play').textContent = question.used ? 'Already played' : (state && state.state === 'LOBBY' ? 'Start the game first' : 'Play this on the big screen');
    $('admin-preview').classList.remove('hidden');
    $('admin-preview').setAttribute('aria-hidden', 'false');
  }
  function closePreview() {
    $('admin-preview').classList.add('hidden');
    $('admin-preview').setAttribute('aria-hidden', 'true');
    previewTarget = null;
  }
  $('btn-preview-close').addEventListener('click', closePreview);
  $('admin-preview').addEventListener('click', (event) => {
    if (event.target === $('admin-preview')) closePreview();
  });
  $('btn-preview-play').addEventListener('click', () => {
    if (!previewTarget) return;
    control('pick_question', {
      categoryId: previewTarget.categoryId,
      questionId: previewTarget.questionId,
      timerSeconds: Number($('timer-seconds').value) || (state && state.defaultTimerSeconds)
    }, () => closePreview());
  });

  function adjust(teamId, delta) { control('adjust_score', { teamId, delta }); }
  function renderTeams() {
    const connected = state.teams.filter((team) => team.connected).length;
    const asleep = state.teams.filter((team) => team.awaitingReconnect).length;
    $('connection-summary').textContent =
      `${connected} / ${state.activeTeamCount} teams connected${asleep ? ` · ${asleep} reconnecting` : ''}`;
    const avatarNames = ['Mint Crown','Cyan Bolt','Coral Mohawk','Green Headphones','Purple Visor','Orange Antenna','Aqua Crown','Pink Bolt','Lime Mohawk','Amber Headphones','Silver Visor'];
    const avatarOptions = avatarNames.map((name, i) => `<option value="${i}">${name}</option>`).join('');
    $('admin-team-list').innerHTML = state.teams.slice().sort((a,b) => Number(a.id.split('-')[1]) - Number(b.id.split('-')[1])).map((team) => `
      <div class="score-control-row ${team.claimed ? '' : 'unclaimed'} ${team.awaitingReconnect ? 'reconnecting' : ''}"><div><small>${esc(team.id.replace('team-', 'TEAM '))} · ${
        team.awaitingReconnect ? 'PHONE ASLEEP — SEAT HELD'
          : team.connected ? 'ONLINE'
          : team.claimed ? 'EXITED / READY TO REJOIN'
          : 'EMPTY SLOT'}</small>
      <div class="admin-avatar-preview" data-avatar-preview="${team.id}"></div><input class="live-team-name" data-live-name="${team.id}" value="${esc(team.name)}"/><div class="team-admin-mini">
      <select data-avatar="${team.id}">${avatarOptions}</select><button class="btn ghost small" data-save-team="${team.id}">Save Name/Avatar</button>
      <button class="btn danger small" data-kick-team="${team.id}" ${team.claimed ? '' : 'disabled'}>Kick</button></div>
      <div class="inventory-admin">${(team.inventory || []).map((item) => `<span>${esc(item.label)}</span>`).join('') || '<em>No power-ups</em>'}</div></div>
      <b>${team.score}</b><div class="score-buttons">
      ${[-100,-50,-10,10,50,100].map((n) => `<button data-score="${team.id}" data-delta="${n}" class="${n < 0 ? 'minus' : 'plus'}">${n > 0 ? '+' : ''}${n}</button>`).join('')}
      <input type="number" data-custom-score="${team.id}" placeholder="Adjust by ±"/><button class="btn small" data-apply-custom="${team.id}">APPLY DELTA</button></div></div>`).join('');
    $('admin-team-list').querySelectorAll('[data-score]').forEach((button) => button.addEventListener('click', () => adjust(button.dataset.score, Number(button.dataset.delta))));
    $('admin-team-list').querySelectorAll('[data-avatar]').forEach((select) => {
      const team = state.teams.find((item) => item.id === select.dataset.avatar);
      select.value = team.avatarPreset || 0;
      const preview = document.querySelector(`[data-avatar-preview="${team.id}"]`);
      preview.innerHTML = BuzzMascots.svgFor(team);
      select.addEventListener('change', () => {
        preview.innerHTML = BuzzMascots.svgFor({ ...team, avatarPreset: Number(select.value) });
      });
    });
    $('admin-team-list').querySelectorAll('[data-save-team]').forEach((button) => button.addEventListener('click', () => {
      const id = button.dataset.saveTeam;
      control('rename_team', { teamId: id, name: document.querySelector(`[data-live-name="${id}"]`).value });
      control('set_avatar', { teamId: id, avatarPreset: Number(document.querySelector(`[data-avatar="${id}"]`).value) }, () => toast('Team updated'));
    }));
    $('admin-team-list').querySelectorAll('[data-kick-team]').forEach((button) => button.addEventListener('click', () => {
      if (confirm('Kick this team and clear its score?')) control('kick_team', { teamId: button.dataset.kickTeam });
    }));
    $('admin-team-list').querySelectorAll('[data-apply-custom]').forEach((button) => button.addEventListener('click', () => {
      const input = document.querySelector(`[data-custom-score="${button.dataset.applyCustom}"]`);
      adjust(button.dataset.applyCustom, Number(input.value) || 0); input.value = '';
    }));
    const change = state.lastScoreChange;
    $('score-change-log').textContent = !change
      ? 'No manual score changes yet.'
      : change.undone
        ? `Undone — ${change.teamName}: ${change.delta >= 0 ? '+' : ''}${change.delta}`
        : `${change.teamName}: ${change.delta >= 0 ? '+' : ''}${change.delta} → ${change.score} points`;
    $('btn-undo-score').disabled = !change || !!change.undone;
  }

  function renderChance() {
    const phase = state.chancePhase;
    $('chance-phase').textContent =
      phase === 'VOTING' ? '1. VOTING OPEN'
        : phase === 'TARGET_SELECT' ? '3. TEAM CHOOSES STEAL TARGET'
        : phase === 'DRAWING' ? '2. DRAWING ONE BY ONE'
        : phase === 'SUMMARY' ? '4. ALL BADGES ON SCREEN — END THE ROUND WHEN READY'
        : phase === 'COMPLETE' ? 'COMPLETE'
        : 'Not active';
    const votes = state.chanceVotes || {};
    $('chance-vote-grid').innerHTML = state.teams.filter((team) => team.connected).map((team) => {
      const vote = votes[team.id]; return `<div class="chance-vote ${vote === true ? 'yes' : vote === false ? 'no' : 'waiting'}"><strong>${esc(team.name)}</strong><span>${vote === true ? 'YES' : vote === false ? 'NO' : 'WAITING'}</span></div>`;
    }).join('');
    const drawer = state.teams.find((team) => team.id === state.chanceDrawerTeamId);
    $('chance-current').textContent = drawer ? `Now drawing for ${drawer.name}` : 'No active team';
    $('chance-queue-label').textContent = state.chanceQueue.length ? `${state.chanceQueueIndex + 1} of ${state.chanceQueue.length} · ${state.chanceQueue.map((id) => (state.teams.find((t) => t.id === id) || {}).name).join(' → ')}` : 'No teams queued';
    $('btn-close-voting').disabled = state.state !== 'CHANCE_OPT_IN';
    $('btn-open-chance').disabled = ['QUESTION_ACTIVE', 'CHANCE_OPT_IN', 'CHANCE_DRAW'].includes(state.state);
    $('btn-admin-draw').disabled = state.state !== 'CHANCE_DRAW' || state.chanceDrawLocked || phase === 'SUMMARY';
    $('btn-advance-chance').disabled = state.state !== 'CHANCE_DRAW' || !state.chanceDrawLocked;
    // Once every team has drawn, ending the round is the only move left.
    $('btn-end-chance').classList.toggle('primary-next', phase === 'SUMMARY');
    $('chance-target-admin').classList.toggle('hidden', phase !== 'TARGET_SELECT');
    if (phase === 'TARGET_SELECT') {
      $('chance-target-select').innerHTML = state.chanceQueue.filter((id) => id !== state.chanceDrawerTeamId).map((id) => {
        const team = state.teams.find((item) => item.id === id);
        return team ? `<option value="${team.id}">${esc(team.name)}</option>` : '';
      }).join('');
    }
    $('chance-history').innerHTML = (state.chanceHistory || []).map((result, i) => `<div><span>${i + 1}</span>${esc(result.message)}</div>`).join('');
  }

    function renderStreakConfig() {
    const streak = (state.settings && state.settings.streak) || {};
    $('streak-enabled').value = streak.enabled === false ? 'false' : 'true';
    $('streak-threshold').value = streak.threshold || 2;
    $('streak-bonus').value = streak.bonusPerStep || 50;
    $('streak-cap').value = streak.maxBonus || 200;
  }

  $('btn-save-streak').addEventListener('click', () => {
    control('set_streak_config', {
      enabled: $('streak-enabled').value === 'true',
      threshold: Number($('streak-threshold').value),
      bonusPerStep: Number($('streak-bonus').value),
      maxBonus: Number($('streak-cap').value)
    }, () => toast('Streak rules saved'));
  });

  function toggleAdminQr(force) {
    const overlay = $('admin-qr-overlay');
    const show = force == null ? overlay.classList.contains('hidden') : !!force;
    overlay.classList.toggle('hidden', !show);
    overlay.setAttribute('aria-hidden', show ? 'false' : 'true');
    if (show && extras && extras.joinUrl && window.BuzzQR) {
      BuzzQR.drawToCanvas($('admin-qr-canvas'), extras.joinUrl, { size: 560 });
      $('admin-qr-url').textContent = extras.joinUrl;
      $('admin-qr-pin').textContent = extras.playerPin || '----';
    }
  }
  $('btn-show-qr').addEventListener('click', () => toggleAdminQr(true));
  $('admin-qr-overlay').addEventListener('click', () => toggleAdminQr(false));

  $('btn-rotate-pin').addEventListener('click', () => {
    if (!confirm('Issue a new player PIN? Phones already in a team stay connected, but anyone joining from now on needs the new PIN.')) return;
    control('rotate_player_pin', {}, () => toast('New player PIN issued'));
  });
  $('btn-lock-joins').addEventListener('click', () => {
    control('set_joins_locked', { locked: !(state && state.joinsLocked) });
  });
  $('btn-lobby').addEventListener('click', () => {
    if (!confirm('Send the big screen back to the lobby? Scores, teams and used questions are all kept.')) return;
    control('return_to_lobby', {}, () => toast('Back at the lobby'));
  });
  $('btn-undo-score').addEventListener('click', () => control('undo_score', {}, () => toast('Score change undone')));

  function renderJoinPanel() {
    if (!extras) return;
    $('join-pin').textContent = extras.playerPin || '----';
    $('join-panel-url').textContent = extras.joinUrl || '—';
    $('admin-qr-pin').textContent = extras.playerPin || '----';
    $('join-panel-note').textContent = extras.baseUrlIsPublic
      ? 'Public link — works on venue wifi and mobile data.'
      : 'Local network link only. Set PUBLIC_BASE_URL or start a tunnel before the show.';
    $('join-panel-note').classList.toggle('warn', !extras.baseUrlIsPublic);
    const locked = !!(state && state.joinsLocked);
    $('btn-lock-joins').textContent = locked ? 'Unlock Joins' : 'Lock Joins';
    $('btn-lock-joins').classList.toggle('setting-off', locked);
    $('join-panel').classList.toggle('joins-locked', locked);
  }

  function render() {
    $('state-badge').textContent = String(state.state).replaceAll('_', ' ');
    $('mode-badge').textContent = `DAY ${state.dayMode}`;
    $('round-badge').textContent = `QUESTION ${state.questionNumber || state.round || '—'}`;
    for (const key of ['sfx','haptics']) {
      const enabled = !state.settings || state.settings[key];
      $(`btn-${key}`).textContent = `${key.toUpperCase()} ${enabled ? 'ON' : 'OFF'}`;
      $(`btn-${key}`).classList.toggle('setting-off', !enabled);
    }
    renderSetup(); renderCurrent(); renderCategories(); renderTeams(); renderChance(); renderStreakConfig(); renderJoinPanel(); renderTabs();
  }
  socket.on('state_update', (next) => { state = next; if (authenticated) render(); });
  socket.on('host_extras', (next) => { extras = next; if (authenticated) { renderJoinPanel(); renderCurrent(); } });
  socket.on('timer_tick', ({ remaining, duration, paused }) => {
    if (!state) return;
    state.timerRemaining = remaining;
    state.timerDuration = duration;
    if (typeof paused === 'boolean') state.timerPaused = paused;
    if (authenticated) {
      $('admin-timer-readout').textContent = `${remaining}s${state.timerPaused ? ' · PAUSED' : ''}`;
    }
  });
  socket.on('error_msg', ({ message }) => toast(message, true));
  socket.on('chance_result', ({ message }) => toast(message));
  socket.on('replay_audio', (payload) => {
    if (!payload) return;
    if (payload.audioUrl && window.BuzzAudio && BuzzAudio.playClip) BuzzAudio.playClip(payload.audioUrl, { force: true });
    else if (payload.melody && window.BuzzAudio) BuzzAudio.playMelody(payload.melody);
  });
})();
