'use strict';
/* Structural checks on questions.json: every category has 3 easy / 5 medium /
   7 hard questions, ids are unique, answers point at a real option, every
   question has host copy, and every referenced image exists. */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const bank = JSON.parse(fs.readFileSync(path.join(root, 'questions.json'), 'utf8'));
const errors = [];
const ids = new Set();
const POINTS = { easy: 100, medium: 200, hard: 300 };

for (const cat of bank.categories) {
  const counts = { easy: 0, medium: 0, hard: 0 };
  for (const q of cat.questions) {
    const where = `${cat.id}/${q.id}`;
    if (ids.has(q.id)) errors.push(`${where}: duplicate id`);
    ids.add(q.id);
    if (q.category !== cat.id) errors.push(`${where}: category field is ${q.category}`);
    if (!(q.difficulty in counts)) errors.push(`${where}: bad difficulty ${q.difficulty}`);
    else counts[q.difficulty] += 1;
    if (q.points !== POINTS[q.difficulty]) errors.push(`${where}: points should be ${POINTS[q.difficulty]}`);
    if (!Array.isArray(q.options) || q.options.length !== 4) errors.push(`${where}: needs exactly 4 options`);
    if (!Number.isInteger(q.correct) || q.correct < 0 || q.correct > 3) errors.push(`${where}: correct index out of range`);
    if (!q.hint) errors.push(`${where}: missing host hint`);
    if (q.image && !fs.existsSync(path.join(root, 'public', q.image))) errors.push(`${where}: missing image ${q.image}`);
  }
  if (counts.easy !== 3 || counts.medium !== 5 || counts.hard !== 7) {
    errors.push(`${cat.id}: has E${counts.easy}/M${counts.medium}/H${counts.hard}, needs 3/5/7`);
  }
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`✓ question bank: ${bank.categories.length} categories, ${ids.size} questions`);
