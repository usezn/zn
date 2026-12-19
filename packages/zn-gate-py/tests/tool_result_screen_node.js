'use strict';
// Runs the Node tool-result screen (scanToolResult in lib/guard.js) on the fictitious corpus and
// prints one JSON line per case. Usage: node tool_result_screen_node.js <guard.js> <corpus.json>
// Special single-key forms in the corpus: $text (repeated character), $bytes (hex), $nest (nesting).

const fs = require('fs');

const guardPath = process.argv[2];
const corpusPath = process.argv[3];
const { scanToolResult } = require(guardPath);

function build(spec) {
  if (spec === null || typeof spec !== 'object') return spec;
  if (Array.isArray(spec)) return spec.map(build);
  if ('$text' in spec) return spec.$text.char.repeat(spec.$text.count);
  if ('$bytes' in spec) return Buffer.from(spec.$bytes, 'hex');
  if ('$nest' in spec) {
    let v = spec.$nest.leaf;
    for (let i = 0; i < spec.$nest.depth; i++) {
      v = spec.$nest.kind === 'array' ? [v] : { n: v };
    }
    return v;
  }
  const out = {};
  for (const k of Object.keys(spec)) out[k] = build(spec[k]);
  return out;
}

const cases = JSON.parse(fs.readFileSync(corpusPath, 'utf8'));
const results = cases.map((c) => {
  try {
    const a = scanToolResult(build(c.value));
    return { id: c.id, allowed: a.allowed, rule: a.rule, reason: a.reason == null ? null : a.reason, truncated: a.truncated === true };
  } catch (e) {
    return { id: c.id, error: String(e && e.name) + ': ' + String(e && e.message) };
  }
});
process.stdout.write(JSON.stringify(results) + '\n');
