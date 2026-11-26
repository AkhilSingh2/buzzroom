/* Buzzroom — Audience / spectator controller (no team join) */
(function () {
  'use strict';

  const socket = io();
  const $ = (id) => document.getElementById(id);
  const escapeHtml = (value) =>
    String(value || '').replace(/[&<>"]/g, (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char])
    );

  const playerId =
    localStorage.getItem('buzzroom_audience_id') ||
    'a-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
  localStorage.setItem('buzzroom_audience_id', playerId);

  let state = null;

  function join() {
    socket.emit('join_audience', { playerId }, (res) => {
      $('audience-status').textContent =
        res && res.ok ? 'Spectator · live' : 'Connecting…';
    });
  }

  function renderScores() {
    const teams = (state.teams || []).filter((team) => team.claimed);
    $('audience-scores').innerHTML = teams.length
      ? teams
          .map(
            (team, index) => `<div class="audience-score-row">
              <span>${index + 1}</span>
              <strong>${escapeHtml(team.name)}</strong>
              <em>${team.score} pts</em>
              ${team.streak >= 2 ? `<b class="streak-mini">🔥${team.streak}</b>` : ''}
            </div>`
          )
          .join('')
      : '<p class="audience-blurb">Waiting for teams…</p>';
  }

  function renderQuestion() {
    const phase = String(state.state || 'LOBBY').replaceAll('_', ' ');
    $('audience-phase').textContent = phase;
    const q = state.currentQuestion;
    if (!q || !['QUESTION_ACTIVE', 'REVEAL'].includes(state.state)) {
      $('audience-question-text').textContent = 'The next question will appear here';
      $('audience-options').innerHTML = '';
      return;
    }
    $('audience-question-text').textContent = q.question;
    const letters = ['A', 'B', 'C', 'D'];
    const reveal = state.state === 'REVEAL' && state.revealResults;
    $('audience-options').innerHTML = (q.options || [])
      .map((option, index) => {
        const cls = reveal
          ? index === state.revealResults.correctIndex
            ? ' correct'
            : ' wrong'
          : '';
        return `<div class="audience-option${cls}"><span>${letters[index]}</span>${escapeHtml(option)}</div>`;
      })
      .join('');
  }

  function render() {
    if (!state) return;
    renderScores();
    renderQuestion();
  }

  document.querySelectorAll('.hype-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      BuzzAudio.unlock();
      const type = btn.dataset.hype;
      socket.emit('audience_hype', { type });
      BuzzAudio.play(
        { airhorn: 'airhorn', fire: 'fire', applause: 'applause', hype: 'hype' }[type] || 'hype'
      );
      try {
        if (navigator.vibrate) navigator.vibrate(25);
      } catch (_) {}
    });
  });

  socket.on('connect', join);
  socket.on('state_update', (next) => {
    state = next;
    render();
  });

  join();
})();
