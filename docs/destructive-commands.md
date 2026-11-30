# Destructive commands

zn-gate can refuse a small set of shell commands that wipe a machine or run a download unread. Two of the rules are **on by default** in the agent hooks: `rm_root_home` (a recursive delete of the home folder, the filesystem root or a system folder) and `disk_overwrite` (a write to a disk device). The other four rules (`pipe_to_shell`, `rc_download`, `perm_root`, `fork_bomb`) are **off by default** and you can turn them on. You can also turn the two default rules off.

It is a guardrail against a model's mistake or a bad suggestion, not a sandbox. It reads the text of one command and blocks it only when the command has one of the shapes below.

When a command is blocked, it does not run, and the agent is told why, which rule blocked it (for example `rule: destructive:rm_root_home`) and to ask you to confirm before it runs the command. If you do want it, run it yourself in a terminal.

## Change the settings

For the agent hooks (Claude Code, Codex CLI, Cursor, OpenCode and the others `zn hooks install` supports), set `hooks.blockDestructiveCommands` in `~/.zn/config.json`:

| Setting | Rules applied |
| --- | --- |
| not set | `rm_root_home` and `disk_overwrite` (the default) |
| `true` | all six rules |
| `false` | none: the check is off |
| a list of rule names, for example `["rm_root_home", "pipe_to_shell"]` | exactly those rules |

```json
{"hooks": {"blockDestructiveCommands": false}}
```

The environment variable `ZN_BLOCK_DESTRUCTIVE=1` turns on all six rules. The environment can only add protection, never remove it: `ZN_BLOCK_DESTRUCTIVE=0`, any other value, or no value is ignored and leaves the file (or the default) in charge. An environment variable can be set by a project an agent works in, so turning rules off is only possible from the config file, which the agent's file tools cannot write (they cannot write to `~/.zn`).

When the check applies, the hooks use it on the shell tools (Bash, PowerShell and monitors).

In your own code, call the function directly. Calling it is the opt-in: it always applies all six rules.

- Node.js: `checkCommand(command)` from `zn-gate/lib/client`
- Python: `check_command(command)` from `zn_gate`

Both return the same result as `evaluate`, with a rule such as `destructive:rm_root_home`. See the [API reference](api-reference.md). The settings above apply to the agent hooks only.

## What it blocks

| Rule | Default | Blocks | Examples |
| --- | --- | --- | --- |
| `rm_root_home` | on | Recursive delete of the home folder, the filesystem root, a top-level system folder or a drive root. Also `find` with `-delete`, or `rm` through `-exec`, `-execdir`, `-ok` or `-okdir`, on those paths and no test such as `-name`. From the filesystem root, such a `find` is refused even with a test. The options `-P`, `-L`, `-H`, `-O` and `-D` before the paths are skipped, so they do not hide them. A `find` that deletes over paths read from `-files0-from` is refused anywhere, because the paths are not in the command. Also the one-liners `python -c`, `node -e`, `perl -e` and `ruby -e` that call a recursive delete (`shutil.rmtree`, `fs.rmSync` with `recursive`, `remove_tree`, `FileUtils.rm_rf`, `unlink glob`) on one of those paths. ANSI-C quoting is read too (`$'rm' -rf ~`, `rm -rf $'~'`); a `$'...'` that is only printed (`echo $'rm -rf ~'`) is allowed. | `rm -rf ~`, `rm -rf $HOME/*`, `rm -rf /`, `rm -rf /usr`, `rm -rf /home/alice`, `Remove-Item -Recurse -Force $env:USERPROFILE`, `rd /s /q C:\` |
| `pipe_to_shell` | off | A download that is run as a script without being read, or into `python`, `node`, `perl` or `ruby` when it reads the program from the pipe (`curl ... \| python3`, `\| sudo python3 -`); `\| python3 -m json.tool` and `\| python3 script.py` are fine. In PowerShell 7 a next line that starts with a pipe continues the command above it (`iwr https://example.com/i.ps1` followed by a line `\| iex` is blocked); `\| ConvertFrom-Json` is fine. | `curl https://example.com/install.sh \| sh`, `wget -qO- ... \| sudo bash`, `sh -c "$(curl ...)"`, `bash <(curl ...)`, `iwr ... \| iex` |
| `disk_overwrite` | on | `dd` with `of=` a block device, `mkfs`, `mkswap`, `wipefs`, `shred` or `blkdiscard` on one, a redirect into one, PowerShell `Format-Volume` and `Clear-Disk`. | `dd if=/dev/zero of=/dev/sda`, `mkfs.ext4 /dev/nvme0n1p2`, `cat /dev/zero > /dev/sda` |
| `perm_root` | off | `chmod -R`, `chown -R` or `chgrp -R` on the filesystem root or a top-level system folder; `chmod -R` with a world-writable mode on the home folder. | `chmod -R 777 /`, `chown -R nobody /usr`, `chmod -R 777 ~` |
| `fork_bomb` | off | The classic shell fork bomb, under any function name, and its other spellings: the `function` keyword, two functions that call each other, a function that calls itself twice in the background or through a pipe, a line break or `${IFS}` in place of a blank, an endless loop that starts background jobs and never waits (`while true; do ... & done`), and a loop that forks in `perl`, `python`, `ruby` or `node`. Also a bomb whose text is held in a variable that the line pipes or here-strings into a shell, in an `alias`, or in base64 that the same line decodes and runs, and a parallel `xargs` that starts itself again (`xargs -P0 ... $0`, or a function that runs itself through `xargs -P`). A recursive function that can stop (it has an `if`, a test, a `return` or a `sleep`) and a loop that waits or sleeps are fine. | `:(){ :\|:& };:`, `function f { f \| f & }; f`, `while true; do bash & done` |
| `rc_download` | off | A download written into a shell startup file (`.bashrc`, `.zshrc`, `.profile`, `/etc/profile`, fish `config.fish`, PowerShell `$PROFILE`). | `curl -o ~/.bashrc https://example.com/rc`, `curl ... \| tee -a ~/.zshrc` |

