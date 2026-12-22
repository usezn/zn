#!/usr/bin/env node
// Runs the Windows check pass of zn-gate: groups of existing test files, one row per area, and prints one
// "WINCHECK <ROW> PASS|PARTIAL|FAIL" line per row. The rows map to the table in
// .github/windows-check-pass/sheet-template.md, which the "report" command fills in.
//
//   node .github/scripts/windows-check-pass.mjs run [--row ID|all] --out DIR
//   node .github/scripts/windows-check-pass.mjs report --results DIR/results.json --template FILE --out FILE
//   node .github/scripts/windows-check-pass.mjs list
//
// PASS    every test of the row passed and none was skipped.
// PARTIAL every test that ran passed, but some were skipped or marked todo (they checked nothing on this machine).
// FAIL    a test failed or was cancelled, no test passed at all, the counts do not add up, a test file is missing,
//         the run timed out, or no complete test summary was printed.
// The command reads and writes only the output folder it is given. It deletes nothing.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import childProcess from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PACKAGE_DIR = 'packages/zn-gate';
const T = 'packages/zn-gate/test/';

/* One row per area. Test paths are relative to the repository root. */
export const ROWS = [
  {
    id: 'LAUNCHER',
    title: 'Static launcher (the shell script an agent starts for each hook)',
    tests: [
      'hooks_static_launcher', 'hooks_shared_launcher', 'hooks_claude_launcher', 'hooks_codex_launcher',
      'hooks_launcher_integrity', 'hooks_launcher_env_hardening', 'launcher_quoting', 'launcher_project_script_roundtrip',
    ].map((n) => `${T}${n}.test.js`).concat(['plugins/tools/test-launch.js']),
  },
  {
    id: 'HOOK-EXIT',
    title: 'Hook exit codes and deny output per agent',
    tests: [
      'hooks_claude_code', 'hooks_codex_fail_closed', 'hooks_deny_json_per_agent', 'hooks_antigravity', 'hooks_zcode',
      'cli_exit_codes_table',
    ].map((n) => `${T}${n}.test.js`),
  },
  {
    id: 'VAULT-ACL',
    title: 'Vault and launcher file access lists (owner-only)',
    tests: ['vault_winacl', 'launcher_read_win_acls', 'launcher_deadline_acls', 'vault_store_keychain'].map((n) => `${T}${n}.test.js`),
  },
  {
    id: 'LEDGER-ACL',
    title: 'Evidence ledger and audit log files (access lists, locking)',
    tests: ['evidence', 'evidence_pack', 'evidence_lock_full_disk', 'vault_audit_checkpoint', 'vault_audit_unclean_shutdown'].map((n) => `${T}${n}.test.js`),
  },
  {
    id: 'JUNCTION',
    title: 'Directory junctions and links in project and home paths',
    tests: [
      'hooks_project_guard_windows_paths', 'windows_path_guard', 'hook_dir_windows', 'policy_agents_dir',
      'check_project_guard_win32', 'audit_symlink_dirs', 'uninstall_launcher_projects',
    ].map((n) => `${T}${n}.test.js`),
  },
  {
    id: 'PS-WRAPPER',
    title: 'PowerShell wrapper paths (Windows PowerShell 5.1 calls and spellings)',
    tests: [
      'ps_no_cmdlets', 'ps_env_case', 'ps_list_reads', 'ps_tool_backslash_reads', 'exe_ps_env', 'system_powershell',
      'check_bare_powershell',
    ].map((n) => `${T}${n}.test.js`),
  },
  {
    id: 'SCAN-CAP',
    title: 'Shell scan cap (very long commands and lines)',
    tests: [
      'destructive_variable_cap', 'destructive_split_and_caps', 'destructive_encoded_and_interpreter_caps', 'redos_linear',
      'guard_mutant_gaps', 'hooks_policy_hardening',
    ].map((n) => `${T}${n}.test.js`),
  },
];

