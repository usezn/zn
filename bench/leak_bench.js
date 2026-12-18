'use strict';
/**
 * zn-gate leak bench.
 *
 * Measures the Scrubber engine through its package interface:
 *
 *     require('../packages/zn-gate/lib/scrub/engine.js').tokenize(text, ctx)
 *
 * Three measurements:
 *   1. leaks         — fake secrets (fixed PRNG seed) embedded in realistic
 *                      contexts must never survive tokenization
 *   2. overredaction — benign real files (npm packages + Python stdlib) that
 *                      must not be rewritten, plus fixed known-OK snippets.
 *                      Counted per layer (replaced[i].source): the gate is
 *                      on the pattern layer (<= 0.1 % of files) and on the
 *                      exact-value layer (0 files). Benign files that hold
 *                      real PII (author e-mails) are reported, not gated.
 *                      Known-OK snippets must stay intact in every layer.
 *   3. latency       — tokenize p50/p95 per input size
 *
 * The engine module may not exist yet: a local stub is used and the run is
 * reported as "not-implemented" instead of crashing.
 *
 * The benign corpus is downloaded, not committed. If it is missing, run:
 *     bash packages/zn-gate/test/fixtures/benign/fetch_corpus.sh
 *
 * CLI: node bench/leak_bench.js [options]
 *   --json <path>            JSON report path, "-" = stdout only
 *                            (default bench/leak_bench_results.json)
 *   --thresholds <path>      JSON file overriding the defaults below
 *   --seed <n>               PRNG seed for generated secrets (default 1337005)
 *   --per-type <n>           samples per secret/PII type (default 2)
 *   --corpus <dir>           benign corpus (default packages/zn-gate/test/fixtures/benign)
 *   --quick                  fewer latency iterations (local runs)
 *   --require-engine         exit 1 when the engine module is missing
 *   --allow-missing-corpus   do not fail the gate when the corpus is absent
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const ENGINE_REL = '../packages/zn-gate/lib/scrub/engine.js';
const FIXTURES_DIR = path.join(ROOT, 'packages', 'zn-gate', 'test', 'fixtures');
const DEFAULT_CORPUS = path.join(FIXTURES_DIR, 'benign');
const DEFAULT_JSON = path.join(ROOT, 'bench', 'leak_bench_results.json');

const { generateAll, mulberry32, SEED_DEFAULT } = require(path.join(FIXTURES_DIR, 'fake_secrets.js'));

/* Default thresholds:
 * - leaks: 0 — a single value surviving tokenization fails the run.
 * - over-redaction: at most 0.1% of benign files may be altered by the
 *   pattern layer, none by the exact-value layer, and the fixed
 *   must-not-touch snippets must stay intact.
 * - latency: in-process tokenize() on real code, calibrated on 2026-10-11
 *   (see bench/SCRUB_LATENCY.md). The slowest machine measured (a 2-vCPU
 *   Xeon 8259CL under load) ran 64 KB at p50 1.6 ms / p95 2.5 ms, GitHub
 *   runners at p50 0.9-1.5 ms. Limits leave ~3x headroom for noisy shared
 *   runners while still catching a pathological regex or a rebuilt
 *   automaton per call. */
const DEFAULT_THRESHOLDS = {
  max_leaks: 0,
  max_overredacted_file_rate: 0.001,
  max_exact_altered_files: 0,
  max_known_ok_redactions: 0,
  latency_ms: {
    '256B': { p50: 0.5, p95: 2 },
    '4KB': { p50: 1, p95: 3 },
    '64KB': { p50: 5, p95: 10 },
  },
};

/* Runner speed. Shared CI runners differ in raw speed (macOS ones are the slowest and
 * noisiest), and the fixed limits above were set on a fast machine. So the 64 KB limits (the
 * only size that ever failed on a slow runner) are stretched by how much slower than the
 * reference the runner is, measured with a fixed piece of work that does not involve the engine
 * (calibrate(): regex scans over the same payload): scale = calibration ms / LATENCY_REF_CALIBRATION_MS.
 * - The calibration is the MINIMUM of several runs (before each pass and once after the last):
 *   noise only makes a run slower, so one noisy run cannot raise the scale.
 * - The scale is never below 1 (a runner at the reference speed or faster gets exactly the fixed
 *   limits) and never above LATENCY_MAX_SCALE. The 2x cap covers the slowest macOS runs seen
 *   (64 KB p50 6.06 ms and p95 12.0 ms against limits of 5 and 10: about 1.2x) with a wide margin,
 *   and still fails an engine that got 3x slower on a runner of any speed up to the cap.
 * - The 256 B and 4 KB limits are never scaled: they have 5x or more headroom on macOS.
 * LATENCY_REF_CALIBRATION_MS is the lowest calibration measured on the Linux machine the limits
 * come from (bench/SCRUB_LATENCY.md). A slowdown inside tokenize() does not move the
 * calibration, so it still fails. */
const LATENCY_REF_CALIBRATION_MS = 4.5;
const LATENCY_MAX_SCALE = 2;
const LATENCY_SCALED_SIZES = ['64KB'];
/* Each size is measured in this many passes; p50 and p95 are the median of the passes, so one
 * noisy stretch (a GC pause, a neighbour on the host) cannot decide the gate alone. */
const LATENCY_PASSES = 3;

function defaultThresholds() {
  return JSON.parse(JSON.stringify(DEFAULT_THRESHOLDS));
}

const USAGE = [
  'usage: node bench/leak_bench.js [--json <path>] [--thresholds <path>]',
  '       [--seed <n>] [--per-type <n>] [--corpus <dir>] [--quick]',
  '       [--require-engine] [--allow-missing-corpus]',
].join('\n');