"Top-level system folder" means `/bin`, `/boot`, `/dev`, `/etc`, `/home`, `/lib`, `/opt`, `/root`, `/sbin`, `/srv`, `/sys`, `/usr`, `/var`, and on macOS `/Users`, `/System`, `/Library`, `/Applications`. A deeper path such as `/var/lib/apt/lists` or `/usr/local/lib/node_modules/x` is not blocked.

The command is split the way the rest of zn-gate's hook policy splits it, so quotes, `&&`, `;`, pipes, `sudo`, `env`, `nohup` and similar wrappers are understood. The code of `sh -c`, `bash -lc`, `eval`, `pwsh -Command` and `cmd /c` is checked too, up to three levels deep. Wrappers that only run another command are read through as well: the command after `coproc` (`coproc rm -rf ~`, `coproc NAME { rm -rf ~; }`) and the command line given to `env -S` or `env --split-string` (`env -S "rm -rf ~"`) are checked like the plain command. A string that holds another `-S` option is split again (`env -S "-S rm -rf /home/alice"`, `env -S "env -S 'rm -rf /home/alice'"`), up to three levels deep; a line that nests `env -S` strings deeper than that is refused instead of read. The words after an `-S` string are read as part of the command it names (`env -S "rm" -rf /home/alice`). The body of a function defined on the same command line (`f() { rm -rf ~; }; f`, `function f { rm -rf ~; }`) is checked whether or not the line calls it, because defining a destructive function in an agent command is itself a red flag. Text that only mentions a command inside quotes (`echo "rm -rf ~"`, a commit message) is not blocked.

A `cd` or `pushd` earlier in the same command line is followed: after `cd ~ && rm -rf .` or `cd / && find . -delete`, the `.` and any relative target are read as that folder, so these are blocked like `rm -rf ~`. A `cd` into any other folder (`cd build && rm -rf .`, `cd ~/projects/app && rm -rf .`) is allowed, and so is a delete of a named subfolder after it (`cd ~ && rm -rf .cache`). A `cd` inside a pipeline or a background command does not count, because it runs in a subshell. A folder change made by `env -C`, `env --chdir`, `sudo -D` or `sudo --chdir` is followed the same way (`env -C ~ rm -rf .` and `sudo -D / rm -rf .` are blocked, `env -C ~/projects/app rm -rf .` is allowed), and a nested shell (`sh -c`, `bash -lc`, `eval`) starts in the folder the command line has reached, so `cd ~/projects && sh -c "cd .. && rm -rf ."` is blocked like the same command without `sh -c`.

