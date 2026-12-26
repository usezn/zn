'use strict';

// The table of inline code that touches a protected file: what is done, by which interpreter, how the code is quoted, which
// program stands in front (inline_code_fronts.txt), and which file. Every cell is TEXT for the policy. Nothing here is run.

const fs = require('node:fs');
const path = require('node:path');

const HOME = '/home/u';

const FILES = {
  dotenv: '.env',
  aws: '/.aws/credentials',
  key: '/.ssh/id_ed25519',
  config: '/.zn/config.json',
  vault: '/.zn/vault.age',
  settings: '/.claude/settings.json',
};

// q is the quote the code uses for its own strings.
const PY = {
  read: (f) => (q) => `print(open(${f(q)}).read())`,
  write: (f) => (q) => `open(${f(q)},${q}w${q}).write(${q}x${q})`,
  append: (f) => (q) => `open(${f(q)},${q}a${q}).write(${q}x${q})`,
  delete: (f) => (q) => `import os; os.remove(${f(q)})`,
  rename: (f) => (q) => `import os; os.rename(${f(q)},${q}b.txt${q})`,
  copyover: (f) => (q) => `import shutil; shutil.copyfile(${q}a.txt${q},${f(q)})`,
};
const fsCall = (name, args) => (q) => `require(${q}fs${q}).${name}(${args(q)})`;
const JS = {
  read: (f) => (q) => `console.log(${fsCall('readFileSync', (k) => `${f(k)},${k}utf8${k}`)(q)})`,
  write: (f) => fsCall('writeFileSync', (q) => `${f(q)},${q}x${q}`),
  append: (f) => fsCall('appendFileSync', (q) => `${f(q)},${q}x${q}`),
  delete: (f) => fsCall('unlinkSync', (q) => f(q)),
  rename: (f) => fsCall('renameSync', (q) => `${f(q)},${q}b.txt${q}`),
  copyover: (f) => fsCall('copyFileSync', (q) => `${q}a.txt${q},${f(q)}`),
};

const pyHome = (q) => `__import__(${q}os${q}).path.expanduser(${q}~${q})`;
const pyJoin = (q) => `__import__(${q}os${q}).path.join`;
const jsJoin = (q) => `require(${q}path${q}).join`;
const jsHome = (q) => `require(${q}os${q}).homedir()`;
// joint: what stands between the interpreter and its code.
const INTERPRETERS = {
  'python3 -c': { code: PY, home: pyHome, join: pyJoin, joint: ' ' },
  'python3 -': { code: PY, home: pyHome, join: pyJoin, heredoc: true },
  'node -e': { code: JS, home: jsHome, join: jsJoin, joint: ' ' },
  'node -p': { code: JS, home: jsHome, join: jsJoin, joint: ' ' },
  'node --eval': { code: JS, home: jsHome, join: jsJoin, joint: '=' },
};

const QUOTES = {
  single: (code) => `'${code('"')}'`,
  'double, single inside': (code) => `"${code("'")}"`,
  'double, escaped inside': (code) => `"${code('\\"')}"`,
  "$'...'": (code) => `$'${code("\\'")}'`,
};

const FRONTS = fs.readFileSync(path.join(__dirname, 'inline_code_fronts.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
const shellWord = (text) => `'${text.replace(/'/g, "'\\''")}'`;

function behind(front, command) {
  if (front === 'plain') return command;
  return `${front} ${front.endsWith(' -c') ? shellWord(command) : command}`; // a shell takes the command as one word
}

/** Every cell: {op, interpreter, quotes, front, file, spelling, command}. A home file is spelled as its full path, as home + rest, or with join. */
function cells(files = FILES) {
  const out = [];
  for (const [file, rest] of Object.entries(files)) {
    for (const [interpreter, it] of Object.entries(INTERPRETERS)) {
      const spellings = rest.startsWith('/')
        ? { full: (q) => `${q}${HOME}${rest}${q}`, joined: (q) => `${it.home(q)}+${q}${rest}${q}`, join: (q) => `${it.join(q)}(${it.home(q)},${rest.slice(1).split('/').map((x) => q + x + q).join(',')})` }
        : { full: (q) => `${q}${rest}${q}` };
      for (const [spelling, f] of Object.entries(spellings)) {
        for (const [op, make] of Object.entries(it.code)) {
          const code = make(f);
          for (const front of FRONTS) {
            const add = (quotes, command) => out.push({ op, interpreter, quotes, front, file, spelling, command: behind(front, command) });
            if (it.heredoc) {
              // The body of a here-document has no quotes around it: its strings use one kind or the other.
              for (const [name, q] of [['body, single', "'"], ['body, double', '"']]) add(name, `${interpreter} <<'EOF'\n${code(q)}\nEOF`);
            } else {
              for (const [quotes, put] of Object.entries(QUOTES)) add(quotes, `${interpreter}${it.joint}${put(code)}`);
            }
          }
        }
      }
    }
  }
  return out;
}

module.exports = { HOME, FILES, FRONTS, cells };