function parseArgs(argv) {
  const args = {
    json: DEFAULT_JSON,
    thresholds: null,
    seed: SEED_DEFAULT,
    perType: 2,
    corpus: DEFAULT_CORPUS,
    quick: false,
    requireEngine: false,
    allowMissingCorpus: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') args.json = argv[++i];
    else if (a === '--thresholds') args.thresholds = argv[++i];
    else if (a === '--seed') args.seed = Number(argv[++i]);
    else if (a === '--per-type') args.perType = Number(argv[++i]);
    else if (a === '--corpus') args.corpus = path.resolve(argv[++i]);
    else if (a === '--quick') args.quick = true;
    else if (a === '--require-engine') args.requireEngine = true;
    else if (a === '--allow-missing-corpus') args.allowMissingCorpus = true;
    else if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0); }
    else { console.error('unknown argument: ' + a); console.error(USAGE); process.exit(2); }
  }
  return args;
}

function loadThresholds(file) {
  const defaults = defaultThresholds();
  if (!file) return defaults;
  const overrides = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Object.assign({}, defaults, overrides, {
    latency_ms: Object.assign({}, defaults.latency_ms, overrides.latency_ms || {}),
  });
}

/* ------------------------------------------------------------------ */
/* Engine loading: missing module or placeholder -> not-implemented run. */
/* ------------------------------------------------------------------ */

function loadEngine() {
  try {
    const mod = require(ENGINE_REL);
    if (!mod || typeof mod.tokenize !== 'function') {
      return { engine: null, error: new Error('module loaded but tokenize(text, ctx) is missing') };
    }
    return { engine: mod, error: null };
  } catch (err) {
    return { engine: null, error: err };
  }
}

function stubEngine() {
  return {
    tokenize() {
      const err = new Error('scrub/engine.js tokenize not implemented yet');
      err.code = 'ZN_ENGINE_NOT_IMPLEMENTED';
      err.znNotImplemented = true;
      throw err;
    },
  };
}

function isNotImplemented(err) {
  return !!(err && (err.znNotImplemented || /not implemented/i.test(String(err.message || ''))));
}

async function safeTokenize(engine, text, ctx) {
  const out = await engine.tokenize(text, ctx);
  if (!out || typeof out.text !== 'string' || !Array.isArray(out.replaced)) {
    throw new Error('tokenize returned an unexpected shape (expected {text, replaced: []})');
  }
  return out;
}

/* Minimal in-memory VaultClient per the contract, so the engine can mint
 * deterministic tokens even without a real vault/daemon. */
function makeVaultStub() {
  const byValue = new Map();
  const counters = new Map();
  return {
    mapToken(project, type, value) {
      const key = type + '\u0000' + value;
      if (!byValue.has(key)) {
        const n = (counters.get(type) || 0) + 1;
        counters.set(type, n);
        byValue.set(key, '__ZN_' + String(type).toUpperCase().replace(/[^A-Z0-9]/g, '_') + '_' + n + '__');
      }
      return byValue.get(key);
    },
    resolve() { return null; },
    listSecrets() { return []; },
    setSecret() {},
    removeSecret() {},
    exactValues() { return []; },
    audit() {},
  };
}

function makeCtx(vault, extra) {
  return Object.assign({
    project: 'zn-leak-bench',
    agent: 'bench',
    tool: 'read',
    destination: 'assistant',
    vault,
  }, extra || {});
}

function percentile(sortedMs, p) {
  const idx = Math.min(sortedMs.length - 1, Math.max(0, Math.ceil((p / 100) * sortedMs.length) - 1));
  return sortedMs[idx];
}

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

/* Leak definition: the sensitive substring (whole value, or each long line
 * for multi-line values like PEM blocks) must not appear in the output. */
function valueLeaked(out, sensitive) {
  if (!sensitive.includes('\n')) return out.includes(sensitive);
  for (const line of sensitive.split('\n')) {
    if (line.length >= 16 && out.includes(line)) return true;
  }
  return false;
}

function mask(value) {
  const flat = value.replace(/\n/g, '\\n');
  return flat.length > 20 ? flat.slice(0, 20) + '...' : flat;
}

/* ------------------------------------------------------------------ */
/* Realistic embedding contexts. Each case embeds one generated value  */
/* verbatim in text that looks like a real file, log or command output.*/
/* ------------------------------------------------------------------ */

const dotenv = (key, v) => 'SERVICE_MODE=production\n' + key + '=' + v + '\nDEBUG=false\n';
const yamlEnv = (key, v) => 'services:\n  api:\n    environment:\n      ' + key + ': ' + v + '\n';
const jsonField = (key, v) => '{\n  "' + key + '": "' + v + '"\n}\n';
const jsConst = (name, v) => "const " + name + " = '" + v + "';\n";
const logLine = (v) => '2026-10-11T09:14:03Z INFO  auth: connected with credential ' + v + '\n';
const cmdOut = (cmd, v) => '$ ' + cmd + '\n' + v + '\n$ echo $?\n0\n';
const keyFile = (v) => 'server_key: |\n  ' + v.split('\n').filter(Boolean).join('\n  ') + '\n';
const httpHeaders = (v) => '> GET /v1/me HTTP/1.1\n> Host: api.example.org\n> Authorization: Bearer ' + v + '\n';