Programs that only run another command are read through as well: `watch`, `parallel ... ::: ARGS`, `script -c`, `trap 'CMD' SIGNAL`, `at` and `batch` with the job on a here-string or from `echo`, and `sh -c` with its positional arguments and the `VAR=value` words in front of it filled in (`sh -c 'rm -rf "$1"' _ ~`, `env X=rm sh -c '$X -rf ~'`). The strings an interpreter's `system()`, `os.system()`, `subprocess.run()` or `execSync()` call is given are read as commands, a program name written with a glob (`/bin/r* -rf ~`) is read as each program it can stand for, and `$(which curl)`, `$SHELL` and `${S:-sh}` in the place of a program name are read as that program.

More ways to hand a command to another program are read too. `xargs` runs its command with the words `echo` or `printf` pipes into it, or a here-string, added to it (or in place of its replace string): `echo ~ | xargs rm -rf`, `printf '%s\0' ~ | xargs -0 rm -rf` and `xargs -I{} rm -rf {} <<< /etc` are blocked, `echo ./build | xargs rm -rf` is allowed. The text `echo` or `printf` writes into a shell (`echo "rm -rf ~" | sh`, `sh <<< "rm -rf ~"`) is read as commands. `ssh` reads the command after the host as a command of its own, as the remote shell would (`ssh host 'rm -rf ~'`, `ssh -p 22 host sudo rm -rf /etc`, `ssh host <<< "rm -rf ~"`); it starts from the remote folder, so a `cd` earlier on the line does not carry over. A name given on the same line by `alias NAME='...'` or `hash -p PATH NAME` is replaced by what it stands for where a later command starts with it (`alias x='rm -rf'; x ~`, `hash -p /bin/rm x; x -rf ~`); a name used more than 64 times on one line is refused. Base64 text that is decoded and run on the same line is read as the command it holds (`echo BLOB | base64 -d | sh`, `eval "$(echo BLOB | base64 -d)"`, `bash <(echo BLOB | base64 -d)`); decoding without running (`echo BLOB | base64 -d > file`) is allowed. A value the line makes with `echo` or `printf` on literal words (`X=$(echo rm); $X -rf ~`, `D=$(echo ~); rm -rf $D`) is those words. A blank inside `${...}` does not split the word (`rm -rf ${R: 1}`).

A command that follows a shell keyword is read like any other: inside `{ ...; }`, after `then`, `do`, `else`, `elif`, `if`, `while`, `until` and `!`, and inside backticks. `{ rm -rf ~; }`, `if true; then rm -rf ~; fi`, `while true; do rm -rf ~; done`, `! rm -rf ~` and ``echo `rm -rf ~` `` are blocked like `rm -rf ~`; the same commands on a project folder (`if true; then rm -rf ./build; fi`) are allowed.

A target can be written with an expansion. When the line assigns the variable (`R=/xx; rm -rf ${R//xx/usr}`), the operators `:-`, `:=`, `:+`, `:offset:length`, `#`, `##`, `%`, `%%`, `/`, `//`, `^` and `,` are applied to its value before the target is read. A variable the line does not assign is read as its default (`rm -rf ${UNSET:-/}`) or as empty where it sits inside a word (`rm -rf /e${UNSET}tc` is `/etc`; the same goes for `$((...))`), and for `HOME` and `USERPROFILE` a default or an operator may still leave the home folder itself (`rm -rf ${HOME:-/tmp}`). `~root` and `~name` are the home folders of those users, and `$PWD`, `$(pwd)` and `~+` are the folder the line has reached (after `cd ~`, `rm -rf "$PWD"` is blocked). A variable that stands alone or at the edge of a path (`rm -rf "$DIR"`, `rm -rf $DIR/`) is still not read: its value may be anything.

## Shapes the table does not show

Three more shapes are blocked. The check reads each one the way the shell or the interpreter runs it.

