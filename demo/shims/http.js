'use strict';
module.exports = {
  createServer() {
    return { listen(_port, _host, cb) { if (typeof cb === 'function') setTimeout(cb, 0); } };
  }
};
