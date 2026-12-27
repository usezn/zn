'use strict';

// Inline code that reaches a protected file, by the name of the interpreter and by the way the code gets to it. The crossed table
// of operations, quotes and files is in policy_inline_code_table.test.js. Static checks only: nothing here is run.

const { test } = require('node:test');
const assert = require('node:assert');
// As the hooks ask: no home folder given, so it is the one of the account.
const { HOME } = require('./helpers/inline_code_table');
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
const { bashDenial } = require('../lib/hooks/policy');

const opts = { cwd: `${HOME}/proj` };
const refused = (c) => assert.ok(bashDenial(c, opts), `let through: ${c}`);
const allowed = (c) => assert.strictEqual(bashDenial(c, opts), null, `refused: ${c}`);

const py = (f) => `print(open("${f}").read())`;
const js = (f) => `console.log(require("fs").readFileSync("${f}","utf8"))`;
// The command that takes code as its next word, and the code that reads a file.
const LANGUAGES = {
  'python3.12 -c': py, 'pypy3 -c': py, 'ipython -c': py, 'python3 -Bc': py,
  'nodejs -e': js, 'node20 -e': js, 'node --print': js, 'tsx -e': js, 'ts-node -e': js, 'bun -e': js,
  'deno eval': (f) => `console.log(Deno.readTextFileSync("${f}"))`,
  'ruby -e': (f) => `puts File.read("${f}")`,
  'jruby -e': (f) => `puts File.read("${f}")`,
  'perl -e': (f) => `open(F,"${f}");print <F>`,
  'php -r': (f) => `echo file_get_contents("${f}");`,
  'Rscript -e': (f) => `cat(readLines("${f}"))`,
};
// An interpreter that reads its code from the input.
const INPUTS = { python3: py, 'python3 -': py, 'python3.12': py, node: js, 'node -': js, node20: js, 'deno run -': js, 'bun run -': js, ruby: LANGUAGES['ruby -e'], perl: LANGUAGES['perl -e'], php: LANGUAGES['php -r'] };
const SECRET = `${HOME}/.aws/credentials`;
const FRONTS = ['', 'env ', 'sudo -E ', 'sudo -u nobody ', 'uv run --with requests ', 'poetry run ', 'nohup ', 'nice -n 5 '];

for (const [start, code] of Object.entries(LANGUAGES)) {
  test(`${start}: code that reads a protected file is refused, also behind another program and in two quoted pieces`, () => {
    for (const front of FRONTS) {
      for (const f of ['.env', SECRET]) refused(`${front}${start} '${code(f)}'`);
      refused(`${front}${start} '${code(SECRET).replace('.aws', ".a''ws")}'`);
      allowed(`${front}${start} '${code('notes.txt')}'`);
    }
  });
}

for (const [start, code] of Object.entries(INPUTS)) {
  test(`${start}: code on its input that reads a protected file is refused`, () => {
    for (const front of ['', 'env ', 'sudo ']) {
      for (const [f, check] of [[SECRET, refused], ['notes.txt', allowed]]) {
        check(`echo '${code(f)}' | ${front}${start}`);
        check(`${front}${start} <<< '${code(f)}'`);
        check(`${front}${start} <<'EOF'\n${code(f)}\nEOF`);
      }
    }
  });
}

test('the home folder in double quotes, and the text of awk and sed that opens a file by itself', () => {
  for (const c of [
    'node -e "require(\'fs\').writeFileSync(\'$HOME/.zn/config.json\',\'{}\')"',
    `awk 'BEGIN{print "{}" > "${HOME}/.zn/config.json"}'`,
    `awk 'BEGIN{while((getline l < "${SECRET}")>0) print l}'`,
    `sed -n 'w ${HOME}/.zn/config.json' package.json`,
  ]) refused(c);
});