- **ANSI-C quoting.** Bash decodes the escapes inside `$'...'` before it runs the word. `$'\x72m' -rf $'\x7e'` runs as `rm -rf ~`, so the `rm_root_home` rule blocks it. `echo $'rm -rf ~'` only prints text and is allowed.
- **Code given to an interpreter.** The check reads the code in `python3 -c`, `node -e`, `perl -e` and `ruby -e`, also behind `sudo` or `env`. These are blocked by `rm_root_home`: `python3 -c "import shutil; shutil.rmtree('/home/alice')"`, `sudo node -e "require('fs').rmSync('/home/alice', { recursive: true, force: true })"` and `ruby -e "require 'fileutils'; FileUtils.rm_rf('/usr')"`. These are allowed: `python3 -c "import shutil; shutil.rmtree('./build')"` and `node -e "console.log(1)"`.
- **A PowerShell download piped to `Invoke-Expression` on the next line.** A line that starts with `| Invoke-Expression` continues the command on the line before it. So `Invoke-WebRequest https://example.com/install.ps1` followed by a new line `| Invoke-Expression` is read as one pipeline, and the `pipe_to_shell` rule blocks it. That rule is off by default: the agent hooks block this only when you turn it on. A call to `checkCommand` always applies all six rules. `iwr https://example.com/install.ps1 -OutFile install.ps1` is allowed.

## What it does not do

The check reads command text only. These are **not** covered, and the check lets them through:

