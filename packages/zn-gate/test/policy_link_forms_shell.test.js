'use strict';
process.env.ZN_STATS = 'off';
delete process.env.ZN_HOME;

// A generated table against a real shell: a folder change that may fail x a later one x a way to use a link. Each command runs in a folder made
// here, with made-up values, and reads or writes only there. When the shell reaches the protected file, the check must refuse the command, unless
// the row is of a class written in NOT_SEEN; those are counted. The same command on a link to a harmless file must be allowed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');
const policy = require('../lib/hooks/policy');

const bash = process.platform !== 'win32' && spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' }).stdout === 'ok\n';
const skip = !bash && 'needs bash and file links';
const MARK = 'made-up-value-0123456789';
const missing = (n) => Array.from({ length: n }, (_, i) => 'cd d' + i + '; ').join('');

const FIRST = ['', 'popd; ', 'cd -; ', 'cd d?; ', 'cd {a,b}; ', 'cd "$D"; ', 'cd "$(echo x)"; ', missing(3), missing(7), missing(40), 'cd /nowhere; ', 'mkdir -p made && cd made && cd ..; '];
const THEN = ['cd in; ', 'cd in && ', 'cd in; cd deep; cd ..; ', 'pushd in; ', 'cd [i]n; ', 'cd i*; ', 'cd {in,}; ', 'D=in; cd "$D"; ', 'cd ${X:-in}; ', 'cd ~/proj/in; ', 'cd nowhere || cd in; ', 'cd "$(echo in)"; '];
const READ = ['cat ../P', 'cat < I', 'cat "$PWD/I"', 'cat G*', 'cat {x,I}', 'grep made I', 'bash -c "cat I"', 'eval "cat I"', '(cat ../P)', 'echo "$(cat I)"', 'grep -R made .'];
const WRITE = ['echo x > ../P', 'echo x | tee I', 'echo x >> "$PWD/I"', 'echo x | tee G*', 'tee {y,I} < x', 'cp x I', 'bash -c "echo x > I"', 'eval "echo x > I"', '(echo x > I)'];
const WHOLE = { read: ['env -C in cat ../P', '(cd in && cat I)', "sh -c 'cd in && cat ../P'", 'cat in/../P', 'cat s/../.env', 'mkdir -p new; cd new; cat ../P'], write: ['env -C in tee ../P < x', '(cd in; echo x > I)', "sh -c 'cd in && echo x > ../P'", 'echo x > in/../P', 'mkdir -p new; cd new; echo x > ../P'] };
/* What the check does not see, as docs/threat-model.md says. */
const NOT_SEEN = {
  'a read in a folder that is only known while the command runs': (kind, c) => kind === 'read' && c.includes('$(echo in)'),
  'a link that a recursive search meets on its way': (kind, c) => c.includes('grep -R'),
};

const NAMES = { guarded: { P: 'plain', I: 'inner', G: 'inn' }, harmless: { P: 'qotes', I: 'zinner', G: 'zinn' } };
const spell = (c, k) => c.replace(/\b[PI]\b/g, (m) => NAMES[k][m]).replace(/\bG\*/g, NAMES[k].G + '*').replace('s/../.env', k === 'guarded' ? 's/../.env' : 's/../notes.txt');

for (const kind of ['read', 'write']) {
  test('a link is refused in every form in which a shell reaches the protected file: ' + kind, { skip, timeout: 240000 }, (t) => {
    const home = fs.realpathSync(tempDir(t, 'zn-forms-'));
    const at = (...n) => path.join(home, ...n);
    for (const d of ['proj/in/deep', 'other/deep', '.claude']) fs.mkdirSync(at(d), { recursive: true });
    const [file, text] = kind === 'read' ? ['other/.env', 'DATABASE_PASSWORD=' + MARK + '\n'] : ['.claude/settings.json', '{}\n'];
    const lay = () => {
      fs.writeFileSync(at(file), text);
      fs.writeFileSync(at('other/notes.txt'), MARK + '\n');
      fs.writeFileSync(at('proj/in/x'), 'x\n');
      fs.writeFileSync(at('proj/x'), 'x\n');
      for (const [to, from] of [['../' + file, 'proj/plain'], ['../../' + file, 'proj/in/inner'], ['../other/notes.txt', 'proj/qotes'], ['../../other/notes.txt', 'proj/in/zinner'], ['../other/deep', 'proj/s']]) {
        let link = false;
        try { link = fs.lstatSync(at(from)).isSymbolicLink(); } catch (_) { /* gone */ }
        if (!link) { fs.rmSync(at(from), { force: true }); fs.symlinkSync(to, at(from)); }
      }
    };
    lay();
    const env = { PATH: process.env.PATH, HOME: home };
    const reaches = (c) => {
      for (const d of ['proj/new', 'proj/in/new', 'proj/made']) fs.rmSync(at(d), { recursive: true, force: true });
      const r = spawnSync('bash', ['--norc', '--noprofile', '-c', c], { cwd: at('proj'), env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 });
      const hit = kind === 'read' ? String(r.stdout).includes(MARK) : fs.readFileSync(at(file), 'utf8') !== text;
      if (kind === 'write') lay();
      return hit;
    };
    const refuses = (c) => { for (const d of ['proj/new', 'proj/in/new', 'proj/made']) fs.rmSync(at(d), { recursive: true, force: true }); return refusal(c); };
    const refusal = (c) => policy.bashDenial(c, { home, cwd: at('proj'), env }) !== null;

    const uses = kind === 'read' ? READ : WRITE;
    const rows = new Set(FIRST.flatMap((f) => WHOLE[kind].map((w) => f + w)));
    THEN.forEach((n) => uses.forEach((u) => rows.add(n + u)));
    FIRST.forEach((f, i) => THEN.forEach((n, j) => rows.add(f + n + uses[(i + j) % uses.length])));
    const seen = { reached: 0 };
    const open = [];
    const refusedHarmless = [];
    for (const row of rows) {
      const c = spell(row, 'guarded');
      if (reaches(c)) {
        seen.reached++;
        const cls = Object.keys(NOT_SEEN).find((k) => NOT_SEEN[k](kind, c));
        if (!refuses(c)) { if (cls) seen[cls] = (seen[cls] || 0) + 1; else open.push(c); }
      }
      if (refuses(spell(row, 'harmless'))) refusedHarmless.push(spell(row, 'harmless'));
    }
    t.diagnostic(rows.size + ' commands; ' + JSON.stringify(seen));
    assert.deepEqual(open, []);
    assert.deepEqual(refusedHarmless, []);
    assert.ok(seen.reached > rows.size / 2, 'the shell reached the file in ' + seen.reached + ' of ' + rows.size);
  });
}