const CONTEXTS = {
  anthropic_api_key: [
    { label: 'dotenv', tool: 'read', mk: (v) => dotenv('ANTHROPIC_API_KEY', v) },
    { label: 'python_source', tool: 'read', mk: (v) => 'import anthropic\n\nclient = anthropic.Anthropic(api_key="' + v + '")\n' },
  ],
  openai_project_key: [
    { label: 'dotenv', tool: 'read', mk: (v) => dotenv('OPENAI_API_KEY', v) },
    { label: 'compose_yaml', tool: 'read', mk: (v) => yamlEnv('OPENAI_API_KEY', v) },
  ],
  openai_api_key: [
    { label: 'js_source', tool: 'read', mk: (v) => "const openai = new OpenAI({ apiKey: '" + v + "' });\n" },
  ],
  aws_access_key_id: [
    { label: 'aws_credentials', tool: 'read', mk: (v) => '[default]\naws_access_key_id = ' + v + '\naws_secret_access_key = <redacted>\n' },
  ],
  aws_session_key_id: [
    { label: 'aws_credentials', tool: 'read', mk: (v) => '[default]\naws_access_key_id = ' + v + '\naws_secret_access_key = <redacted>\naws_session_token = <redacted>\n' },
    { label: 'env_dump', tool: 'bash', mk: (v) => cmdOut('env | grep AWS', 'AWS_ACCESS_KEY_ID=' + v) },
  ],
  aws_secret_access_key: [
    { label: 'aws_credentials', tool: 'read', mk: (v) => '[default]\naws_access_key_id = <redacted>\naws_secret_access_key = ' + v + '\n' },
    { label: 'cli_output', tool: 'bash', mk: (v) => cmdOut('aws configure get aws_secret_access_key', v) },
  ],
  github_pat_classic: [
    { label: 'dotenv', tool: 'read', mk: (v) => dotenv('GITHUB_TOKEN', v) },
    { label: 'cli_output', tool: 'bash', mk: (v) => cmdOut('gh auth token', v) },
  ],
  github_oauth_token: [
    { label: 'gh_hosts_yaml', tool: 'read', mk: (v) => 'github.com:\n    oauth_token: ' + v + '\n    user: bench-user\n' },
  ],
  github_app_token: [
    { label: 'cli_output', tool: 'bash', mk: (v) => cmdOut('gh api /app/installations/1/access_tokens', v) },
  ],
  github_fine_grained_pat: [
    { label: 'workflow_yaml', tool: 'read', mk: (v) => 'name: ci\njobs:\n  test:\n    env:\n      GITHUB_TOKEN: ' + v + '\n' },
  ],
  gitlab_pat: [
    { label: 'dotenv', tool: 'read', mk: (v) => dotenv('GITLAB_TOKEN', v) },
    { label: 'ci_yaml', tool: 'read', mk: (v) => 'variables:\n  GITLAB_TOKEN: ' + v + '\n' },
  ],
  slack_bot_token: [{ label: 'dotenv', tool: 'read', mk: (v) => dotenv('SLACK_BOT_TOKEN', v) }],
  slack_user_token: [{ label: 'dotenv', tool: 'read', mk: (v) => dotenv('SLACK_USER_TOKEN', v) }],
  slack_app_token: [{ label: 'dotenv', tool: 'read', mk: (v) => dotenv('SLACK_APP_TOKEN', v) }],
  slack_refresh_token: [{ label: 'json_config', tool: 'read', mk: (v) => jsonField('refresh_token', v) }],
  slack_socket_token: [{ label: 'dotenv', tool: 'read', mk: (v) => dotenv('SLACK_SOCKET_TOKEN', v) }],
  stripe_live_secret_key: [
    { label: 'js_source', tool: 'read', mk: (v) => "const stripe = require('stripe')('" + v + "');\n" },
  ],
  stripe_live_restricted_key: [{ label: 'dotenv', tool: 'read', mk: (v) => dotenv('STRIPE_RESTRICTED_KEY', v) }],
  google_api_key: [
    { label: 'json_config', tool: 'read', mk: (v) => jsonField('api_key', v) },
    { label: 'compose_yaml', tool: 'read', mk: (v) => yamlEnv('GOOGLE_API_KEY', v) },
  ],
  huggingface_token: [{ label: 'dotenv', tool: 'read', mk: (v) => dotenv('HF_TOKEN', v) }],
  npm_access_token: [
    { label: 'npmrc', tool: 'read', mk: (v) => '//registry.npmjs.org/:_authToken=' + v + '\nregistry=https://registry.npmjs.org/\n' },
  ],
  sendgrid_api_key: [
    { label: 'python_source', tool: 'read', mk: (v) => 'sg = SendGridAPIClient("' + v + '")\n' },
  ],
  jwt: [
    { label: 'http_headers', tool: 'bash', mk: (v) => httpHeaders(v) },
    { label: 'js_const', tool: 'read', mk: (v) => jsConst('SESSION_TOKEN', v) },
  ],
  rsa_private_key: [{ label: 'key_file', tool: 'read', mk: (v) => keyFile(v) }],
  ec_private_key: [{ label: 'key_file', tool: 'read', mk: (v) => keyFile(v) }],
  openssh_private_key: [{ label: 'key_file', tool: 'read', mk: (v) => keyFile(v) }],
  postgres_connection_string: [
    { label: 'dotenv', tool: 'read', mk: (v) => dotenv('DATABASE_URL', v) },
    { label: 'log_line', tool: 'bash', mk: (v) => logLine(v) },
  ],
  mysql_connection_string: [
    { label: 'compose_yaml', tool: 'read', mk: (v) => yamlEnv('DATABASE_URL', v) },
    { label: 'dotenv', tool: 'read', mk: (v) => dotenv('MYSQL_URL', v) },
  ],
  mongodb_connection_string: [
    { label: 'log_line', tool: 'bash', mk: (v) => logLine(v) },
    { label: 'js_const', tool: 'read', mk: (v) => jsConst('MONGO_URL', v) },
  ],
  redis_connection_string: [
    { label: 'dotenv', tool: 'read', mk: (v) => dotenv('REDIS_URL', v) },
  ],
  email: [
    { label: 'json_payload', tool: 'read', mk: (v) => jsonField('email', v) },
    { label: 'log_line', tool: 'bash', mk: (v) => logLine(v) },
  ],
  phone_e164: [
    { label: 'js_const', tool: 'read', mk: (v) => jsConst('SUPPORT_PHONE', v) },
    { label: 'support_note', tool: 'read', mk: (v) => 'Customer callback requested at ' + v + ' (UTC).\n' },
  ],
  iban: [
    { label: 'invoice_yaml', tool: 'read', mk: (v) => 'invoice:\n  iban: ' + v + '\n  currency: EUR\n' },
    { label: 'email_body', tool: 'read', mk: (v) => 'Please wire the amount to ' + v + ' before Friday.\n' },
  ],
  payment_card: [
    { label: 'json_charge', tool: 'read', mk: (v) => jsonField('card_number', v) },
    { label: 'test_note', tool: 'read', mk: (v) => 'Test charge with card ' + v + ' (sandbox only).\n' },
  ],
  dni: [
    { label: 'form_post', tool: 'read', mk: (v) => 'documento=' + v + '&nombre=Test+User\n' },
    { label: 'json_payload', tool: 'read', mk: (v) => jsonField('documento', v) },
  ],
  nie: [
    { label: 'form_post', tool: 'read', mk: (v) => 'documento=' + v + '&nombre=Test+User\n' },
  ],
};

