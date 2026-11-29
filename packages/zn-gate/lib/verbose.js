'use strict';
/* One rule for "show technical detail": ZN_VERBOSE=1, or a DEBUG value that names zn
 * (entries split on commas or spaces: zn, zn*, zn:*, zn-gate, zn-gate:*). A bare DEBUG=* or
 * DEBUG=express:*, set by other tools, does not turn it on. */
function isVerbose(env = process.env) {
  if (env.ZN_VERBOSE === '1') return true;
  const debug = typeof env.DEBUG === 'string' ? env.DEBUG : '';
  return debug.split(/[\s,]+/).some((entry) => /^(zn|zn-gate)(\*|:.*)?$/.test(entry));
}

/* The id of the rule that fired stays out of the sentence a person reads; ZN_VERBOSE=1 adds it for bug reports. */
function ruleTag(id, env = process.env) {
  return isVerbose(env) ? ' (rule: ' + id + ')' : '';
}

module.exports = { isVerbose, ruleTag };