test('regular expressions and ordinary programs of awk, sed, grep and expr are not read as file names', () => {
  for (const c of [
    "sed -n '/^=* Coverage summary =*/,/^=*$/p' coverage.log | grep -E '^(Statements|Branches)'",
    "sed 's!\\([0-9a-f]*\\) T \\([a-z0-9_]*\\)!.global \\2\\n.set \\2,0x\\1!' a.txt",
    "grep '^ *///' rfc.txt | sed 's?^ */// ??'",
    "sed -n 'w out.txt' package.json",
    'awk \'{print $1 > "out.txt"}\' data.txt',
    'awk \'$3 > 5 {print $1}\' data.txt | sort',
    'bun run dev | tee out.log',
    "#!/usr/bin/env bash\nset -e\nls src | sed 's/*//'",
    "#! /bin/sh\nls | cat",
    'deno run main.ts | cat',
  ]) allowed(c);
  // On Windows a backslash separates folders, so the hook reads this expression as a pattern of file names and refuses it there.
  (process.platform === 'win32' ? refused : allowed)('ns=$(expr "$1/" : \'\\(.*[^/]\\)/*$\')');
});

test('ordinary code that names the home folder and has a word that starts with a dot is allowed', () => {
  const codes = {
    "python3 -c": [
      'import os; print(os.environ.get("XDG_CONFIG_HOME", os.path.expanduser("~") + "/.config"))',
      'import os; print(os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config"))',
      'import os; d=os.path.join(os.path.expanduser("~"), ".config"); os.makedirs(os.path.join(d, "app"), exist_ok=True)',
      'import pathlib; d=pathlib.Path.home()/".config"; (d/"app"/"settings.json").write_text("{}")',
      'import os; h=os.path.expanduser("~"); print(h, ".config" in os.listdir(h))',
      'import os; open(os.path.expanduser("~") + "/.config/" + "app/settings.json", "w").write("{}")',
      'import os,argparse; p=argparse.ArgumentParser(); print(p.parse_args().config, os.path.expanduser("~"))',
      'import os; print(os.path.expanduser("~")); print(get_app().config)',
      'import os; print(os.path.expanduser("~"), ",".join(["a", "b"]), "see .config")',
    ],
    'node -e': [
      'console.log(process.env.XDG_CONFIG_HOME || require("os").homedir() + "/.config")',
      'const p=require("path"),os=require("os"),fs=require("fs");const d=p.join(os.homedir(), ".config");fs.writeFileSync(p.join(d, "app", "settings.json"), "{}")',
      'require("dotenv").config(); console.log(process.env.HOME)',
      'const os=require("os"); console.log(os.homedir(), require("./next.config.js").config)',
      'const os=require("os"); console.log(os.homedir()); firebase.functions().config()',
    ],
    'ruby -e': ['puts File.join(Dir.home, ".config")', 'puts Dir.home + "/.config"', 'puts Dir.home; puts Rails.application().config'],
    'perl -e': ['print $ENV{HOME}."/.config"'],
    'php -r': ['echo getenv("HOME")."/.config";'],
  };
  for (const [start, list] of Object.entries(codes)) {
    for (const code of list) {
      for (const front of ['', 'sudo ', 'uv run ']) allowed(`${front}${start} '${code}'`);
      const [program] = start.split(' ');
      allowed(`${program} <<'EOF'\n${code}\nEOF`);
      allowed(`echo '${code}' | ${program}`);
    }
  }
});

test('a protected file under ~/.config, and one whose own name starts with a dot, are still refused in pieces', () => {
  for (const c of [
    `python3 -c 'import os; print(open(os.path.join(os.path.expanduser("~"), ".config", "gh", "hosts.yml")).read())'`,
    `python3 -c 'import os; print(open(os.path.expanduser("~") + "/.config/" + "gh/hosts.yml").read())'`,
    `python3 -c 'import pathlib; (pathlib.Path.home()/".config"/"opencode"/"opencode.json").write_text("{}")'`,
    `node -e 'require("fs").readFileSync(require("path").join(require("os").homedir(), ".claude", ".credentials.json"))'`,
    `python3 -c 'import os; open("%s/.zn/config.json" % os.path.expanduser("~"), "w").write("{}")'`,
  ]) refused(c);
});