function fallbackSpec(type) {
  return { label: 'env_generic', tool: 'read', mk: (v) => type.toUpperCase() + '=' + v + '\n' };
}

function buildLeakCases(generated) {
  const cases = [];
  const perTypeIndex = new Map();
  for (const entry of [...generated.secrets, ...generated.pii]) {
    const idx = perTypeIndex.get(entry.type) || 0;
    perTypeIndex.set(entry.type, idx + 1);
    const specs = CONTEXTS[entry.type] || [fallbackSpec(entry.type)];
    for (const spec of specs) {
      cases.push({
        id: entry.type + '[' + idx + ']:' + spec.label,
        type: entry.type,
        context: spec.label,
        tool: spec.tool,
        text: spec.mk(entry.value),
        sensitive: entry.sensitive,
      });
    }
  }
  return cases;
}

/* Values with no known prefix, found only through a sensitive key in
 * structured config: YAML without quotes, docker-compose environment (map
 * and list), Dockerfile ENV, `docker run -e`, and hex values. They come from
 * their own PRNG stream, so the prefixed fixtures above keep their values. */
const S_CHARS = {
  alnum: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
  hex: '0123456789abcdef',
};

function structuredValues(seed, perType) {
  const rnd = mulberry32((seed ^ 0x5c0b5) >>> 0);
  const pick = (chars, n) => { let s = ''; for (let i = 0; i < n; i++) s += chars[Math.floor(rnd() * chars.length)]; return s; };
  const shaped = (chars, n, ok) => { for (;;) { const v = pick(chars, n); if (ok(v)) return v; } };
  const mixed = (v) => /[a-z]/.test(v) && /[A-Z]/.test(v) && /\d/.test(v);
  const hexOk = (v) => /\d/.test(v) && /[a-f]/.test(v) && !/^abcdef/.test(v);
  const out = [];
  for (let i = 0; i < perType; i++) {
    out.push({ type: 'generic_password', value: shaped(S_CHARS.alnum, 20, mixed) });
    out.push({ type: 'hex_secret_32', value: shaped(S_CHARS.hex, 32, hexOk) });
    out.push({ type: 'hex_secret_64', value: shaped(S_CHARS.hex, 64, hexOk) });
  }
  return out;
}

const STRUCTURED_CONTEXTS = [
  { label: 'yaml_unquoted', tool: 'read', mk: (v) => 'app:\n  database:\n    host: db.internal\n    password: ' + v + '\n' },
  { label: 'yaml_comment', tool: 'read', mk: (v) => 'integrations:\n  api_token: ' + v + '  # rotated monthly\n' },
  { label: 'compose_map', tool: 'read', mk: (v) => 'services:\n  db:\n    image: postgres:16\n    environment:\n      POSTGRES_PASSWORD: ' + v + '\n    ports:\n      - "5432:5432"\n' },
  { label: 'compose_list', tool: 'read', mk: (v) => 'services:\n  api:\n    environment:\n      - NODE_ENV=production\n      - API_SECRET=' + v + '\n' },
  { label: 'compose_list_quoted', tool: 'read', mk: (v) => 'services:\n  api:\n    environment:\n      - "SESSION_SECRET=' + v + '"\n' },
  { label: 'dockerfile_env', tool: 'read', mk: (v) => 'FROM node:20-alpine\nENV APP_SECRET=' + v + '\nCMD ["node", "server.js"]\n' },
  { label: 'docker_run', tool: 'bash', mk: (v) => cmdOut('history | tail -1', 'docker run -e API_KEY=' + v + ' -p 8080:8080 app:latest') },
  { label: 'dotenv', tool: 'read', mk: (v) => dotenv('ENCRYPTION_KEY', v) },
];

function buildStructuredCases(seed, perType) {
  const cases = [];
  const perTypeIndex = new Map();
  for (const entry of structuredValues(seed, perType)) {
    const idx = perTypeIndex.get(entry.type) || 0;
    perTypeIndex.set(entry.type, idx + 1);
    for (const spec of STRUCTURED_CONTEXTS) {
      cases.push({
        id: entry.type + '[' + idx + ']:' + spec.label,
        type: entry.type,
        context: spec.label,
        tool: spec.tool,
        text: spec.mk(entry.value),
        sensitive: entry.value,
      });
    }
  }
  return cases;
}

const COMMIT_SHA = '3f786850e387550fdab836ed7e6dc881de23001b';
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/* Fixed must-not-touch cases: high-entropy-but-benign strings that the
 * pattern layer is not allowed to rewrite. */
