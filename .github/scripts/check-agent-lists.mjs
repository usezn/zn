#!/usr/bin/env node
// Checks that every public list and count of the agents zn-gate supports says what the code says.
// The code is the registry: the hook adapters in packages/zn-gate/lib/agents/index.js (AGENT_IDS), and
// the MCP config list that `init` reads in packages/zn-gate/lib/init.js (getKnownEnvironments).
// Prints one line per difference and exits 1 if there is any.
//
//   node .github/scripts/check-agent-lists.mjs [repo root]
//
// What it checks:
//  - every hook adapter has a display name here, and every init entry is a hook agent or is listed
//    in MCP_ONLY_INIT (an explicit allow-list: an agent that gets no public list entry and no count);
//  - the "Agents with hooks" table of docs/by-agent.md lists each hook agent exactly once;
//  - the "agents with hooks" sentences of public-facts.json name every supported agent, and the
//    README and npm description also name the experimental ones;
//  - every count of agents in the public Markdown files and package descriptions is right: "N supported"
//    must be the supported count, "N agents" in a sentence about hooks or installing must be the hook count.
//
// Supported = hook agents minus EXPERIMENTAL. Experimental agents are not counted as supported.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Name aliases as the public text writes them. A list entry or table row counts as an agent when it
// contains one of these. Every hook adapter needs an entry (checked below).
export const AGENT_NAMES = {
  'claude-code': ['Claude Code'],
  codex: ['Codex CLI'],
  cursor: ['Cursor'],
  opencode: ['OpenCode'],
  antigravity: ['Antigravity'],
  copilot: ['Copilot CLI', 'GitHub Copilot'],
  gemini: ['Gemini CLI'],
  zcode: ['ZCode desktop app', 'ZCode'],
};

// Hook adapters that are experimental, so they are not counted as supported.
export const EXPERIMENTAL = ['copilot', 'gemini'];

// Agents `init` writes MCP config for that have no hook adapter. They appear in no public list and no
// count. Each needs a reason; a stale entry (no longer in init) fails the check too.
export const MCP_ONLY_INIT = {
  'claude-desktop': 'MCP config only (Claude Desktop app); not a hook agent',
  'hermes-piagent': 'MCP config only (Hermes Agent and PiAgent, ~/.hermes/mcp.json); no hooks yet, and the path is not verified against its docs',
};

const NUM_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const NUMS = 'one|two|three|four|five|six|seven|eight|nine|ten|\\d+';

const SUP_RE = new RegExp(
  `\\b(${NUMS})\\s+(?:(?:coding|AI)\\s+)?(?:supported\\s+agents|agents\\s+it\\s+supports)\\b` +
    `|\\bsupported\\s+agents\\s+\\((${NUMS})\\)` +
    `|\\b(${NUMS})\\s+supported(?=\\s*,)`,
  'gi',
);
const HOOK_RE = new RegExp(`\\b(${NUMS})\\s+(?:(?:coding|AI)\\s+)?agents\\b`, 'gi');

function toNum(word) {
  const w = String(word).toLowerCase();
  return NUM_WORDS[w] !== undefined ? NUM_WORDS[w] : Number(w);
}

/** The hook agent ids, the supported ids and the expected counts for a registry. */
export function expectedFrom(agentIds, experimental = EXPERIMENTAL) {
  const supported = agentIds.filter((id) => !experimental.includes(id));
  return { hook: agentIds.length, supported: supported.length, supportedIds: supported };
}

/** Problems with the registry itself: names, experimental set, init entries. */
export function registryProblems({ agentIds, names = AGENT_NAMES, experimental = EXPERIMENTAL, initIds = [], mcpOnly = MCP_ONLY_INIT }) {
  const errs = [];
  for (const id of agentIds) {
    if (!names[id]) errs.push(`hook adapter "${id}" has no display name in check-agent-lists.mjs`);
  }
  for (const id of Object.keys(names)) {
    if (!agentIds.includes(id)) errs.push(`display name for "${id}" but no such hook adapter (remove it)`);
  }
  for (const id of experimental) {
    if (!agentIds.includes(id)) errs.push(`experimental agent "${id}" is not a hook adapter`);
  }
  const seen = new Set();
  for (const raw of initIds) {
    const id = raw.replace(/-(project|shared)$/, ''); // Antigravity scopes are the same agent
    if (agentIds.includes(id)) {
      seen.add(id);
      continue;
    }
    if (mcpOnly[raw]) {
      seen.add(raw);
      continue;
    }
    errs.push(`init writes config for "${raw}", which is neither a hook agent nor in MCP_ONLY_INIT`);
  }
  for (const id of Object.keys(mcpOnly)) {
    if (!seen.has(id)) errs.push(`MCP_ONLY_INIT lists "${id}", but init no longer writes it (remove it)`);
  }
  return errs;
}

/** The count mismatches in one line of text. */
export function countMismatches(line, expected) {
  const errs = [];
  const sup = [...line.matchAll(SUP_RE)];
  const supSpans = new Set();
  for (const m of sup) {
    const n = toNum(m[1] || m[2] || m[3]);
    supSpans.add(m.index);
    if (n !== expected.supported) errs.push(`says "${m[0]}" (${n}); the supported count is ${expected.supported}`);
  }
  if (/hook|install/i.test(line)) {
    for (const m of line.matchAll(HOOK_RE)) {
      if (supSpans.has(m.index)) continue;
      const n = toNum(m[1]);
      if (n !== expected.hook) errs.push(`says "${m[0]}" (${n}); the hook agent count is ${expected.hook}`);
    }
  }
  return errs;
}

