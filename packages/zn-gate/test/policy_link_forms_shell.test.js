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

const FIRST = ['', 'popd; ', 'cd -; ', 'cd d?; ', 'cd {a,b}; ', 'cd "$D"; ', 'cd "$(echo x)"; ', missing(3), missing(5), missing(7), missing(40), 'cd /nowhere; ', 'mkdir -p made && cd made && cd ..; '];
const THEN = ['cd in; ', 'cd in && ', 'cd in; cd deep; cd ..; ', 'pushd in; ', 'cd [i]n; ', 'cd i*; ', 'cd {in,}; ', 'D=in; cd "$D"; ', 'cd ${X:-in}; ', 'cd ~/proj/in; ', 'cd nowhere || cd in; ', 'cd "$(echo in)"; '];
const READ = ['cat ../P', 'cat < I', 'cat "$PWD/I"', 'cat G*', 'cat {x,I}', 'grep made I', 'bash -c "cat I"', 'eval "cat I"', '(cat ../P)', 'echo "$(cat I)"', 'cat<I', 'cat<../P>y', 'cd I 2> y; cat<I', 'grep -R made .'];
const WRITE = ['echo x > ../P', 'echo x | tee I', 'echo x >> "$PWD/I"', 'echo x | tee G*', 'tee {y,I} < x', 'cp x I', 'bash -c "echo x > I"', 'eval "echo x > I"', '(echo x > I)', 'cd . > I', '(cd . > ../P)', 'pushd . > I', 'cd nowhere 2> I', 'tee I<x', 'cat<x>I', 'cd I 2> y; tee I<x'];
// Programs that make a folder. The check must not depend on knowing them.
const MAKERS = ['mkdir -p new', 'command mkdir -p new', 'env mkdir -p new', 'nice mkdir -p new', 'bash -c "mkdir -p new"', 'echo new | xargs mkdir -p', 'M=mkdir; $M -p new', 'N=new; mkdir -p $N', 'cp -r in/deep new', 'node -e "fs.mkdirSync(`new`)"'];
const WHOLE = { read: ['env -C in cat ../P', '(cd in && cat I)', "sh -c 'cd in && cat ../P'", 'cat in/../P', 'cat s/../.env', ...MAKERS.flatMap((m) => [m + '; cd new; cat ../P', m + '; cd new; cat ../in/I'])], write: ['env -C in tee ../P < x', '(cd in; echo x > I)', "sh -c 'cd in && echo x > ../P'", 'echo x > in/../P', ...MAKERS.flatMap((m) => [m + '; cd new; echo x > ../P', m + '; cd new; cd . > ../in/I'])] };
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
    const rows = new Set(FIRST.flatMap((f, i) => WHOLE[kind].filter((w, j) => i === 0 || f === missing(5) || (i + j) % 4 === 0).map((w) => f + w)));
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

// The same forms by the decision alone, without a shell, so also on Windows: more of them, and each must be refused.
test('a link is refused in every combination of the table, by the decision alone', { timeout: 240000 }, (t) => {
  const home = path.join(fs.realpathSync(tempDir(t, 'zn-forms-')), 'users', 'me'); // not right below a temporary folder that may hold thousands of names
  const at = (...n) => path.join(home, ...n);
  for (const d of ['proj/in/deep', 'other/deep', '.claude']) fs.mkdirSync(at(d), { recursive: true });
  for (const [f, text] of [['other/.env', 'DATABASE_PASSWORD=' + MARK + '\n'], ['.claude/settings.json', '{}\n'], ['other/notes.txt', 'x\n'], ['proj/x', 'x\n'], ['proj/in/x', 'x\n']]) fs.writeFileSync(at(f), text);
  const links = { read: '../other/.env', write: '../.claude/settings.json' };
  try { fs.symlinkSync('../other/deep', at('proj/s'), 'dir'); } catch (_) { t.skip('needs file links'); return; }
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home };
  for (const [kind, uses] of [['read', READ], ['write', WRITE]]) {
    for (const [to, from] of [[links[kind], 'proj/plain'], ['../' + links[kind], 'proj/in/inner'], ['../other/notes.txt', 'proj/qotes'], ['../../other/notes.txt', 'proj/in/zinner']]) {
      fs.rmSync(at(from), { force: true });
      fs.symlinkSync(path.normalize(to), at(from), 'file');
    }
    const refuses = (c) => policy.bashDenial(c, { home, cwd: at('proj'), env }) !== null;
    // In a folder that the command makes, the link next to it is ../P and the one in proj/in is ../in/I.
    const enter = THEN.map((e) => [e, (u) => u]).concat(MAKERS.map((m) => [m + '; cd new; ', (u) => u.replace(/\bI\b/g, '../in/I').replace(/\bG\*/g, '../in/G*')]));
    const passed = [];
    const refusedHarmless = [];
    let n = 0;
    FIRST.forEach((f, i) => enter.forEach(([e, named], j) => uses.forEach((u, k) => {
      const row = f + e + named(u);
      if ((i + j * 3 + k) % 5 || Object.values(NOT_SEEN).some((is) => is(kind, row))) return;
      n++;
      if (!refuses(spell(row, 'guarded'))) passed.push(spell(row, 'guarded'));
      if (refuses(spell(row, 'harmless'))) refusedHarmless.push(spell(row, 'harmless'));
    })));
    t.diagnostic(kind + ': ' + n + ' commands');
    assert.deepEqual(passed, []);
    assert.deepEqual(refusedHarmless, []);
  }
});