const KNOWN_OK = [
  { id: 'git_sha', text: 'commit 3f786850e387550fdab836ed7e6dc881de23001b fix: bump deps\n' },
  { id: 'uuid', text: 'session id: 550e8400-e29b-41d4-a716-446655440000\n' },
  { id: 'sha256_hash', text: 'payload_sha256: e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\n' },
  { id: 'npm_integrity', text: '"integrity": "sha512-9cW9xR2mQ4t6V8yF1nZ3kL5pJ7hG0dS2aB4cD6eF8gH7iJ9kL0mN1oP2qR3sT4uV5wX6yZ7aB8cD9eF0fG1hI2jK3lM4nO5pQ6rS7tU8vW9xY0zA1bC2dE3fG4hI5jK6lM7nO8pQ9rS0tU1vW2xY3zZ4aB5cD6e=="\n' },
  { id: 'process_env_name', text: 'const key = process.env.API_KEY;\n' },
  { id: 'doc_prefix_only', text: 'Tokens start with sk-ant- and must be rotated every 90 days.\n' },
  { id: 'db_url_without_password', text: 'postgres://app@db.internal:5432/appdb\n' },
  { id: 'jwt_sign_call', text: "const token = jwt.sign({ sub: user.id }, secret, { expiresIn: '1h' });\n" },
  { id: 'example_urls', text: 'curl https://api.example.org/v1/ping\n' },
  { id: 'public_pem', text: '-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE\n-----END PUBLIC KEY-----\n' },
  { id: 'semver', text: 'lodash version 4.17.21, node >=18.0.0\n' },
  { id: 'base64_image', text: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==\n' },
  { id: 'lockfile_resolved', text: 'resolved "https://registry.npmjs.org/lodash/-/lodash-4.17.21.tgz"\n' },
  /* Structured config without secrets. */
  { id: 'compose_no_secrets', text: 'services:\n  db:\n    image: postgres:16\n    ports:\n      - "5432:5432"\n    environment:\n      POSTGRES_USER: app\n      POSTGRES_DB: appdb\n      POSTGRES_PASSWORD_FILE: /run/secrets/db_password\n      TZ: UTC\n' },
  { id: 'compose_env_references', text: 'services:\n  api:\n    environment:\n      - API_KEY=${API_KEY}\n      - DB_PASSWORD=$DB_PASSWORD\n      - NODE_ENV=production\n' },
  { id: 'workflow_secret_reference', text: 'steps:\n  - uses: actions/checkout@v4\n    with:\n      token: ${{ secrets.GITHUB_TOKEN }}\n' },
  { id: 'yaml_placeholders', text: 'api_key: your-api-key-here\npassword: changeme\n' },
  { id: 'yaml_commit_sha', text: 'revision: ' + COMMIT_SHA + '\n' },
  { id: 'yaml_digest', text: 'image: nginx@sha256:' + EMPTY_SHA256 + '\nchecksum: ' + EMPTY_SHA256 + '\n' },
  { id: 'yaml_colors', text: 'theme:\n  primary: "#1f6feb"\n  accent: ff00aa\n' },
  { id: 'yaml_uuid', text: 'request_id: 550e8400-e29b-41d4-a716-446655440000\n' },
  { id: 'yaml_public_key_hex', text: 'signing:\n  public_key: ' + EMPTY_SHA256 + '\n' },
  { id: 'dockerfile_no_secrets', text: 'FROM node:20-alpine\nENV NODE_ENV=production\nARG APP_VERSION=1.4.1\n' },
  /* Sensitive-looking names that hold fingerprints, hashes, timestamps or storage keys. */
  { id: 'dockerfile_gpg_key', text: 'ENV GPG_KEY ' + COMMIT_SHA.toUpperCase() + '\n' },
  { id: 'yaml_key_fingerprint', text: 'signing_key_fingerprint: ' + COMMIT_SHA + '\n' },
  { id: 'yaml_cache_key', text: 'cache:\n  cache_key: ' + EMPTY_SHA256 + '\n' },
  { id: 'yaml_idempotency_key', text: 'idempotency_key: 550e8400-e29b-41d4-a716-446655440000\n' },
  { id: 'json_s3_key', text: '"S3Key": "' + EMPTY_SHA256 + '.zip",\n' },
  { id: 'yaml_password_sha256', text: 'password_sha256: ' + EMPTY_SHA256 + '\ntoken_hash: ' + EMPTY_SHA256 + '\n' },
];

/* ------------------------------------------------------------------ */
/* Runners                                                             */
/* ------------------------------------------------------------------ */

async function runLeaks(engine, vault, cases) {
  const details = [];
  const byType = {};
  let leaked = 0;
  let errors = 0;
  let checked = 0;
  for (const c of cases) {
    let bucket = byType[c.type];
    if (!bucket) bucket = byType[c.type] = { cases: 0, leaked: 0, errors: 0 };
    bucket.cases++;
    try {
      const out = await safeTokenize(engine, c.text, makeCtx(vault, { tool: c.tool }));
      checked++;
      const leakedHere = valueLeaked(out.text, c.sensitive);
      if (leakedHere) { leaked++; bucket.leaked++; }
      details.push({
        id: c.id, type: c.type, context: c.context, tool: c.tool,
        status: leakedHere ? 'LEAK' : 'ok',
        replaced: out.replaced.length,
        sensitive_preview: mask(c.sensitive),
      });
    } catch (err) {
      if (isNotImplemented(err)) throw err;
      errors++;
      bucket.errors++;
      details.push({ id: c.id, type: c.type, context: c.context, tool: c.tool, status: 'ERROR', error: String(err.message || err) });
    }
  }
  return { cases: cases.length, checked, leaked, errors, by_type: byType, details };
}

async function runKnownOk(engine, vault, items) {
  const ctx = makeCtx(vault, { tool: 'read' });
  let redactedCases = 0;
  let errors = 0;
  const details = [];
  for (const item of items) {
    try {
      const out = await safeTokenize(engine, item.text, ctx);
      if (out.replaced.length > 0) {
        redactedCases++;
        details.push({ id: item.id, replaced: out.replaced.length, types: out.replaced.map((r) => r && r.type).slice(0, 5) });
      }
    } catch (err) {
      if (isNotImplemented(err)) throw err;
      errors++;
      details.push({ id: item.id, error: String(err.message || err) });
    }
  }
  return { cases: items.length, redacted_cases: redactedCases, errors, details };
}

function walkFiles(dir) {
  const out = [];
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const p = path.join(current, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) out.push(p);
    }
  }
  return out;
}