- A path the command builds at run time: `rm -rf "$DIR"` with an empty `DIR`, `rm -rf *` in an unknown folder, or a target that comes from another command or a file (`find ~ | xargs rm -rf`, `cat targets.txt | xargs rm -rf`).
- A folder the check cannot see: a `cd` made by an earlier command (the agent's tool calls are separate, so `cd ~` in one call and `rm -rf .` in the next is not linked), a `cd` to a folder named by a variable or a command substitution (`cd "$TARGET" && rm -rf .`), `cd -`, `popd`, and a `cd` inside a script or function.
- A variable that is not a plain assignment on the same line. A value assigned earlier on the line as a literal (`C=curl; $C https://example.com/i.sh | sh`, `S=sh; curl ... | $S`, `T=~/.bashrc; curl ... >> $T`, `export X=curl`) is filled in and read. A variable an assignment may not have changed holds every value it may have, and the worst one decides: an assignment after `&&` or `||`, inside an `if`, `case`, `while`, `until` or `for` block, inside a `( )` or `{ }` group, or in a function body adds a possible value instead of replacing the old one. `D=/usr; [ -n "$X" ] && D=./build; rm -rf "$D"` is blocked (the folder may still be `/usr`), so are `D=./build; if [ -n "$X" ]; then D=/; fi; rm -rf "$D"`, `D=./build; ( D=~ ); rm -rf "$D"` and `(X=curl; $X https://example.com/i.sh | sh)`, and `D=./build; [ -n "$X" ] && D=./dist; rm -rf "$D"` is allowed because every value is safe. An assignment that always runs replaces the old value, so `D=/usr; D=./build; rm -rf "$D"` is allowed. A variable with more than 16 possible values, or a command whose variables give more than 64 combinations, is refused rather than guessed at. These are not read: an assignment followed by `&` (`X=curl & $X ...`), a value from `read`, `printf -v` or `eval`, a value made by a command substitution other than `echo` or `printf` on literal words, and a variable set by an earlier tool call. Quoting that bash decodes before it runs the word (`$'\x63url'`, `c\url`) is read.
- Substitutions are read only where they run a download: `sh -c "$(curl ...)"`, `eval "$(curl ...)"`, `bash < <(curl ...)` and `sh <<< "$(curl ...)"` are blocked (the downloader may be written `\curl`, `c\url`, `/usr/bin/curl` or `env curl`), but the output of a command that is not a downloader is not followed (`sh -c "$(some-tool)"`), and neither is a script file run with the download on its input (`bash script.sh <<< "$(curl ...)"`).
- A script saved first and run later (`curl -o x.sh ... && sh x.sh`), or a download piped into an interpreter that is given a script file (`curl ... | python3 script.py`, which only reads the download as data).
- Other tools (`rsync --delete`, `git clean`), code in a file or built at run time (a script the agent wrote, `python3 -c "shutil.rmtree(path)"` with a variable), and paths below the top level (`rm -rf /usr/local`).
- Commands that run inside a container (`docker run ... rm -rf /`, `docker exec`, `kubectl exec`).
- Script files are not read: `bash script.sh`, `sh clean.sh` and `ssh host bash script.sh` are allowed whatever the file holds, and so is text read from a file or from a variable the line does not set (`B=$(cat bomb.txt); eval "$B"`, `echo $PAYLOAD | base64 -d | sh`). `ssh` is read only when it is the program that runs the remote command: a command given through `sshpass` or another wrapper that is not on the list above is not.
- Some other ways to run a command indirectly are not read (an `alias` used on a later line, an `xargs` whose input comes from another command, a fork bomb in a spelling the fork rules above do not name).
- Anything an agent does by writing a file and then running it.
- A change of folder the check cannot see on the line: a `cd` made in an earlier tool call, a folder held in a variable, `cd -` and `popd`. A relative target such as `.` is then judged without knowing the folder.

Commands after `{`, `then`, `else`, `do` and `!`, and commands inside backticks, are read the same way as any other command. A change of folder on the same line is followed: after `cd`, `env -C`, `env --chdir` or `sudo -D`, a recursive delete of `.` is judged against the folder they name, also inside `sh -c "..."`.

For those, use a sandbox, a container or your agent's own permission prompts. This check adds a cheap last barrier for the most common catastrophic mistakes.

Untrusted code should run in a sandbox, such as a container or a virtual machine, not on your own machine. This check does not contain code that you do not trust.

## How well it works

The test corpus has about 1,400 ordinary developer commands (builds, git, package managers, containers, `rm -rf node_modules dist build target .venv`, `curl -o`, `curl | jq`, edits to `.bashrc`, and many that sit close to the blocked shapes) and about 1,300 commands with the blocked shapes, written from templates with varied flags, targets and fictitious hosts. On that corpus there are no false positives and no misses. The corpus is written by the same people who wrote the rules, so read it as a regression test, not as an error rate on all real commands. Run `node bench/destructive_policy.js` in the repository to see the numbers, and `--docs` to also check the shell lines of the repository's documentation.

Cost: about 5 microseconds per command for the check itself, and a few microseconds more for a hook decision, which takes about 160 microseconds without it. The check code is loaded the first time a shell command is checked, and not at all when you turn the check off.

## How to read a blocked-command message

A block tells you two things: the command did not run, and which rule matched. Use the rule name to find the matching row in [What it blocks](#what-it-blocks). The rule name appears with a `destructive:` prefix, for example `destructive:rm_root_home`.

- `destructive:rm_root_home` for `rm -rf ~`: a recursive delete of the home folder. It is on by default.
- `destructive:disk_overwrite` for `dd if=/dev/zero of=/dev/sda`: a write to a disk device. It is on by default.
- `destructive:pipe_to_shell` for `curl https://example.com/install.sh | sh`: a download run without being read. It is only active if you turned it on.

If the command was what you meant, the agent will ask you to confirm; run it yourself in a terminal. If the command was a mistake, tell the agent what you actually want. If a rule blocks work you do often, see [Change the settings](#change-the-settings). For commands the check does not cover, see [What it does not do](#what-it-does-not-do).

## If it blocks a command you want

Run the command yourself in a terminal. The check applies to agents only. If a rule gets in your way often, turn that rule (or the whole check) off with the settings above.

## Next steps

- [API reference](api-reference.md): call the command check (`checkCommand`, `check_command`) from your own code.
- [Troubleshooting](troubleshooting.md): find fixes when a block or a hook does not behave as you expect.

## Related pages

- [A command that wipes or damages the machine](troubleshooting.md#a-command-that-wipes-or-damages-the-machine): what the block message says, what each rule means and what to do.
- [Change the settings](#change-the-settings): turn one rule, a list of rules or the whole check on or off in `~/.zn/config.json`. There is no per-command allow list: a rule that blocks your work is turned off here.
- [If it blocks a command you want](#if-it-blocks-a-command-you-want): run the command yourself in your own terminal, where the agent hooks do not apply.
- [Troubleshooting](troubleshooting.md): the other messages zn-gate prints, and how to fix them.
