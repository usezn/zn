'use strict';

// Inline code that reaches a protected file, by the name of the interpreter and by the way the code gets to it. The crossed table
// of operations, quotes and files is in policy_inline_code_table.test.js. Static checks only: nothing here is run.

const { test } = require('node:test');
const assert = require('node:assert');
// As the hooks ask: no home folder given, so it is the one of the account.
const HOME = '/home/u';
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
    'ns=$(expr "$1/" : \'\\(.*[^/]\\)/*$\')',
    "sed -n 'w out.txt' package.json",
    'awk \'{print $1 > "out.txt"}\' data.txt',
    'awk \'$3 > 5 {print $1}\' data.txt | sort',
    'bun run dev | tee out.log',
    "#!/usr/bin/env bash\nset -e\nls src | sed 's/*//'",
    "#! /bin/sh\nls | cat",
    'deno run main.ts | cat',
  ]) allowed(c);
});