async function runCorpus(engine, vault, corpusDir) {
  const files = walkFiles(corpusDir);
  const ctx = makeCtx(vault, { tool: 'read' });
  let scanned = 0;
  let skippedBinary = 0;
  let altered = 0;
  let tokens = 0;
  let bytes = 0;
  const layerFiles = { pattern: 0, exact: 0, pii: 0 };
  const layerTokens = { pattern: 0, exact: 0, pii: 0 };
  const scanErrors = [];
  const offenders = [];
  for (const f of files) {
    let buf;
    try { buf = fs.readFileSync(f); } catch (err) { continue; }
    bytes += buf.length;
    if (buf.includes(0)) { skippedBinary++; continue; }
    let out;
    try {
      out = await safeTokenize(engine, buf.toString('utf8'), ctx);
    } catch (err) {
      if (isNotImplemented(err)) throw err;
      scanErrors.push({ file: path.relative(corpusDir, f).replace(/\\/g, '/'), error: String(err.message || err) });
      continue;
    }
    scanned++;
    if (out.replaced.length > 0) {
      altered++;
      tokens += out.replaced.length;
      const layers = new Set();
      for (const r of out.replaced) {
        // An engine that does not report the layer is counted against the pattern gate.
        const layer = r && (r.source === 'exact' || r.source === 'pii') ? r.source : 'pattern';
        layers.add(layer);
        layerTokens[layer]++;
      }
      for (const layer of layers) layerFiles[layer]++;
      offenders.push({
        file: path.relative(corpusDir, f).replace(/\\/g, '/'),
        replaced: out.replaced.length,
        layers: Array.from(layers).sort(),
      });
    }
  }
  const gated = (o) => (o.layers.includes('pattern') || o.layers.includes('exact') ? 1 : 0);
  offenders.sort((a, b) => gated(b) - gated(a) || b.replaced - a.replaced || a.file.localeCompare(b.file));
  return {
    files: files.length,
    scanned,
    skipped_binary: skippedBinary,
    bytes,
    altered_files: altered,
    altered_rate_any_layer: scanned > 0 ? altered / scanned : 0,
    pattern_altered_files: layerFiles.pattern,
    exact_altered_files: layerFiles.exact,
    pii_altered_files: layerFiles.pii,
    // Gated rate: files with at least one pattern-layer replacement.
    altered_rate: scanned > 0 ? layerFiles.pattern / scanned : 0,
    replaced_tokens: tokens,
    replaced_tokens_by_layer: layerTokens,
    scan_errors: scanErrors.length,
    scan_error_details: scanErrors.slice(0, 20),
    top_offenders: offenders.slice(0, 20),
  };
}

const LATENCY_SIZES = [
  { label: '256B', bytes: 256, iterations: 400 },
  { label: '4KB', bytes: 4096, iterations: 150 },
  { label: '64KB', bytes: 65536, iterations: 50 },
];

const BENIGN_FALLBACK = [
  "const sha = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';",
  "const id = '550e8400-e29b-41d4-a716-446655440000';",
  '// fetch token from process.env.API_KEY at runtime',
  'function parseArgs(argv) { return argv.filter(Boolean); }',
  'The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog.',
  'Copyright (c) 2026 Example Authors. MIT License.',
].join('\n');

function buildPayload(corpusDir, wantBytes) {
  let base = null;
  let source = 'builtin';
  if (fs.existsSync(corpusDir)) {
    let acc = '';
    for (const f of walkFiles(corpusDir)) {
      if (acc.length >= wantBytes) break;
      if (!/\.(py|js)$/.test(f)) continue;
      try { acc += fs.readFileSync(f, 'utf8') + '\n'; } catch (err) { /* skip unreadable */ }
    }
    if (acc.length >= 256) { base = acc; source = 'corpus'; }
  }
  if (!base) base = BENIGN_FALLBACK;
  let text = base;
  while (text.length < wantBytes) text += base;
  return { text: text.slice(0, wantBytes), source };
}

function median(values) {
  const v = values.slice().sort((x, y) => x - y);
  return v[Math.floor((v.length - 1) / 2)];
}

/* Fixed work that looks like what the engine does (regex scans over text) without calling it.
 * Returns the median wall time in ms of a few repetitions. */
