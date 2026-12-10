'use strict';
/**
 * `zn-gate completion <shell>`: prints a tab-completion script and writes nothing.
 *
 * The scripts are built from the general help text (`zn-gate --help`), which is
 * the one list of commands, subcommands and flags, so they cannot drift from it:
 * a command or flag added to the help shows up in the next script by itself.
 * Static completion only: commands, subcommands, flags, and the agent names
 * for `hooks install|uninstall` and `hook`.
 */

const SHELLS = ['bash', 'zsh', 'fish', 'powershell'];
const PROGRAMS = ['zn-gate', 'zn'];

const FLAG_RE = /(?<![\w-])--?[A-Za-z][A-Za-z0-9-]*/g;
const WORD_RE = /^[a-z][a-z-]*$/;

function addTo(map, key, values) {
  if (!map.has(key)) map.set(key, new Set());
  for (const v of values) map.get(key).add(v);
}

/** Reads commands, subcommands and flags out of the text printed by `zn-gate --help`. */
function parseHelp(text) {
  const commands = new Map(); // name -> { subs: Set, flags: Set }
  const globalFlags = new Set();
  let kind = null; // 'commands' | 'options' | null
  let optionsOf = null; // command an OPTIONS section belongs to, null = every command
  let current = [];

  const ensure = (name) => {
    if (!commands.has(name)) commands.set(name, { subs: new Set(), flags: new Set() });
    return commands.get(name);
  };

  for (const line of String(text).split('\n')) {
    const heading = /^([A-Z][A-Za-z -]*?)(?: \(.*\))?:\s*$/.exec(line);
    if (heading && !line.startsWith(' ')) {
      const name = heading[1].trim();
      current = [];
      if (/OPTIONS$/.test(name)) {
        kind = 'options';
        const first = name.split(' ')[0];
        optionsOf = name === 'OPTIONS' ? null : first.toLowerCase();
      } else if (name === 'USAGE' || name === 'EXAMPLES') {
        kind = null;
      } else {
        kind = 'commands';
      }
      continue;
    }
    if (kind === null || !line.startsWith('  ')) continue;

    if (kind === 'options') {
      const m = /^ {2}((?:-{1,2}[A-Za-z][\w-]*(?:, )?)+)/.exec(line);
      if (!m) continue;
      const flags = m[1].match(FLAG_RE) || [];
      if (optionsOf === null) flags.forEach((f) => globalFlags.add(f));
      else addTo(commands, optionsOf, []), flags.forEach((f) => ensure(optionsOf).flags.add(f));
      continue;
    }

    if (line[2] !== ' ') {
      // A command line: names, aliases and the first usage words, then the description.
      const field = line.slice(2).split(/ {2,}/)[0];
      current = [];
      for (const alt of field.split(', ')) {
        const words = [];
        for (const tok of alt.split(' ')) {
          if (!WORD_RE.test(tok)) break;
          words.push(tok);
        }
        const flags = alt.match(FLAG_RE) || [];
        if (words.length === 0) {
          // An alias that is only a flag, like -V next to "version".
          if (current.length) flags.forEach((f) => ensure(current[0]).flags.add(f));
          continue;
        }
        const cmd = ensure(words[0]);
        if (words.length > 1) cmd.subs.add(words[1]);
        flags.forEach((f) => cmd.flags.add(f));
        current.push(words[0]);
      }
    }
    // Flags named in the text of the command (also on its continuation lines).
    for (const f of line.match(FLAG_RE) || []) {
      if (f === '--version') continue; // named in the text of check (agent --version), not an option of it
      for (const c of current) ensure(c).flags.add(f);
    }
    const also = /\(also: ([a-z-]+)\)/.exec(line);
    if (also) ensure(also[1]);
  }
  // A flag spelled "--" only (run -- <command>) is not a completion.
  return { commands, globalFlags };
}

function buildSpec(helpText, agents) {
  const parsed = parseHelp(helpText);
  const cmds = new Map();
  for (const [name, v] of parsed.commands) cmds.set(name, { subs: [...v.subs].sort(), flags: [...v.flags].sort() });
  cmds.set('completion', { subs: SHELLS.slice(), flags: [] });
  return {
    cmds,
    names: [...cmds.keys()].sort(),
    globalFlags: [...parsed.globalFlags].sort(),
    agents: agents.slice(),
    // Where agent names are completed: the word after `hook`, and after `hooks install|uninstall`.
    agentSecond: ['hook'],
    agentThird: { hooks: ['install', 'uninstall'] },
  };
}

const list = (a) => a.join(' ');
const withGlobal = (spec, c) => [...new Set([...c.flags, ...spec.globalFlags])];

