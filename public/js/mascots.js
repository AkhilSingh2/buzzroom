/* Original procedural Buzzroom Crew mascots. No external artwork. */
(function (global) {
  'use strict';

  const PALETTES = [
    ['#2ef2c4', '#ff8a00'], ['#36d1dc', '#1479ff'], ['#ff5f6d', '#c81d77'],
    ['#7ef29d', '#16a66a'], ['#b68cff', '#6b35d4'], ['#ff9a62', '#ff3d3d'],
    ['#65f4ff', '#0088aa'], ['#f784d7', '#a4238d'], ['#d5ff52', '#66a80f'],
    ['#ffc46b', '#c46a00'], ['#f5f5f5', '#7c8ba1']
  ];
  const ACCESSORIES = ['crown', 'bolt', 'mohawk', 'headphones', 'visor', 'antenna'];

  function indexFor(teamId) {
    const match = String(teamId || '').match(/(\d+)$/);
    return match ? (Number(match[1]) - 1) % 11 : 0;
  }

  function accessory(kind, accent) {
    if (kind === 'crown') {
      return `<path class="mascot-accessory" d="M37 27 L43 10 L52 23 L62 8 L72 24 L82 12 L86 30 Z" fill="${accent}" stroke="#090909" stroke-width="4"/>`;
    }
    if (kind === 'antenna') {
      return `<path class="mascot-accessory" d="M61 28 Q62 10 75 8" fill="none" stroke="#090909" stroke-width="5"/><circle cx="76" cy="8" r="7" fill="${accent}" stroke="#090909" stroke-width="3"/>`;
    }
    if (kind === 'headphones') {
      return `<path class="mascot-accessory" d="M30 59 Q32 20 61 20 Q92 20 94 59" fill="none" stroke="#090909" stroke-width="8"/><rect x="23" y="51" width="15" height="27" rx="7" fill="${accent}"/><rect x="86" y="51" width="15" height="27" rx="7" fill="${accent}"/>`;
    }
    if (kind === 'visor') {
      return `<path class="mascot-accessory" d="M24 43 Q62 27 101 45 L94 61 Q61 49 29 63 Z" fill="${accent}" opacity=".9" stroke="#090909" stroke-width="3"/>`;
    }
    if (kind === 'mohawk') {
      return `<path class="mascot-accessory" d="M42 29 Q47 4 62 2 Q77 4 83 29 Q62 19 42 29Z" fill="${accent}" stroke="#090909" stroke-width="4"/>`;
    }
    return `<path class="mascot-accessory" d="M56 4 L78 4 L67 22 L84 22 L50 48 L58 27 L43 27 Z" fill="${accent}" stroke="#090909" stroke-width="3"/>`;
  }

  function svgFor(team) {
    const teamId = typeof team === 'string' ? team : team && team.id;
    const requested = typeof team === 'object' ? Number(team.avatarPreset) : NaN;
    const i = Number.isInteger(requested) ? Math.max(0, Math.min(10, requested)) : indexFor(teamId);
    const [light, dark] = PALETTES[i];
    const kind = ACCESSORIES[i % ACCESSORIES.length];
    const shape = i % 3;
    const body =
      shape === 0
        ? '<path d="M23 70 Q22 31 61 25 Q102 30 101 71 L94 106 Q62 121 29 106Z"/>'
        : shape === 1
          ? '<rect x="22" y="27" width="80" height="86" rx="26"/>'
          : '<path d="M62 20 L105 54 L91 109 L32 109 L18 54Z"/>';
    const pupils = i % 2
      ? '<circle class="mascot-pupil" cx="48" cy="60" r="5"/><circle class="mascot-pupil" cx="77" cy="60" r="5"/>'
      : '<rect class="mascot-pupil" x="43" y="55" width="10" height="10" rx="3"/><rect class="mascot-pupil" x="72" y="55" width="10" height="10" rx="3"/>';

    return `
      <svg class="mascot-svg" viewBox="0 0 124 145" role="img" aria-hidden="true">
        <defs>
          <linearGradient id="body-${i}" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="${light}"/><stop offset=".72" stop-color="${dark}"/>
          </linearGradient>
          <radialGradient id="shine-${i}" cx=".3" cy=".18" r=".7">
            <stop offset="0" stop-color="#fff" stop-opacity=".6"/><stop offset="1" stop-color="#fff" stop-opacity="0"/>
          </radialGradient>
        </defs>
        <ellipse class="mascot-shadow" cx="62" cy="132" rx="39" ry="8"/>
        <g class="mascot-character">
          ${accessory(kind, light)}
          <g class="mascot-arms">
            <path class="mascot-arm left" d="M27 72 Q8 77 10 98" />
            <path class="mascot-arm right" d="M97 72 Q116 77 114 98" />
          </g>
          <g class="mascot-body" fill="url(#body-${i})" stroke="#090909" stroke-width="5" stroke-linejoin="round">
            ${body}
          </g>
          <path d="M32 49 Q48 29 78 34" fill="none" stroke="url(#shine-${i})" stroke-width="10" stroke-linecap="round"/>
          <g class="mascot-eyes">
            <circle cx="48" cy="60" r="12" fill="#fff"/><circle cx="77" cy="60" r="12" fill="#fff"/>
            ${pupils}
          </g>
          <path class="mascot-mouth mascot-mouth-idle" d="M49 84 Q62 94 76 84" fill="none" stroke="#090909" stroke-width="5" stroke-linecap="round"/>
          <path class="mascot-mouth mascot-mouth-happy" d="M46 82 Q62 108 79 82 Z" fill="#fff" stroke="#090909" stroke-width="4"/>
          <path class="mascot-mouth mascot-mouth-sad" d="M48 96 Q62 78 77 96" fill="none" stroke="#090909" stroke-width="5" stroke-linecap="round"/>
          <path class="mascot-tear left" d="M39 71 Q32 83 39 89 Q46 83 39 71Z" fill="#76dfff"/>
          <path class="mascot-tear right" d="M87 71 Q80 83 87 89 Q94 83 87 71Z" fill="#76dfff"/>
          <g class="mascot-legs" stroke="#090909" stroke-width="7" stroke-linecap="round">
            <path d="M47 106 L43 127"/><path d="M77 106 L82 127"/>
          </g>
        </g>
      </svg>`;
  }

  function create(team) {
    const el = document.createElement('article');
    el.className = 'mascot-card state-idle' + (team.connected ? '' : ' is-offline');
    el.dataset.teamId = team.id;
    el.dataset.avatarPreset = String(team.avatarPreset ?? indexFor(team.id));
    el.innerHTML = `
      <div class="mascot-bubble"></div>
      ${svgFor(team)}
      <div class="mascot-meta">
        <strong class="mascot-name"></strong>
        <span class="mascot-score"></span>
      </div>`;
    el.querySelector('.mascot-name').textContent = team.name;
    el.querySelector('.mascot-score').textContent = `${team.score} PTS`;
    return el;
  }

  function update(el, team, mode, label) {
    const states = [
      'idle', 'thinking', 'answered', 'buzzed', 'correct', 'wrong',
      'hotseat', 'chance', 'opted-in', 'opted-out'
    ];
    const preset = String(team.avatarPreset ?? indexFor(team.id));
    if (el.dataset.avatarPreset !== preset) {
      const current = el.querySelector('.mascot-svg');
      if (current) {
        current.insertAdjacentHTML('afterend', svgFor(team));
        current.remove();
      }
      el.dataset.avatarPreset = preset;
    }
    states.forEach((s) => el.classList.remove(`state-${s}`));
    el.classList.add(`state-${mode || 'idle'}`);
    el.classList.toggle('is-offline', !team.connected);
    el.querySelector('.mascot-name').textContent = team.name;
    el.querySelector('.mascot-score').textContent = `${team.score} PTS`;
    const bubble = el.querySelector('.mascot-bubble');
    bubble.textContent = label || '';
    bubble.classList.toggle('show', !!label);
  }

  global.BuzzMascots = { create, update, indexFor, svgFor };
})(window);