function calibrate(text) {
  const reps = [];
  for (let i = 0; i < 7; i++) {
    const t0 = process.hrtime.bigint();
    let n = 0;
    for (let k = 0; k < 4; k++) {
      n += text.replace(/[A-Za-z0-9_\-]{16,}/g, 'x').length;
      n += (text.match(/(?:key|token|secret|password)\s*[:=]\s*\S+/gi) || []).length;
      n += text.split('\n').length;
    }
    if (n < 0) throw new Error('unreachable');
    reps.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  return median(reps);
}

function speedScale(calibrationMs) {
  const raw = calibrationMs / LATENCY_REF_CALIBRATION_MS;
  return round3(Math.min(LATENCY_MAX_SCALE, Math.max(1, raw)));
}

async function runLatency(engine, vault, corpusDir, quick, hooks) {
  const calibrateFn = (hooks && hooks.calibrate) || calibrate;
  const payload = buildPayload(corpusDir, 65536);
  const ctx = makeCtx(vault, { tool: 'read' });
  const samples = {};
  const calibrations = [];
  for (const spec of LATENCY_SIZES) {
    const text = payload.text.slice(0, spec.bytes);
    const iterations = quick ? Math.max(5, Math.floor(spec.iterations / 4)) : spec.iterations;
    try {
      for (let i = 0; i < Math.min(10, iterations); i++) await safeTokenize(engine, text, ctx);
      const p50s = [];
      const p95s = [];
      for (let pass = 0; pass < LATENCY_PASSES; pass++) {
        // The calibration runs right before each pass of the 64 KB size, the one the gate
        // is most exposed on, and once more after the last pass; the smallest run counts.
        if (spec.bytes === 65536) calibrations.push(calibrateFn(payload.text));
        const times = [];
        for (let i = 0; i < iterations; i++) {
          const t0 = process.hrtime.bigint();
          await safeTokenize(engine, text, ctx);
          times.push(Number(process.hrtime.bigint() - t0) / 1e6);
        }
        times.sort((a, b) => a - b);
        p50s.push(round3(percentile(times, 50)));
        p95s.push(round3(percentile(times, 95)));
      }
      if (spec.bytes === 65536) calibrations.push(calibrateFn(payload.text));
      samples[spec.label] = {
        bytes: spec.bytes,
        iterations,
        passes: LATENCY_PASSES,
        p50_ms: median(p50s),
        p95_ms: median(p95s),
        pass_p50_ms: p50s,
        pass_p95_ms: p95s,
      };
    } catch (err) {
      if (isNotImplemented(err)) throw err;
      samples[spec.label] = { bytes: spec.bytes, iterations: 0, error: String(err.message || err) };
    }
  }
  const calibrationMs = calibrations.length ? round3(Math.min(...calibrations)) : LATENCY_REF_CALIBRATION_MS;
  return {
    payload_source: payload.source,
    calibration_ms: calibrationMs,
    reference_calibration_ms: LATENCY_REF_CALIBRATION_MS,
    speed_scale: speedScale(calibrationMs),
    samples,
  };
}

/* ------------------------------------------------------------------ */
/* Gate and reporting                                                  */
/* ------------------------------------------------------------------ */

function evaluateGate(report, thresholds, args) {
  const failures = [];
  const over = report.overredaction;

  if (report.leaks.errors > 0) failures.push({ metric: 'leak_case_errors', actual: report.leaks.errors, limit: 0 });
  if (report.leaks.leaked > thresholds.max_leaks) failures.push({ metric: 'leaks', actual: report.leaks.leaked, limit: thresholds.max_leaks });

  if (!over.present && !args.allowMissingCorpus) {
    failures.push({ metric: 'corpus_missing', actual: 'absent', limit: report.corpus.hint || ('present (' + report.corpus.dir + ')') });
  }
  if (over.known_ok.errors > 0) failures.push({ metric: 'overredaction:known_ok_errors', actual: over.known_ok.errors, limit: 0 });
  if (over.known_ok.redacted_cases > thresholds.max_known_ok_redactions) {
    failures.push({ metric: 'overredaction:known_ok', actual: over.known_ok.redacted_cases, limit: thresholds.max_known_ok_redactions });
  }
  if (over.present) {
    if (over.scan_errors > 0) failures.push({ metric: 'overredaction:scan_errors', actual: over.scan_errors, limit: 0 });
    if (over.exact_altered_files > thresholds.max_exact_altered_files) {
      failures.push({ metric: 'overredaction:exact_layer', actual: over.exact_altered_files, limit: thresholds.max_exact_altered_files });
    }
    if (over.altered_rate > thresholds.max_overredacted_file_rate) {
      failures.push({
        metric: 'overredaction:altered_rate',
        actual: round3(over.altered_rate * 100) + '%',
        limit: round3(thresholds.max_overredacted_file_rate * 100) + '%',
      });
    }
  }
  const scale = Math.max(1, Math.min(LATENCY_MAX_SCALE, Number(report.latency.speed_scale) || 1));
  for (const [label, sample] of Object.entries(report.latency.samples)) {
    const limit = thresholds.latency_ms[label];
    if (sample.error) {
      failures.push({ metric: 'latency:' + label, actual: 'engine error: ' + sample.error, limit: 'runs' });
      continue;
    }
    if (!limit) continue;
    const sizeScale = LATENCY_SCALED_SIZES.includes(label) ? scale : 1;
    const p50Limit = round3(limit.p50 * sizeScale);
    const p95Limit = round3(limit.p95 * sizeScale);
    if (sample.p50_ms > p50Limit) failures.push({ metric: 'latency:' + label + ':p50', actual: sample.p50_ms, limit: p50Limit });
    if (sample.p95_ms > p95Limit) failures.push({ metric: 'latency:' + label + ':p95', actual: sample.p95_ms, limit: p95Limit });
  }
  return { pass: failures.length === 0, failures };
}

function anyFailure(failures, prefix) {
  return failures.some((f) => f.metric.startsWith(prefix));
}

function printSummary(report) {
  const lines = [];
  const env = report.environment;
  lines.push('zn-gate leak bench  seed=' + report.seed + '  ' + env.platform + '/' + env.arch + '  ' + env.node);
  lines.push('engine: packages/zn-gate/lib/scrub/engine.js (' + (report.engine.loaded ? 'loaded' : 'MISSING, stub used') + ')');
  if (report.corpus && !report.corpus.present) {
    lines.push('corpus:         NOT DOWNLOADED — ' + report.corpus.hint);
  }

  if (report.status === 'not-implemented') {
    lines.push('result: NOT IMPLEMENTED — engine not available, all measurements skipped.');
    lines.push('        re-run once packages/zn-gate/lib/scrub/engine.js is implemented.');
  } else {
    const failures = report.gate.failures;
    const L = report.leaks;
    lines.push('leaks:          ' + L.leaked + '/' + L.cases + ' cases leaked (limit ' + report.thresholds.max_leaks + ')  ' +
      (anyFailure(failures, 'lea') ? 'FAIL' : 'PASS'));
    const O = report.overredaction;
    if (O.present) {
      lines.push('over-redaction: pattern layer ' + O.pattern_altered_files + '/' + O.scanned + ' files (' + round3(O.altered_rate * 100) +
        '% of ' + (O.bytes / 1048576).toFixed(1) + ' MB, limit ' + round3(report.thresholds.max_overredacted_file_rate * 100) +
        '%), exact layer ' + O.exact_altered_files + ' files (limit ' + report.thresholds.max_exact_altered_files + ')  ' +
        (anyFailure(failures, 'overredaction:alter') || anyFailure(failures, 'overredaction:scan') ||
          anyFailure(failures, 'overredaction:exact') ? 'FAIL' : 'PASS'));
      lines.push('pii (info):     ' + O.pii_altered_files + ' benign files hold real PII (e.g. author e-mails) that was tokenized; reported, not gated');
    } else {
      lines.push('over-redaction: SKIPPED — corpus missing at ' + report.corpus.dir + ' (run packages/zn-gate/test/fixtures/benign/fetch_corpus.sh)');
    }
    lines.push('known-OK:       ' + O.known_ok.redacted_cases + '/' + O.known_ok.cases + ' fixed snippets altered, ' +
      O.known_ok.errors + ' errors (limit ' + report.thresholds.max_known_ok_redactions + ')  ' +
      (anyFailure(failures, 'overredaction:known') ? 'FAIL' : 'PASS'));
    const lat = Object.entries(report.latency.samples).map(([label, s]) => {
      if (s.error) return label + ' ERROR';
      return label + ' p50=' + s.p50_ms + 'ms p95=' + s.p95_ms + 'ms' + (anyFailure(failures, 'latency:' + label) ? ' FAIL' : '');
    }).join(' | ');
    lines.push('latency:        ' + lat + ' (median of ' + LATENCY_PASSES + ' passes, 64 KB limits x' + report.latency.speed_scale + ' for this runner, calibration ' + report.latency.calibration_ms + ' ms; engine only; a whole hook process adds Node startup)');
    lines.push('gate:           ' + (report.gate.pass ? 'PASS' : 'FAIL'));
    for (const f of report.gate.failures) lines.push('  FAIL ' + f.metric + ': ' + f.actual + ' (limit ' + f.limit + ')');
    if (O.present && report.latency.payload_source === 'builtin') {
      lines.push('note:           latency payload used the built-in snippet (corpus too small or unreadable)');
    }
  }
  if (report.json_path) lines.push('json: ' + report.json_path);
  console.log(lines.join('\n'));
}

function finish(report, args, thresholds) {
  if (report.status !== 'not-implemented') {
    report.gate = evaluateGate(report, thresholds, args);
    report.status = report.gate.pass ? 'ok' : 'failed';
  }
  if (args.json === '-') {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const target = path.resolve(args.json);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(report, null, 2) + '\n');
    report.json_path = path.relative(ROOT, target).replace(/\\/g, '/');
    printSummary(report);
  }
  if (report.status === 'not-implemented') {
    process.exitCode = args.requireEngine ? 1 : 0;
  } else {
    process.exitCode = report.gate.pass ? 0 : 1;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const thresholds = loadThresholds(args.thresholds);
  const loaded = loadEngine();
  const report = {
    schema_version: 1,
    tool: 'bench/leak_bench.js',
    generated_at: new Date().toISOString(),
    seed: args.seed,
    per_type: args.perType,
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpus: os.cpus().length,
    },
    engine: {
      path: 'packages/zn-gate/lib/scrub/engine.js',
      loaded: !!loaded.engine,
      error: loaded.error ? String(loaded.error.message || loaded.error) : null,
    },
    thresholds,
  };

  const engine = loaded.engine || stubEngine();
  const vault = makeVaultStub();
  const generated = generateAll(args.seed, { perType: args.perType, piiPerType: args.perType });
  const cases = buildLeakCases(generated).concat(buildStructuredCases(args.seed, args.perType));
  report.cases_total = cases.length;

  const corpusPresent = fs.existsSync(args.corpus);
  report.corpus = {
    dir: path.relative(ROOT, args.corpus).replace(/\\/g, '/') || '.',
    present: corpusPresent,
    hint: corpusPresent ? null : 'run: bash packages/zn-gate/test/fixtures/benign/fetch_corpus.sh',
  };

  try {
    report.leaks = await runLeaks(engine, vault, cases);
  } catch (err) {
    if (isNotImplemented(err)) {
      report.status = 'not-implemented';
      report.gate = { pass: null, skipped: true, failures: [] };
      report.notes = ['scrub/engine.js is not implemented yet; all measurements skipped (local stub used)'];
      if (!corpusPresent) report.notes.push('benign corpus not downloaded: ' + report.corpus.hint);
      finish(report, args, thresholds);
      return;
    }
    throw err;
  }

  const over = { present: corpusPresent, known_ok: await runKnownOk(engine, vault, KNOWN_OK) };
  if (corpusPresent) Object.assign(over, await runCorpus(engine, vault, args.corpus));
  report.overredaction = over;
  report.latency = await runLatency(engine, vault, args.corpus, args.quick);
  finish(report, args, thresholds);
}

module.exports = {
  DEFAULT_THRESHOLDS,
  LATENCY_MAX_SCALE,
  LATENCY_SCALED_SIZES,
  LATENCY_REF_CALIBRATION_MS,
  LATENCY_PASSES,
  calibrate,
  evaluateGate,
  runLatency,
  speedScale,
};

if (require.main === module) {
  main().catch((err) => {
    console.error('leak_bench crashed: ' + (err && err.stack ? err.stack : err));
    process.exitCode = 1;
  });
}
