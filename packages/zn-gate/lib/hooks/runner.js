'use strict';

/**
 * Entry point of the agent hooks: `node lib/hooks/runner.js <agent-id>` (event JSON on stdin), what installed hooks call.
 * The code is in ./runner-main.js. It sits in a module of its own because Node's compile cache can only serve the
 * modules a program requires, not the file it starts from, and this one is big: a hook is a new process on every tool
 * call, so the file that holds the checks is compiled through the cache (see ../compile-cache.js) and this one stays small.
 */

const direct = require.main === module;
if (direct) require('../compile-cache').enable();   // first, so the modules below are compiled through the cache too

module.exports = require('./runner-main');

// Direct entry: a hook does not pay for loading the rest of the CLI.
if (direct) module.exports.main(process.argv.slice(2));