function bash(spec) {
  const L = ['# bash completion for zn-gate and zn', '# add to ~/.bashrc:  source <(zn-gate completion bash)', '_zn_gate_complete() {',
    '  local cur cmd words',
    '  cur="${COMP_WORDS[COMP_CWORD]}"',
    '  cmd="${COMP_WORDS[1]}"',
    '  words=""',
    '  if [ "$COMP_CWORD" -le 1 ]; then',
    '    words="' + list([...spec.names, ...spec.globalFlags]) + '"',
    '  else',
    '    case "$cmd" in'];
  for (const [name, c] of [...spec.cmds].sort()) {
    const flags = list(withGlobal(spec, c));
    L.push('      ' + name + ')');
    const third = spec.agentThird[name];
    if (c.subs.length || spec.agentSecond.includes(name) || third) {
      L.push('        if [ "$COMP_CWORD" -eq 2 ]; then');
      L.push('          words="' + (spec.agentSecond.includes(name) ? list(spec.agents) + ' ' : '') + list(c.subs) + ' ' + flags + '"');
      if (third) {
        L.push('        elif [ "$COMP_CWORD" -eq 3 ] && { ' + third.map((s) => '[ "${COMP_WORDS[2]}" = "' + s + '" ]').join(' || ') + '; }; then');
        L.push('          words="' + list(spec.agents) + ' ' + flags + '"');
      }
      L.push('        else');
      L.push('          words="' + flags + '"');
      L.push('        fi');
    } else {
      L.push('        words="' + flags + '"');
    }
    L.push('        ;;');
  }
  L.push('      *)', '        words="' + list(spec.globalFlags) + '"', '        ;;', '    esac', '  fi',
    '  COMPREPLY=( $(compgen -W "$words" -- "$cur") )', '}', 'complete -F _zn_gate_complete ' + PROGRAMS.join(' '), '');
  return L.join('\n');
}

function zsh(spec) {
  const L = ['#compdef ' + PROGRAMS.join(' '), '# zsh completion for zn-gate and zn',
    '# save it as _zn_gate in a folder on your fpath, for example:',
    '#   zn-gate completion zsh > "${fpath[1]}/_zn_gate"',
    '_zn_gate() {',
    '  local -a words_to_add',
    '  if (( CURRENT <= 2 )); then',
    '    words_to_add=(' + list([...spec.names, ...spec.globalFlags]) + ')',
    '  else',
    '    case "${words[2]}" in'];
  for (const [name, c] of [...spec.cmds].sort()) {
    const flags = list(withGlobal(spec, c));
    L.push('      ' + name + ')');
    const third = spec.agentThird[name];
    if (c.subs.length || spec.agentSecond.includes(name) || third) {
      L.push('        if (( CURRENT == 3 )); then');
      L.push('          words_to_add=(' + (spec.agentSecond.includes(name) ? list(spec.agents) + ' ' : '') + list(c.subs) + ' ' + flags + ')');
      if (third) {
        L.push('        elif (( CURRENT == 4 )) && [[ ' + third.map((s) => '"${words[3]}" == "' + s + '"').join(' || ') + ' ]]; then');
        L.push('          words_to_add=(' + list(spec.agents) + ' ' + flags + ')');
      }
      L.push('        else');
      L.push('          words_to_add=(' + flags + ')');
      L.push('        fi');
    } else {
      L.push('        words_to_add=(' + flags + ')');
    }
    L.push('        ;;');
  }
  L.push('      *)', '        words_to_add=(' + list(spec.globalFlags) + ')', '        ;;', '    esac', '  fi',
    '  compadd -- $words_to_add', '}',
    'if [ "$funcstack[1]" = "_zn_gate" ]; then', '  _zn_gate "$@"', 'else', '  compdef _zn_gate ' + PROGRAMS.join(' '), 'fi', '');
  return L.join('\n');
}

function fishFlag(f) {
  return f.startsWith('--') ? '-l ' + f.slice(2) : '-s ' + f.slice(1);
}

function fish(spec) {
  const L = ['# fish completion for zn-gate and zn',
    '# install:  zn-gate completion fish > ~/.config/fish/completions/zn-gate.fish'];
  for (const p of PROGRAMS) {
    L.push('complete -c ' + p + ' -f');
    for (const n of spec.names) L.push('complete -c ' + p + " -n '__fish_use_subcommand' -a " + n);
    for (const f of spec.globalFlags) L.push('complete -c ' + p + ' ' + fishFlag(f));
    for (const [name, c] of [...spec.cmds].sort()) {
      const seen = "__fish_seen_subcommand_from " + name;
      if (c.subs.length) {
        L.push('complete -c ' + p + " -n '" + seen + "; and not __fish_seen_subcommand_from " + list(c.subs) + "' -a '" + list(c.subs) + "'");
      }
      for (const f of c.flags) L.push('complete -c ' + p + " -n '" + seen + "' " + fishFlag(f));
      if (spec.agentSecond.includes(name)) L.push('complete -c ' + p + " -n '" + seen + "' -a '" + list(spec.agents) + "'");
      if (spec.agentThird[name]) {
        L.push('complete -c ' + p + " -n '" + seen + '; and __fish_seen_subcommand_from ' + list(spec.agentThird[name]) + "' -a '" + list(spec.agents) + "'");
      }
    }
  }
  L.push('');
  return L.join('\n');
}

