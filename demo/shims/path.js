'use strict';
module.exports = { join: (...parts) => parts.join('/').replace(/\/+/g, '/') };