const ANSI = /\x1b\[[0-9;]*m/g;

/* Reads the counts of the node --test summary ("ℹ tests 12" or "# tests 12"). Returns null when there is none. */
export function parseSummary(text) {
  const clean = String(text).replace(ANSI, '');
  const get = (name) => {
    const m = clean.match(new RegExp(`^(?:#|ℹ) ${name} (\\d+)`, 'm'));
    return m ? Number(m[1]) : null;
  };
  const tests = get('tests');
  if (tests === null) return null;
  return { tests, pass: get('pass') ?? 0, fail: get('fail') ?? 0, skipped: get('skipped') ?? 0, cancelled: get('cancelled') ?? 0, todo: get('todo') ?? 0 };
}

/* The status of a row from the exit code of node --test and its summary. */
export function verdict(exitCode, summary) {
  if (exitCode !== 0 || !summary) return 'FAIL';
  const { tests, pass, fail, skipped, cancelled = 0, todo = 0 } = summary;
  // Every test must be accounted for, and at least one must have passed: a row that only skipped checked nothing.
  if (fail > 0 || cancelled > 0 || !(pass > 0) || pass + skipped + todo !== tests) return 'FAIL';
  return skipped > 0 || todo > 0 ? 'PARTIAL' : 'PASS';
}

export function selectRows(id) {
  if (!id || id === 'all') return ROWS;
  const row = ROWS.find((r) => r.id === id);
  if (!row) throw new Error(`unknown row "${id}" (rows: ${ROWS.map((r) => r.id).join(', ')})`);
  return [row];
}

/* Runs one row. `spawn` is node's spawnSync, replaceable in tests. Writes <out>/<ROW>.log. */
export function runRow(row, { repo = REPO, outDir, spawn = childProcess.spawnSync, timeoutMs = 12 * 60 * 1000 } = {}) {
  const started = Date.now();
  const missing = row.tests.filter((t) => !fs.existsSync(path.join(repo, t)));
  const result = { id: row.id, title: row.title, files: row.tests.length, exit: null, tests: 0, pass: 0, fail: 0, skipped: 0, status: 'FAIL', note: '', seconds: 0 };
  let log = '';
  if (missing.length) {
    result.note = `missing test files: ${missing.join(', ')}`;
    log = result.note + '\n';
  } else {
    const cwd = path.join(repo, PACKAGE_DIR);
    const args = ['--test', ...row.tests.map((t) => path.relative(cwd, path.join(repo, t)))];
    const r = spawn(process.execPath, args, { cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024, env: process.env });
    log = `${r.stdout || ''}${r.stderr || ''}`;
    const summary = parseSummary(log);
    result.exit = r.status;
    if (summary) Object.assign(result, summary);
    result.status = verdict(r.status, summary);
    if (r.error) result.note = `could not run: ${r.error.code || r.error.message}`;
    else if (!summary) result.note = 'no test summary was printed';
    else if (result.status === 'PARTIAL') result.note = `${summary.skipped + summary.todo} test(s) skipped`;
    else if (summary.cancelled > 0) result.note = `${summary.cancelled} test(s) cancelled`;
    else if (summary.pass === 0 && summary.fail === 0) result.note = 'no test passed: the row checked nothing';
    else if (result.status === 'FAIL' && r.status === 0 && summary.fail === 0) result.note = 'the test counts do not add up';
  }
  result.seconds = Math.round((Date.now() - started) / 1000);
  if (outDir) fs.writeFileSync(path.join(outDir, `${row.id}.log`), log);
  return result;
}

export function formatLine(r) {
  return `WINCHECK ${r.id} ${r.status} tests=${r.tests} pass=${r.pass} fail=${r.fail} skipped=${r.skipped}${r.note ? ` note="${r.note}"` : ''}`;
}

/* Fills the {{ROW.field}} and {{run.field}} markers of the template. Markers without a value read "not run". */
export function fill(template, results, meta) {
  const values = new Map();
  for (const [k, v] of Object.entries(meta || {})) values.set(`run.${k}`, String(v));
  for (const r of results) {
    for (const f of ['status', 'tests', 'pass', 'fail', 'skipped', 'seconds', 'note']) values.set(`${r.id}.${f}`, String(r[f] === '' ? '-' : r[f]));
  }
  return String(template).replace(/\{\{([A-Za-z0-9_.-]+)\}\}/g, (_, key) => (values.has(key) ? values.get(key) : 'not run'));
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 1; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) throw new Error(`unexpected argument "${argv[i]}"`);
    opts[argv[i].slice(2)] = argv[++i];
  }
  return opts;
}

export function main(argv) {
  const cmd = argv[0];
  const opts = parseArgs(argv);
  if (cmd === 'list') {
    for (const r of ROWS) console.log(`${r.id}\t${r.tests.length} files\t${r.title}`);
    return 0;
  }
  if (cmd === 'run') {
    if (!opts.out) throw new Error('run needs --out DIR');
    fs.mkdirSync(opts.out, { recursive: true });
    const results = [];
    for (const row of selectRows(opts.row)) {
      const r = runRow(row, { outDir: opts.out });
      results.push(r);
      console.log(formatLine(r));
      if (r.status === 'FAIL') {
        const tail = fs.readFileSync(path.join(opts.out, `${row.id}.log`), 'utf8').split(/\r?\n/).slice(-40).join('\n');
        console.log(`--- last lines of ${row.id}.log ---\n${tail}\n--- end ---`);
      }
    }
    const meta = {
      date: new Date().toISOString(), os: `${os.type()} ${os.release()} ${os.arch()}`, node: process.version,
      sha: process.env.GITHUB_SHA || 'local', run: process.env.GITHUB_RUN_ID || 'local',
    };
    fs.writeFileSync(path.join(opts.out, 'results.json'), JSON.stringify({ meta, rows: results }, null, 2) + '\n');
    const failed = results.filter((r) => r.status === 'FAIL').length;
    console.log(`WINCHECK SUMMARY rows=${results.length} fail=${failed} partial=${results.filter((r) => r.status === 'PARTIAL').length}`);
    return failed ? 1 : 0;
  }
  if (cmd === 'report') {
    if (!opts.results || !opts.template || !opts.out) throw new Error('report needs --results, --template and --out');
    const data = JSON.parse(fs.readFileSync(opts.results, 'utf8'));
    fs.writeFileSync(opts.out, fill(fs.readFileSync(opts.template, 'utf8'), data.rows, data.meta));
    return 0;
  }
  throw new Error('usage: windows-check-pass.mjs run|report|list (see the header of this file)');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 2;
  }
}
