'use strict';
// Only the two JSON files the server reads at boot are available; everything the
// server would persist (snapshots, chance-card edits) stays in memory.
const files = {
  'questions.json': JSON.stringify(require('../../questions.json')).replace(/"\/media\//g, '"./media/'),
  'chance-options.json': JSON.stringify(require('../../chance-options.json'))
};
module.exports = {
  readFileSync(file) {
    const name = String(file).split('/').pop();
    if (files[name]) return files[name];
    const err = new Error(`ENOENT: ${file}`);
    err.code = 'ENOENT';
    throw err;
  },
  writeFileSync() {},
  renameSync() {},
  unlinkSync() {},
  existsSync: () => false
};
