/* Demo build only: replaces /socket.io/socket.io.js inside the display and phone
   iframes. Connections go to the in-memory server running in the parent page. */
(function () {
  'use strict';
  var parentBus = null;
  try { parentBus = window.parent !== window && window.parent.__buzzBus; } catch (_) { parentBus = null; }
  if (!parentBus) {
    // Opened directly: send the visitor to the demo shell that hosts the show.
    window.location.replace('./index.html');
    return;
  }
  window.io = function (opts) { return parentBus.connect(opts || {}); };
})();
