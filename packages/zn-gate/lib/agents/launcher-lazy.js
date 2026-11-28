'use strict';

/**
 * A stand-in for ./launcher that loads it on first use. The agent adapters need the launcher to install and
 * remove hooks, but a hook call (the adapter is loaded to read the event and write the answer) never does,
 * and the launcher is about 1,300 lines that a new process would otherwise read and run on every tool call.
 * `const launcher = require('./launcher-lazy')` is used exactly like `require('./launcher')`.
 */
module.exports = new Proxy({}, {
  get: (_, name) => require('./launcher')[name],
});
