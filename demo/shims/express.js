'use strict';
// The demo build has no HTTP layer: routes become no-ops.
function express() {
  return { get() {}, use() {}, set() {}, listen() {} };
}
express.static = () => () => {};
module.exports = express;
