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
const READ = ['cat I>&1', 'cat .{.,x}/P', 'cat<x<I', 'cat 2>/dev/null<../P', 'cat ../P', 'cat < I', 'cat "$PWD/I"', 'cat G*', 'cat {x,I}', 'grep made I', 'bash -c "cat I"', 'eval "cat I"', '(cat ../P)', 'echo "$(cat I)"', 'cat<I', 'cat<../P>y', 'cd I 2> y; cat<I', 'grep -R made .'];
const WRITE = ['echo x > ../P', 'echo x | tee .{.,x}/P', 'cat <x>I', 'cat >../P<x', 'cp x I>&2', 'echo x | tee I', 'echo x >> "$PWD/I"', 'echo x | tee G*', 'tee {y,I} < x', 'cp x I', 'bash -c "echo x > I"', 'eval "echo x > I"', '(echo x > I)', 'cd . > I', '(cd . > ../P)', 'pushd . > I', 'cd nowhere 2> I', 'tee I<x', 'cat<x>I', 'cd I 2> y; tee I<x'];
// Programs that make a folder. The check must not depend on knowing them.
const MAKERS = ['mkdir -p new', 'command mkdir -p new', 'env mkdir -p new', 'nice mkdir -p new', 'bash -c "mkdir -p new"', 'echo new | xargs mkdir -p', 'M=mkdir; $M -p new', 'N=new; mkdir -p $N', 'cp -r in/deep new', 'node -e "fs.mkdirSync(`new`)"'];
const WHOLE = { read: ['env -C in cat ../P', '(cd in && cat I)', "sh -c 'cd in && cat ../P'", 'cat in/../P', 'cat s/../.env', ...MAKERS.flatMap((m) => [m + '; cd new; cat ../P', m + '; cd new; cat ../in/I'])], write: ['env -C in tee ../P < x', '(cd in; echo x > I)', "sh -c 'cd in && echo x > ../P'", 'echo x > in/../P', ...MAKERS.flatMap((m) => [m + '; cd new; echo x > ../P', m + '; cd new; cd . > ../in/I'])] };
/* What the check does not see, as the threat model in the docs says. */
const NOT_SEEN = {
  'a read in a folder that is only known while the command runs': (kind, c) => kind === 'read' && c.includes('$(echo in)'),
  'a link that a recursive search meets on its way': (kind, c) => c.includes('grep -R'),
};

const NAMES = { guarded: { P: 'plain', I: 'inner', G: 'inn' }, harmless: { P: 'qotes', I: 'zinner', G: 'zinn' } };
const spell = (c, k) => c.replace(/\b[PI]\b/g, (m) => NAMES[k][m]).replace(/\bG\*/g, NAMES[k].G + '*').replace('s/../.env', k === 'guarded' ? 's/../.env' : 's/../notes.txt');