function powershell(spec) {
  const q = (a) => '@(' + a.map((x) => "'" + x + "'").join(', ') + ')';
  const L = ['# PowerShell completion for zn-gate and zn', '# add to $PROFILE:  zn-gate completion powershell | Out-String | Invoke-Expression',
    "Register-ArgumentCompleter -Native -CommandName " + PROGRAMS.map((p) => "'" + p + "'").join(', ') + ' -ScriptBlock {',
    '  param($wordToComplete, $commandAst, $cursorPosition)',
    '  $words = @($commandAst.CommandElements | ForEach-Object { $_.ToString() })',
    '  $pos = $words.Count',
    "  if ($wordToComplete -ne '') { $pos = $words.Count - 1 }",
    '  $names = ' + q(spec.names),
    '  $globalFlags = ' + q(spec.globalFlags),
    '  $agents = ' + q(spec.agents),
    '  $subs = @{',
    ...[...spec.cmds].sort().filter(([, c]) => c.subs.length).map(([n, c]) => "    '" + n + "' = " + q(c.subs)),
    '  }',
    '  $flags = @{',
    ...[...spec.cmds].sort().map(([n, c]) => "    '" + n + "' = " + q(withGlobal(spec, c))),
    '  }',
    '  $agentSecond = ' + q(spec.agentSecond),
    "  $agentThird = @{ " + Object.entries(spec.agentThird).map(([k, v]) => "'" + k + "' = " + q(v)).join('; ') + ' }',
    '  $out = @()',
    '  if ($pos -le 1) {',
    '    $out = $names + $globalFlags',
    '  } else {',
    '    $cmd = $words[1]',
    '    if ($flags.ContainsKey($cmd)) { $own = $flags[$cmd] } else { $own = $globalFlags }',
    '    if ($pos -eq 2) {',
    '      if ($agentSecond -contains $cmd) { $out += $agents }',
    '      if ($subs.ContainsKey($cmd)) { $out += $subs[$cmd] }',
    '    } elseif ($pos -eq 3 -and $agentThird.ContainsKey($cmd) -and ($agentThird[$cmd] -contains $words[2])) {',
    '      $out += $agents',
    '    }',
    '    $out += $own',
    '  }',
    '  $out | Where-Object { $_ -like "$wordToComplete*" } | Sort-Object -Unique | ForEach-Object {',
    "    [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)",
    '  }',
    '}', ''];
  return L.join('\n');
}

const GENERATORS = { bash, zsh, fish, powershell };

function generate(shell, helpText, agents) {
  return GENERATORS[shell](buildSpec(helpText, agents));
}

const CHOICES = 'bash, zsh, fish, powershell';

/** Runs the command. Returns the exit code: 0, or 2 for a usage error. */
function runCompletion(args, helpText, agents) {
  if (args.length === 1 && (args[0] === '-h' || args[0] === '--help')) {
    process.stdout.write('usage: zn-gate completion <' + SHELLS.join('|') + '>\n' +
      'Prints a tab-completion script to the screen. It writes no file and changes nothing.\n' +
      'bash:        source <(zn-gate completion bash)   (add it to ~/.bashrc)\n' +
      'zsh:         zn-gate completion zsh > a file named _zn_gate in a folder on your fpath\n' +
      'fish:        zn-gate completion fish > ~/.config/fish/completions/zn-gate.fish\n' +
      'powershell:  zn-gate completion powershell | Out-String | Invoke-Expression   (add it to $PROFILE)\n');
    return 0;
  }
  if (args.length === 0) {
    process.stderr.write('zn-gate completion: name a shell. Choose one of: ' + CHOICES + '\n');
    return 2;
  }
  if (args.length > 1 || !SHELLS.includes(args[0])) {
    const shown = String(args[0]).slice(0, 40).replace(/[^\x20-\x7e]/g, '?');
    process.stderr.write('zn-gate completion: unknown shell ' + shown + '. Choose one of: ' + CHOICES + '\n');
    return 2;
  }
  process.stdout.write(generate(args[0], helpText, agents));
  return 0;
}

module.exports = { SHELLS, parseHelp, buildSpec, generate, runCompletion };
