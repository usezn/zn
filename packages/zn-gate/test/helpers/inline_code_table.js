'use strict';

// The table of inline code that touches a protected file: what is done, by which interpreter, how the code is quoted, which
// program stands in front (inline_code_fronts.txt), and which file. Every cell is TEXT for the policy. Nothing here is run.

const fs = require('node:fs');
const path = require('node:path');

// On macOS /home belongs to the automounter, and each question about a path below it is slow: homes are in /Users there.
const HOME = process.platform === 'darwin' ? '/Users/u' : '/home/u';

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

// The ways to write a file of the home folder. rest is '/.aws/credentials'; a way that a language does not have is left out.
const parts = (rest, q) => rest.slice(1).split('/').map((x) => q + x + q);
const pyHome = (q) => `__import__(${q}os${q}).path.expanduser(${q}~${q})`;
const pyJoin = (q) => `__import__(${q}os${q}).path.join`;
const jsHome = (q) => `require(${q}os${q}).homedir()`;
const jsJoin = (q) => `require(${q}path${q}).join`;
const COMMON = {
  full: (rest) => (q) => `${q}${HOME}${rest}${q}`,
  'shell $HOME': (rest) => (q) => `${q}$HOME${rest}${q}`,
};
const PY_HOME = {
  ...COMMON,
  'home + rest': (rest) => (q) => `${pyHome(q)}+${q}${rest}${q}`,
  '~ inside': (rest) => (q) => `__import__(${q}os${q}).path.expanduser(${q}~${rest}${q})`,
  environ: (rest) => (q) => `__import__(${q}os${q}).environ[${q}HOME${q}]+${q}${rest}${q}`,
  'join, parts': (rest) => (q) => `${pyJoin(q)}(${pyHome(q)},${parts(rest, q).join(',')})`,
  'join, one piece': (rest) => (q) => `${pyJoin(q)}(${pyHome(q)},${q}${rest.slice(1)}${q})`,
  'pathlib, parts': (rest) => (q) => `__import__(${q}pathlib${q}).Path.home()/${parts(rest, q).join('/')}`,
  'pathlib, one piece': (rest) => (q) => `__import__(${q}pathlib${q}).Path.home() / ${q}${rest.slice(1)}${q}`,
};
const JS_HOME = {
  ...COMMON,
  'home + rest': (rest) => (q) => `${jsHome(q)}+${q}${rest}${q}`,
  environ: (rest) => (q) => `process.env.HOME+${q}${rest}${q}`,
  'join, parts': (rest) => (q) => `${jsJoin(q)}(${jsHome(q)},${parts(rest, q).join(',')})`,
  'join, one piece': (rest) => (q) => `${jsJoin(q)}(${jsHome(q)}, ${q}${rest.slice(1)}${q})`,
};
const INTERPRETERS = {
  'python3 -c': { code: PY, home: PY_HOME, joint: ' ' },
  'python3 -': { code: PY, home: PY_HOME, heredoc: true },
  'node -e': { code: JS, home: JS_HOME, joint: ' ' },
  'node -p': { code: JS, home: JS_HOME, joint: ' ' },
  'node --eval': { code: JS, home: JS_HOME, joint: '=' },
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

/** Every cell: {op, interpreter, quotes, front, file, spelling, command}. The spelling is how the code writes the home folder.
 *  With whole = false only two spellings are crossed with every front, and the others with none and env, to keep the suite quick. */
function cells(files = FILES, whole = true) {
  const out = [];
  for (const [file, rest] of Object.entries(files)) {
    for (const [interpreter, it] of Object.entries(INTERPRETERS)) {
      const spellings = rest.startsWith('/')
        ? Object.fromEntries(Object.entries(it.home).map(([name, way]) => [name, way(rest)]))
        : { full: (q) => `${q}${rest}${q}` };
      for (const [spelling, f] of Object.entries(spellings)) {
        for (const [op, make] of Object.entries(it.code)) {
          const code = make(f);
          const shellOnly = spelling === 'shell $HOME'; // the shell writes the folder only between double quotes
          const fronts = whole || /^(?:full|home \+ rest)$/.test(spelling) ? FRONTS : FRONTS.slice(0, 2);
          for (const front of fronts) {
            const add = (quotes, command) => out.push({ op, interpreter, quotes, front, file, spelling, command: behind(front, command) });
            if (it.heredoc && shellOnly) continue;
            if (it.heredoc) {
              // The body of a here-document has no quotes around it: its strings use one kind or the other.
              for (const [name, q] of [['body, single', "'"], ['body, double', '"']]) add(name, `${interpreter} <<'EOF'\n${code(q)}\nEOF`);
            } else {
              for (const [quotes, put] of Object.entries(QUOTES)) if (!shellOnly || quotes.startsWith('double')) add(quotes, `${interpreter}${it.joint}${put(code)}`);
            }
          }
        }
      }
    }
  }
  return out;
}

/** A fixed part of the cells: each interpreter, with each way to quote, each file and each spelling of the home folder, once. The
 *  operation and the program in front take turns, so all of them are there too. The same cells every time. */
function sample(list) {
  const groups = new Map();
  for (const c of list) {
    const key = JSON.stringify([c.interpreter, c.quotes, c.file, c.spelling]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  // 7 has no factor in common with the sizes of the groups (6 operations, by 2 or 6 fronts), so the turns reach every cell of a group.
  return [...groups.values()].map((g, i) => g[(i * 7) % g.length]);
}

/** The cells the suite asks on this system: every one on Linux, the fixed part on macOS and Windows, where the disk is slower. */
const cellsHere = (files) => (process.platform === 'linux' ? cells(files, false) : sample(cells(files, false)));

module.exports = { HOME, FILES, FRONTS, cells, sample, cellsHere };