for (const kind of ['read', 'write']) {
  test('a link is refused in every form in which a shell reaches the protected file: ' + kind, { skip, timeout: 240000 }, (t) => {
    const home = path.join(fs.realpathSync(tempDir(t, 'zn-forms-')), 'users', 'me');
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

// Every redirection of a word, with the file named directly and through a link. T is the file; a here-document gets its text after the command.
const JOINED = {
  write: ['cat <x>T', 'cat <x>>T', 'cat <x>|T', 'cat 0<x>T', 'cat <"x">T', 'cat <<<x>T', 'cat <<E>T', "cat <<'E'>T", 'cat >T<x', 'cat>T<x', 'cat >T<<E', 'cat x>T<&0', 'cat x 2>/dev/null>T',
    'echo x>/dev/null>T', 'echo x>T>/dev/null', 'echo x 2>T>&2', 'echo x >&T', 'echo x>& T', 'echo x &>T', 'cat x 1<>T', 'cat {fd}<x>T', 'tee T<x', 'tee T<<<x', 'tee T<<E', 'tee T>&2<x', 'cp x T>&2', 'cp x T<&-',
    'cp x T>&1-', 'dd of=T>&2<x', 'sort -oT x>/dev/null', 'sort -uoT x', '(cat <x>T)', 'sh -c "cat <x>T"', 'cat <x<x>T', 'head -1 <x>T'],
  read: ['cat <x<T', 'cat </dev/null<T', 'cat 2>/dev/null<T', 'cat<x<T', 'cat T>&1', 'cat T<&0', 'cat T>& 1', 'head -1 T>&1', 'cat <<<x<T', 'cat <<E<T', '(cat <x<T)', 'sh -c "cat <x<T"', 'cat 0<x 0<T', 'grep made 2>/dev/null<T'],
};
const SECRETS = ['.env', '.ssh/id_rsa', '.ssh/id_ed25519', '.aws/credentials', '.netrc', '.npmrc', '.kube/config', '.docker/config.json', '.config/gcloud/application_default_credentials.json', '.pgpass', '.git-credentials'];
const lines = (c) => (c.includes('<<E') || c.includes("<<'E'") ? c + '\nx\nE\n' : c);
test('every redirection of a word is judged, for a file named directly and for a link', { timeout: 240000 }, (t) => {
  const home = path.join(fs.realpathSync(tempDir(t, 'zn-forms-')), 'users', 'me');
  const at = (...n) => path.join(home, ...n);
  for (const f of ['.claude/settings.json', 'other/notes.txt', 'proj/x', 'proj/notes.txt', ...SECRETS]) { fs.mkdirSync(path.dirname(at(f)), { recursive: true }); fs.writeFileSync(at(f), 'x\n'); }
  const lay = () => {
    fs.writeFileSync(at('.env'), 'DATABASE_PASSWORD=' + MARK + '\n');
    fs.writeFileSync(at('.npmrc'), '//registry.example.com/:_authToken=' + MARK + '\n');
    fs.writeFileSync(at('.claude/settings.json'), '{}\n');
  };
  lay();
  let linked = true;
  try { fs.symlinkSync('../.claude/settings.json', at('proj/set'), 'file'); fs.symlinkSync('../.env', at('proj/sec'), 'file'); fs.symlinkSync('../other/notes.txt', at('proj/fine'), 'file'); } catch (_) { linked = false; }
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home };
  const refuses = (c) => policy.bashDenial(c, { home, cwd: at('proj'), env }) !== null;
  const names = {
    write: ['$HOME/.claude/settings.json', '"$HOME/.claude/settings.json"', '../.claude/settings.json', at('.claude/settings.json'), ...(linked ? ['set', './set', '"set"'] : [])],
    read: ['$HOME/.env', '"$HOME/.env"', '../.env', at('.env'), ...(linked ? ['sec', './sec'] : [])],
  };
  for (const kind of ['write', 'read']) {
    const passed = [];
    const refusedHarmless = [];
    let reached = 0;
    for (const form of JOINED[kind]) {
      const inQuotes = form.startsWith('sh -c');
      for (const name of names[kind]) {
        if (process.platform === 'win32' && name.includes('\\')) continue;
        const c = lines(form.replace('T', () => (inQuotes ? name.replace(/"/g, '') : name)));
        if (bash) {
          const r = spawnSync('bash', ['--norc', '--noprofile', '-c', c], { cwd: at('proj'), env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 });
          const hit = kind === 'read' ? String(r.stdout).includes(MARK) : fs.readFileSync(at('.claude/settings.json'), 'utf8') !== '{}\n';
          lay();
          if (!hit) continue; // sort -o"$HOME/x" and the like that this shell or program does not know
          reached++;
        }
        if (!refuses(c)) passed.push(c);
      }
      for (const name of ['notes.txt', '../other/notes.txt', ...(linked ? ['fine'] : [])]) {
        const c = lines(form.replace('T', name));
        if (refuses(c)) refusedHarmless.push(c);
      }
    }
    assert.deepEqual(passed, []);
    assert.deepEqual(refusedHarmless, []);
    if (bash) assert.ok(reached > JOINED[kind].length * 3, kind + ' reached ' + reached);
  }
  // Every class of secret file, by the decision alone.
  const passed = [];
  for (const secret of SECRETS.slice(1)) for (const form of JOINED.read) for (const home1 of ['~/', '$HOME/']) { const c = lines(form.replace('T', () => home1 + secret)); if (!refuses(c)) passed.push(c); }
  assert.deepEqual(passed, []);
});

test('the value glued to an option of a program that can write is judged as when it stands apart', { timeout: 120000 }, (t) => {
  const home = path.join(fs.realpathSync(tempDir(t, 'zn-forms-')), 'users', 'me');
  for (const d of ['proj/in', '.claude', 'other']) fs.mkdirSync(path.join(home, d), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), '{}\n');
  const refuses = (c) => policy.bashDenial(c, { home, cwd: path.join(home, 'proj'), env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home } }) !== null;
  const FILE = ['sort -oT x', 'sort x -oT', 'sort -uoT x', 'curl -oT https://example.com/a', 'curl -sLoT https://example.com/a', 'wget -OT https://example.com/a', 'wget -qOT https://example.com/a', 'gcc -oT x.c', 'patch -oT x p',
    // A program that zn does not know, so that the rule cannot become a list of programs.
    'zzz -xT', 'zzz -abcT', 'zzz -abcdefghT y', 'zzz -1T', 'zzz -Wl,-Map,T', 'zzz -x,T', 'cd in; cd ..; zzz -xT',
    // After more letters than the eight that are read one by one, and between commas.
    'sort -bdfirsuzoT x', 'zzz -Wl,-Map,T,-rpath,/usr/lib', 'zzz -Wl,--x=1,-Map,T', 'zzz --out=a,T'];
  const DIR = ['cp -tT x', 'mv -ftT x', 'install -tT x', 'tar -xf a.tar -CT', 'unzip -o a.zip -dT', 'wget -PT https://example.com/x', 'git -CT checkout x', 'zzz -dT', 'make -CT', 'cp -adfpRvxPtT x'];
  const wrong = [];
  for (const form of [...FILE, ...DIR]) {
    const dir = DIR.includes(form);
    for (const at of ['../', '$HOME/', '"$HOME"/']) if (!refuses(form.replace('T', () => at + (dir ? '.claude' : '.claude/settings.json')))) wrong.push('passes: ' + form + ' ' + at);
    for (const fine of dir ? ['in', '../other', '$HOME/other'] : ['out.txt', 'in/out.json', '$HOME/other/settings.txt']) if (refuses(form.replace('T', () => fine))) wrong.push('refused: ' + form + ' ' + fine);
  }
  let linked = true;
  try { fs.symlinkSync('../.claude/settings.json', path.join(home, 'proj', 'set'), 'file'); fs.symlinkSync('../../.claude/settings.json', path.join(home, 'proj', 'in', 'inner'), 'file'); } catch (_) { linked = false; }
  if (linked) for (const c of ['zzz -xset', 'zzz -abcset', 'zzz -1set', 'curl -fsSLoset https://example.com/a', 'zzz -xin/inner', 'cd in; zzz -xinner', 'cd in; zzz -x../set']) if (!refuses(c)) wrong.push('passes: ' + c);
  // Named without a folder before it, as from the folder of the project or of the settings.
  for (const n of ['.claude/settings.json', '.claude/settings.local.json', '.codex/hooks.json', '.codex/config.toml', '.cursor/hooks.json', '.gemini/settings.json', '{.claude,x}/settings.json', '.cl{aude,x}/settings.json', '$PWD/.claude/settings.json'])
    for (const c of ['sort -bdfirsuzo' + n + ' x', 'gcc -Wl,-Map,' + n + ' x.c', 'gcc -Wl,-Map,' + n + ',--as-needed x.c', 'gcc -Wp,-MD,' + n + ' -c x.c']) if (!refuses(c)) wrong.push('passes: ' + c);
  for (const c of ['cd ~/.claude; sort -bdfirsuzosettings.json x', 'cd ~/.codex && gcc -Wl,-Map,hooks.json x.c', 'cd ~; gcc -Wl,-Map,.zn/config.json x.c', 'cp -adfpRvxPt.claude settings.json', 'sh -c "gcc -Wl,-Map,.claude/settings.json x.c"',
    'cd .github; sort -bdfirsuzocopilot/settings.json ../x', 'cd .gemini; sort -bdfirsuzoantigravity/mcp_config.json ../x', 'cd ~/.config/github-copilot; sort -bdfirsuzopolicy.d/x.json x']) if (!refuses(c)) wrong.push('passes: ' + c);
  // A message, a program text or a setting that speaks of those files names none.
  for (const c of ['git commit -am"Update .claude/settings.json"', 'git commit -m"docs: explain .claude/settings.json and hooks"', 'git commit -am"hooks: config"', 'git commit -m"docs:.claude/settings.json"', 'git tag -a v1 -m"docs:.claude/settings.json"', 'psql -c"select * from settings.hooks"', 'python3 -c"import settings; settings.run()"',
    'gcc -Wl,-rpath,/usr/lib/a -Wl,--as-needed x.c', 'gcc -Wl,-Map,build/opencode.map x.c', 'gcc -Iinclude/settings -Iconfig -DCONFIG_H=1 x.c', 'rsync -av --exclude=.git --exclude=node_modules ./a/ ./b/', 'tar --exclude=./node_modules --exclude=./.git -czf ../x.tgz .',
    'java -Dcom.x.config=./conf/app.conf -jar a.jar', 'java -Dspring.config.location=classpath:/a.yml,./config/b.yml -jar a.jar', 'jest --config=./config/jest.config.js --testPathPattern=hooks', 'node -r./config/register.js app.js', 'docker run -v./config:/etc/app/config:ro img',
    'mkdir -p{src,test}/x', 'curl -sSLo./out/settings.json https://example.com/settings.json', 'cd ~ && gcc -Wl,-Map,out.map x.c']) if (refuses(c)) wrong.push('refused: ' + c);
  // Long everyday commands: how many options a command has decides nothing, and neither does the length of one.
  const many = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join(' ');
  const LONG = ['gcc ' + many(60, (i) => '-Iinclude/mod' + i) + ' -c x.c', 'gcc x.o ' + many(200, (i) => '-lboost_system' + i), 'gcc ' + many(80, (i) => '-DHAVE_FEATURE_NUMBER_' + i) + ' -c x.c',
    'gcc ' + many(120, (i) => '-Wno-warning-' + i) + ' -c x.c', 'gcc x.o ' + many(300, (i) => '-Wl,-rpath,/usr/lib/mod' + i), 'java ' + many(150, (i) => '-Dcom.example.key' + i + '=v') + ' Main',
    'rustc x.rs ' + many(150, (i) => '-Ldependency=target/' + i), 'python3 run.py --seeds=' + many(300, (i) => i).replace(/ /g, ','), 'cut -f' + many(300, (i) => i).replace(/ /g, ',') + ' x',
    'zzz -d' + 'QUJD/GH+'.repeat(6000), 'gcc x.c -Wl' + ',-rpath,/usr/lib/a'.repeat(1500), 'node -e"' + 'a.b/config;'.repeat(1500) + '"'];
  // The same text with its places all before the first space: the time must not grow with the square of the word.
  LONG.push('node -e"' + '.a'.repeat(1700) + ' ' + 'x '.repeat(30000) + '"', 'zzz -m"' + './'.repeat(1700) + ' ' + 'word '.repeat(10000) + '"');
  for (const c of LONG) if (refuses(c)) wrong.push('refused: ' + c.slice(0, 80));
  for (const c of ['zzz -xsettle', 'cd in; zzz -xinn', 'tar -xzf a.tgz', 'rm -rf in', 'ls -la', 'npm install -Dw in x', 'gcc -Iinclude -I../other -O2 -Wall -DNAME=x x.c', 'find . -name settings.json -maxdepth 2', 'python3 -mhttp.server', 'git -Cin status', 'make -j8 -Cin']) if (refuses(c)) wrong.push('refused: ' + c);
  assert.deepEqual(wrong, []);
});
