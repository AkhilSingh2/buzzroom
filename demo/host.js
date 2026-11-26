'use strict';
/* Entry for the static demo build: boots the real server.js against in-memory
   shims, exposes a connection bus to the display and phone iframes, and starts
   the director. */
const { ClientSocket } = require('./shims/socket.io.js');
require('../server.js');
const director = require('./director.js');

const server = window.__buzzServer;
window.__buzzBus = {
  connect: (opts) => new ClientSocket(server, opts),
  playerPin: director.PLAYER_PIN
};
window.dispatchEvent(new Event('buzz-demo-ready'));
director.start(window.__buzzBus, { onShowEnd: () => window.location.reload() })
  .catch((err) => console.error('[demo] director stopped', err));
