'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'finals', 'tv');
const PIX = path.join(OUT, 'pixelated');
const bank = JSON.parse(fs.readFileSync(path.join(ROOT, 'questions.json'), 'utf8'));

fs.mkdirSync(PIX, { recursive: true });

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function pixelate(srcAbs, destAbs, blocks) {
  const b = Math.max(6, Number(blocks) || 14);
  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error', '-i', srcAbs,
    '-vf', `scale=max(1\\,iw/${b}):max(1\\,ih/${b}):flags=neighbor,scale=1600:-2:flags=neighbor`,
    destAbs
  ], { stdio: 'pipe' });
}

const slides = [];
slides.push({ kind: 'title' });

for (const cat of bank.categories) {
  slides.push({ kind: 'category', cat });
  for (const q of cat.questions) {
    const slide = { kind: 'question', cat, q };
    if (q.pixelate && q.image) {
      const src = path.join(ROOT, 'public', q.image.replace(/^\//, ''));
      const dest = path.join(PIX, `${q.id}.jpg`);
      if (fs.existsSync(src) && !fs.existsSync(dest)) {
        pixelate(src, dest, q.pixelBlocks);
      }
      if (fs.existsSync(dest)) slide.pixel = `pixelated/${q.id}.jpg`;
      else if (!fs.existsSync(src)) console.warn('missing pixel', src);
    } else if (q.image) {
      const src = path.join(ROOT, 'public', q.image.replace(/^\//, ''));
      if (fs.existsSync(src)) slide.logo = path.relative(OUT, src).replace(/\\/g, '/');
      else console.warn('missing logo', src);
    }
    if (q.audioUrl) {
      const src = path.join(ROOT, 'public', q.audioUrl.replace(/^\//, ''));
      if (fs.existsSync(src)) slide.audio = path.relative(OUT, src).replace(/\\/g, '/');
      else console.warn('missing audio', src);
    }
    slides.push(slide);
  }
}

const letter = ['A', 'B', 'C', 'D'];

function renderSlide(slide, i) {
  if (slide.kind === 'title') {
    return `<section class="slide title-slide" data-i="${i}">
      <div class="kicker">BUZZROOM INDIA</div>
      <h1>QUIZ CLASH</h1>
      <h2>TV BOARD</h2>
      <p>Pixelated flags · Every category</p>
      <p class="hint-keys">Fullscreen this window · ← → to move · P plays audio · G jumps to a category</p>
    </section>`;
  }
  if (slide.kind === 'category') {
    return `<section class="slide cat-slide" data-i="${i}" style="--cat:${esc(slide.cat.color)}">
      <div class="kicker">CATEGORY</div>
      <h1>${esc(slide.cat.name)}</h1>
      <p>${slide.cat.questions.length} questions</p>
    </section>`;
  }
  const q = slide.q;
  const cat = slide.cat;
  const hasMedia = !!(slide.pixel || slide.logo || slide.audio);
  const media = slide.pixel
    ? `<div class="media pixel"><img src="${esc(slide.pixel)}" alt=""></div>`
    : slide.logo
      ? `<div class="media logo"><img src="${esc(slide.logo)}" alt=""></div>`
      : slide.audio
        ? `<div class="media audio" data-audio="${esc(slide.audio)}">
            <button type="button" class="play-btn">▶ PLAY AUDIO CLUE</button>
            <audio preload="auto" src="${esc(slide.audio)}"></audio>
            <span>Press P to play / pause</span>
          </div>`
        : '';
  const opts = (q.options || []).map((opt, idx) =>
    `<div class="opt o${idx}"><b>${letter[idx]}</b><span>${esc(opt)}</span></div>`
  ).join('');
  return `<section class="slide q-slide${hasMedia ? ' has-media' : ''}" data-i="${i}" data-id="${esc(q.id)}" style="--cat:${esc(cat.color)}">
    <header>
      <span class="cat">${esc(cat.name)}</span>
      <span class="diff">${esc((q.difficulty || '').toUpperCase())}</span>
      <span class="code">${esc(q.id)}</span>
    </header>
    <h2>${esc(q.question)}</h2>
    ${media}
    <div class="opts">${opts}</div>
  </section>`;
}

const jump = bank.categories.map((cat) => {
  const idx = slides.findIndex((s) => s.kind === 'category' && s.cat.id === cat.id);
  return `<button type="button" data-jump="${idx}" style="--cat:${esc(cat.color)}">${esc(cat.name)}</button>`;
}).join('');

const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Buzzroom — TV Board</title>
  <style>
    @page { size: 13.333in 7.5in landscape; margin: 0; }
    * { box-sizing: border-box; }
    html, body { margin: 0; height: 100%; background: #000; color: #fff;
      font-family: "Avenir Next", Avenir, "Trebuchet MS", sans-serif; overflow: hidden; }
    body.printing { overflow: auto; }
    .deck { width: 100vw; height: 100vh; }
    .slide {
      display: none; width: 100vw; height: 100vh; padding: 3.2vh 4vw 3vh;
      background: radial-gradient(ellipse at 50% 0%, #1a1608, #000 62%);
      flex-direction: column;
    }
    .slide.on { display: flex; }
    body.printing .deck { width: auto; height: auto; }
    body.printing .slide {
      display: flex !important;
      width: 13.333in; height: 7.5in; page-break-after: always; break-after: page;
    }
    .kicker { color: #2ef2c4; letter-spacing: .22em; font-weight: 900; font-size: 1.1vw; }
    .title-slide, .cat-slide { align-items: center; justify-content: center; text-align: center; }
    .title-slide h1, .cat-slide h1 {
      font-family: Impact, "Arial Narrow Bold", sans-serif;
      font-size: 8vw; color: #2ef2c4; line-height: .9; margin: .15em 0;
    }
    .title-slide h2 { font-size: 3vw; letter-spacing: .2em; margin: 0 0 .4em; }
    .title-slide p, .cat-slide p { color: #bbb; font-size: 1.4vw; }
    .hint-keys { margin-top: 2vh !important; color: #2ef2c4 !important; }
    .cat-slide h1 { color: var(--cat, #2ef2c4); }
    .q-slide header { display: flex; gap: 1vw; align-items: center; margin-bottom: 1vh; flex: 0 0 auto; }
    .cat { background: var(--cat, #2ef2c4); color: #000; font-weight: 900; padding: .35em .7em; font-size: 1.05vw; }
    .diff, .code { color: #888; font-weight: 800; letter-spacing: .12em; font-size: 1vw; }
    .code { margin-left: auto; }
    .q-slide h2 { font-size: clamp(22px, 2.6vw, 44px); line-height: 1.15; margin: 0 0 1.2vh; flex: 0 0 auto; }
    .media {
      display: grid; place-items: center; flex: 1 1 auto; min-height: 0; overflow: hidden;
      margin-bottom: 1.2vh;
    }
    .media img { max-height: 100%; max-width: 100%; width: auto; height: auto; object-fit: contain; }
    .pixel img { image-rendering: pixelated; image-rendering: crisp-edges; background: #f3efe6; border: 4px solid #2ef2c4; }
    .logo img { background: #f3efe6; padding: 14px 22px; border-radius: 16px; border: 4px solid #2ef2c4; }
    .audio { gap: 1vh; }
    .play-btn {
      font: 900 2.2vw Impact, sans-serif; background: #2ef2c4; color: #000; border: 0;
      padding: 2.2vh 4vw; cursor: pointer; letter-spacing: .08em;
    }
    .audio span { color: #888; font-size: 1vw; }
    .opts { display: grid; grid-template-columns: 1fr 1fr; gap: 1vh 1.2vw; flex: 0 0 auto; position: relative; z-index: 2; }
    .q-slide.has-media {
      display: none;
      grid-template-columns: minmax(0, 1.15fr) minmax(280px, 1fr);
      grid-template-rows: auto auto 1fr;
      gap: 10px 28px;
      align-content: stretch;
    }
    .q-slide.has-media.on { display: grid; }
    .q-slide.has-media header, .q-slide.has-media h2 { grid-column: 1 / -1; }
    .q-slide.has-media .media { grid-column: 1; grid-row: 3; margin: 0; height: 100%; }
    .q-slide.has-media .opts {
      grid-column: 2; grid-row: 3; grid-template-columns: 1fr; align-content: center;
      margin: 0;
    }
    .opt { display: flex; gap: .8vw; align-items: center; background: #141414; border: 2px solid #333; padding: 1.2vh 1vw; }
    .opt b {
      width: 2.4vw; height: 2.4vw; min-width: 36px; min-height: 36px;
      display: grid; place-items: center; background: #000; color: #2ef2c4;
      font-size: 1.3vw; border: 2px solid currentColor;
    }
    .opt span { font-size: clamp(16px, 1.45vw, 28px); font-weight: 700; }
    .o0 { border-color: #3498db; } .o1 { border-color: #e74c3c; }
    .o2 { border-color: #2ecc71; } .o3 { border-color: #f39c12; }
    .goto {
      display: none; position: fixed; inset: 0; background: #000d; padding: 6vh 8vw;
      grid-template-columns: 1fr 1fr 1fr; gap: 1.2vw; align-content: center; z-index: 5;
    }
    .goto.on { display: grid; }
    .goto button {
      background: #111; color: #fff; border: 3px solid var(--cat, #2ef2c4);
      padding: 2.4vh 1vw; font: 800 1.3vw/1.2 "Avenir Next", sans-serif; cursor: pointer;
    }
    .count { position: fixed; right: 1.4vw; bottom: 1.2vh; color: #555; font-size: .9vw; z-index: 2; }
    body.printing .goto, body.printing .count, body.printing .play-btn, body.printing .audio span { display: none !important; }
    body.printing .audio::after { content: "▶ AUDIO CLUE — play from admin / press P in the HTML board"; color: #2ef2c4; font-size: 28px; font-weight: 900; }
    @media print {
      html, body { overflow: visible; height: auto; background: #000; }
      .deck { width: auto; height: auto; }
      .slide {
        display: flex !important;
        width: 13.333in;
        height: 7.5in;
        page-break-after: always;
        break-after: page;
        overflow: hidden;
      }
      .q-slide.has-media {
        display: grid !important;
        grid-template-columns: 1.15fr 1fr;
        grid-template-rows: auto auto 1fr;
      }
      .q-slide.has-media .media { min-height: 0; height: auto; max-height: 4.8in; }
      .q-slide.has-media .media img { max-height: 4.6in; }
      .goto, .count, .play-btn, .audio span, .hint-keys { display: none !important; }
      .audio::after { content: "▶ AUDIO CLUE — open the Audio Board folder"; color: #2ef2c4; font-size: 28px; font-weight: 900; }
    }
  </style>
</head>
<body>
<div class="deck">
${slides.map(renderSlide).join('\n')}
</div>
<div class="count" id="count"></div>
<div class="goto" id="goto">${jump}<button type="button" data-jump="0" style="--cat:#2ef2c4">Title</button></div>
<script>
(function () {
  const slides = [...document.querySelectorAll('.slide')];
  const goto = document.getElementById('goto');
  const count = document.getElementById('count');
  let i = 0;
  function stopAudio() {
    document.querySelectorAll('audio').forEach((a) => { a.pause(); a.currentTime = 0; });
  }
  function show(n) {
    stopAudio();
    i = (n + slides.length) % slides.length;
    slides.forEach((s, idx) => s.classList.toggle('on', idx === i));
    count.textContent = (i + 1) + ' / ' + slides.length;
  }
  function play() {
    const audio = slides[i].querySelector('audio');
    if (!audio) return;
    if (audio.paused) audio.play(); else { audio.pause(); audio.currentTime = 0; }
  }
  document.querySelectorAll('.play-btn').forEach((btn) => btn.addEventListener('click', (e) => {
    e.stopPropagation(); play();
  }));
  document.getElementById('goto').addEventListener('click', (e) => {
    const b = e.target.closest('[data-jump]');
    if (!b) return;
    goto.classList.remove('on');
    show(Number(b.dataset.jump));
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') { e.preventDefault(); show(i + 1); }
    if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); show(i - 1); }
    if (e.key === 'p' || e.key === 'P') play();
    if (e.key === 'g' || e.key === 'G' || e.key === 'Escape') goto.classList.toggle('on');
    if (e.key === 'f' || e.key === 'F') document.documentElement.requestFullscreen?.();
  });
  show(0);
})();
</script>
</body>
</html>
`;

fs.writeFileSync(path.join(OUT, 'index.html'), html);
console.log('Wrote', slides.length, 'slides →', path.join(OUT, 'index.html'));

const letterAns = ['A', 'B', 'C', 'D'];

function writeAnswers() {
  const rows = [];
  for (const cat of bank.categories) {
    rows.push(`<h2 style="color:${esc(cat.color)};border-bottom:3px solid ${esc(cat.color)}">${esc(cat.name)}</h2>
    <table><thead><tr><th>ID</th><th>Q</th><th>Answer</th></tr></thead><tbody>`);
    for (const q of cat.questions) {
      const ans = letterAns[q.correct] + '  ' + (q.options || [])[q.correct];
      rows.push(`<tr><td class="id">${esc(q.id)}</td><td>${esc(q.question)}</td><td class="ans">${esc(ans)}</td></tr>`);
    }
    rows.push('</tbody></table>');
  }
  const htmlAns = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8" />
<title>Buzzroom — Answer Sheet HOST ONLY</title>
<style>
  @page { size: A4; margin: 12mm; }
  body { font-family: "Avenir Next", Avenir, sans-serif; color: #111; font-size: 11px; }
  h1 { color: #111; font: 900 28px Impact, sans-serif; margin: 0; }
  .warn { background: #111; color: #2ef2c4; padding: 8px 10px; font-weight: 800; margin: 8px 0 16px; }
  h2 { font: 900 16px Impact, sans-serif; margin: 16px 0 6px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 10px; }
  th { text-align: left; background: #111; color: #2ef2c4; padding: 4px 6px; }
  td { border-bottom: 1px solid #ddd; padding: 4px 6px; vertical-align: top; }
  .id { font-family: Menlo, monospace; white-space: nowrap; width: 72px; }
  .ans { background: #fff3a0; font-weight: 800; white-space: nowrap; }
</style></head>
<body>
  <h1>ANSWER SHEET — HOST ONLY</h1>
  <div class="warn">Do not screen-share this file. Teams must never see it.</div>
  ${rows.join('\n')}
</body></html>`;
  const dest = path.join(ROOT, 'finals', 'answers.html');
  fs.writeFileSync(dest, htmlAns);
  console.log('Wrote answers →', dest);
}

writeAnswers();