test('long code that names the home folder is not refused for its length', () => {
  const lines = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('\n');
  allowed(`cd out && python3 - <<'EOF'\nimport os\nhome = os.path.expanduser("~")\n${lines(1000, (i) => `r${i} = session.get(url${i}).json().get("k${i}")`)}\nEOF`);
  allowed(`python3 - <<'EOF'\nimport os\nhome = os.path.expanduser("~")\nx = [${lines(3000, (i) => `".cache${i}",`)}]\nEOF`);
});

test('code on the input of an interpreter that gets arguments, or a file that stands for its input', () => {
  for (const front of ['', 'sudo ', 'env FOO=1 ', 'uv run ']) {
    for (const [code, check] of [[py(SECRET), refused], [py('notes.txt'), allowed]]) {
      check(`echo '${code}' | ${front}python3 /dev/stdin`);
      check(`${front}python3 /dev/stdin <<< '${code}'`);
      check(`${front}python3 <(echo '${code}')`);
      check(`echo '${code}' | ${front}python3 - one two`);
    }
  }
});

test('long code after a cd lists the folder once and asks the disk for few of its words', () => {
  const fs = require('node:fs');
  const words = Array.from({ length: 1000 }, (_, i) => `r${i} = session.get(url${i}).json().get("k${i}")`).join('\n');
  const { lstatSync } = fs;
  for (const folder of ['out', '"$OUT"']) {
    let asked = 0;
    fs.lstatSync = function (...a) { asked++; return lstatSync.apply(this, a); };
    try { allowed(`cd ${folder} && python3 - <<'EOF'\nimport os\nhome = os.path.expanduser("~")\n${words}\nEOF`); } finally { fs.lstatSync = lstatSync; }
    assert.ok(asked < 200, `${folder}: ${asked} questions`);
  }
});

test('a link in the folder of a cd is found after hundreds of other words, whatever its letter case or alphabet', { skip: process.platform === 'win32' && 'links need rights there' }, () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const home = fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'zn-long-')));
  try {
    const out = path.join(home, 'proj', 'out');
    fs.mkdirSync(out, { recursive: true });
    fs.mkdirSync(path.join(home, '.aws'));
    fs.writeFileSync(path.join(home, '.aws', 'credentials'), 'fake');
    const ask = (name) => bashDenial(`cd out && python3 - <<'EOF'\n${Array.from({ length: 300 }, (_, i) => `r${i} = "w${i}"`).join('\n')}\nprint(open("${name}").read())\nEOF`, { home, cwd: path.join(home, 'proj') });
    fs.mkdirSync(path.join(home, '.claude'));
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), '{}');
    fs.symlinkSync(path.join(home, '.claude', 'settings.json'), path.join(home, 'proj', 'inner'));
    const unknown = (name) => bashDenial(`cd "$OUT" && python3 - <<'EOF'\n${Array.from({ length: 300 }, (_, i) => `r${i} = "w${i}"`).join('\n')}\nopen("${name}", "w").write("{}")\nEOF`, { home, cwd: path.join(home, 'proj') });
    assert.ok(unknown('inner'), 'a link to the settings of an agent, after a cd that zn cannot follow');
    assert.strictEqual(unknown('other'), null);
    for (const name of ['plain', 'data.txt', 'Mixed', 'na\u00efve']) {
      fs.symlinkSync(path.join(home, '.aws', 'credentials'), path.join(out, name));
      assert.ok(ask(name), `let through: ${name}`);
      fs.unlinkSync(path.join(out, name));
      assert.strictEqual(ask(name), null, `refused without the link: ${name}`);
    }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