/** Rows of the "Agents with hooks" table: the agent ids it names, and errors for unknown or repeated rows. */
export function hookTableIds(md, names = AGENT_NAMES) {
  const start = md.indexOf('\n## Agents with hooks\n');
  if (start < 0) return { ids: [], errs: ['no "## Agents with hooks" section'] };
  const rest = md.slice(start + 1);
  const next = rest.indexOf('\n## ', 1);
  const section = next < 0 ? rest : rest.slice(0, next);
  const ids = [];
  const errs = [];
  for (const line of section.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cell = line.split('|')[1] || '';
    if (/^\s*Agent\s*$/.test(cell) || /^\s*-+\s*$/.test(cell)) continue;
    const label = cell.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
    const hits = Object.keys(names).filter((id) => names[id].some((a) => label.includes(a)));
    if (hits.length !== 1) {
      errs.push(`by-agent row "${label.trim()}" does not name exactly one agent`);
      continue;
    }
    ids.push(hits[0]);
  }
  return { ids, errs };
}

/** Compare a list of ids with the registry: each registry id once, nothing else. */
export function compareIds(ids, agentIds, where) {
  const errs = [];
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
  for (const id of new Set(dup)) errs.push(`${where} lists "${id}" twice`);
  for (const id of agentIds) if (!ids.includes(id)) errs.push(`${where} does not list "${id}"`);
  for (const id of ids) if (!agentIds.includes(id)) errs.push(`${where} lists "${id}", which is not a hook agent`);
  return errs;
}

function walkMd(dir, out) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) walkMd(p, out);
    else if (ent.name.endsWith('.md')) out.push(p);
  }
  return out;
}

function readRegistry(root) {
  const req = createRequire(join(root, 'packages/zn-gate/lib/agents/index.js'));
  const { AGENT_IDS } = req(join(root, 'packages/zn-gate/lib/agents/index.js'));
  const init = req(join(root, 'packages/zn-gate/lib/init.js'));
  const initIds = init.getKnownEnvironments().map((e) => e.id);
  return { agentIds: [...AGENT_IDS], initIds };
}

export function main(root) {
  const errs = [];
  const { agentIds, initIds } = readRegistry(root);
  errs.push(...registryProblems({ agentIds, initIds }));
  const expected = expectedFrom(agentIds);

  // 1. by-agent table
  const byAgent = readFileSync(join(root, 'docs/by-agent.md'), 'utf8');
  const table = hookTableIds(byAgent);
  errs.push(...table.errs.map((e) => `docs/by-agent.md: ${e}`));
  errs.push(...compareIds(table.ids, agentIds, 'docs/by-agent.md "Agents with hooks" table'));

  // 2. agents-with-hooks sentences in public-facts.json
  const facts = JSON.parse(readFileSync(join(root, '.github/public-facts.json'), 'utf8'));
  for (const entry of (facts.text || []).filter((t) => t.id === 'agents with hooks')) {
    for (const must of entry.must || []) {
      for (const id of expected.supportedIds) {
        if (!AGENT_NAMES[id].some((a) => must.includes(a))) errs.push(`public-facts "agents with hooks" (${entry.files.join(', ')}) does not name "${AGENT_NAMES[id][0]}"`);
      }
      if (entry.files.some((f) => f === 'README.md' || f === 'packages/zn-gate/package.json')) {
        for (const id of EXPERIMENTAL) {
          if (!AGENT_NAMES[id].some((a) => must.includes(a))) errs.push(`public-facts "agents with hooks" (${entry.files.join(', ')}) does not name the experimental "${AGENT_NAMES[id][0]}"`);
        }
      }
    }
  }

  // 3. counts in public text
  const mdFiles = ['README.md', 'packages/zn-gate/README.md', 'packages/zn-gate-py/README.md', 'GOVERNANCE.md', 'SECURITY.md'].filter((f) => existsSync(join(root, f)));
  for (const f of walkMd(join(root, 'docs'), [])) mdFiles.push(relative(root, f).split(sep).join('/'));
  for (const f of mdFiles) {
    const lines = readFileSync(join(root, f), 'utf8').split('\n');
    lines.forEach((line, i) => {
      for (const e of countMismatches(line, expected)) errs.push(`${f}:${i + 1}: ${e}`);
    });
  }
  for (const [f, key] of [['packages/zn-gate/package.json', 'description'], ['packages/zn-gate/server.json', 'description']]) {
    const v = JSON.parse(readFileSync(join(root, f), 'utf8'))[key];
    for (const e of countMismatches(v, expected)) errs.push(`${f} ${key}: ${e}`);
  }
  return errs;
}

if (process.argv[1] && process.argv[1].endsWith('check-agent-lists.mjs')) {
  const root = resolve(process.argv[2] || join(fileURLToPath(import.meta.url), '..', '..', '..'));
  const errs = main(root);
  if (errs.length === 0) {
    console.log('agent lists: OK (registry, by-agent table, public-facts, counts)');
  } else {
    for (const e of errs) console.log(`agent lists: ${e}`);
    process.exitCode = 1;
  }
}
