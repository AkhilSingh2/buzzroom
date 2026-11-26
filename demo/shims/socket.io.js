'use strict';
/* In-memory stand-in for the socket.io Server, used only by the static demo build.
   It implements the subset server.js relies on: io.on('connection'), io.emit,
   io.to(room).emit, io.sockets.sockets, socket.join, socket.data, acks and
   'disconnect'. Payloads are JSON-cloned and delivered asynchronously so the game
   logic sees the same ordering and isolation it gets over a real network. */

const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const later = (fn) => setTimeout(fn, 0);
let seq = 0;

class Emitter {
  constructor() { this._handlers = new Map(); }
  on(event, fn) {
    if (!this._handlers.has(event)) this._handlers.set(event, []);
    this._handlers.get(event).push(fn);
    return this;
  }
  once(event, fn) {
    const wrapped = (...args) => { this.off(event, wrapped); fn(...args); };
    return this.on(event, wrapped);
  }
  off(event, fn) {
    if (!fn) { this._handlers.delete(event); return this; }
    const list = this._handlers.get(event) || [];
    this._handlers.set(event, list.filter((h) => h !== fn));
    return this;
  }
  _fire(event, args) {
    for (const fn of [...(this._handlers.get(event) || [])]) {
      try { fn(...args); } catch (err) { console.error('[demo]', event, err); }
    }
  }
}

class ServerSocket extends Emitter {
  constructor(server, client, handshake) {
    super();
    this.server = server;
    this.client = client;
    this.id = `demo-${++seq}`;
    this.data = {};
    this.rooms = new Set([this.id]);
    this.handshake = handshake;
  }
  join(room) { this.rooms.add(room); }
  leave(room) { this.rooms.delete(room); }
  emit(event, ...args) { this.client._deliver(event, clone(args)); return true; }
  disconnect() { this.client.disconnect(); }
}

class Server extends Emitter {
  constructor() {
    super();
    this.sockets = { sockets: new Map() };
    if (typeof window !== 'undefined') window.__buzzServer = this;
  }
  emit(event, ...args) {
    for (const socket of this.sockets.sockets.values()) socket.emit(event, ...args);
    return true;
  }
  to(room) {
    return {
      emit: (event, ...args) => {
        for (const socket of this.sockets.sockets.values()) {
          if (socket.rooms.has(room)) socket.emit(event, ...args);
        }
        return true;
      }
    };
  }
  _attach(client) {
    const socket = new ServerSocket(this, client, {
      headers: { origin: client.origin },
      auth: client.auth || {},
      address: '127.0.0.1'
    });
    this.sockets.sockets.set(socket.id, socket);
    client._server = socket;
    this._fire('connection', [socket]);
    return socket;
  }
  _detach(socket) {
    if (!this.sockets.sockets.delete(socket.id)) return;
    socket._fire('disconnect', ['client namespace disconnect']);
  }
}

/* Browser-side counterpart of socket.io-client's io(). */
class ClientSocket extends Emitter {
  constructor(server, opts = {}) {
    super();
    this.serverHub = server;
    this.auth = opts.auth || {};
    this.origin = opts.origin || (typeof location !== 'undefined' ? location.origin : 'http://demo.local');
    this.connected = false;
    this.id = null;
    this._server = null;
    this.io = new Emitter();
    if (opts.autoConnect !== false) later(() => this.connect());
  }
  connect() {
    if (this.connected) return this;
    const socket = this.serverHub._attach(this);
    this.id = socket.id;
    this.connected = true;
    this._fire('connect', []);
    return this;
  }
  disconnect() {
    if (!this.connected) return this;
    this.connected = false;
    const socket = this._server;
    this._server = null;
    this.serverHub._detach(socket);
    this._fire('disconnect', ['io client disconnect']);
    return this;
  }
  emit(event, ...args) {
    const socket = this._server;
    if (!socket) return this;
    let ack = null;
    if (typeof args[args.length - 1] === 'function') ack = args.pop();
    const payload = clone(args);
    if (ack) payload.push((...reply) => later(() => ack(...clone(reply))));
    later(() => socket._fire(event, payload));
    return this;
  }
  _deliver(event, args) {
    later(() => { if (this.connected) this._fire(event, args); });
  }
}

module.exports = { Server, ClientSocket };
