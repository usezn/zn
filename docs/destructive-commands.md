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
| `disk_overwrite` | on | `dd` with `of=` a block device, `mkfs`, `mkswap`, `wipefs`, `shred` or `blkdiscard` on one, a redirect, `tee` or `cp` into one, a partition editor that changes one (`sgdisk`, `parted`, `fdisk`, `sfdisk`, `gdisk`), `cryptsetup luksFormat` or `erase`, `nvme format` or `sanitize`, `diskutil eraseDisk`, PowerShell `Format-Volume` and `Clear-Disk`. A block device is also named by its stable path (`/dev/disk/by-id/...`, `by-uuid`, `by-label`, `by-path`). Listing forms (`fdisk -l`, `parted /dev/sda print`, `sgdisk -p`, `cryptsetup luksDump`, `nvme list`, `diskutil list`) and a plain image file are allowed. | `dd if=/dev/zero of=/dev/sda`, `mkfs.ext4 /dev/nvme0n1p2`, `cat /dev/zero > /dev/sda`, `sgdisk --zap-all /dev/sda`, `cp image.bin /dev/disk/by-id/ata-EXAMPLE` |
| `perm_root` | off | `chmod -R`, `chown -R`, `chgrp -R`, `setfacl -R` or `chattr -R` on the filesystem root or a top-level system folder; `chmod -R` with a world-writable mode on the home folder. The same changes made by `find ... -exec` (`find / -exec chmod 777 {} +`), and `icacls` or `takeown` over a drive root or a system folder. | `chmod -R 777 /`, `chown -R nobody /usr`, `chmod -R 777 ~`, `find / -exec chmod 777 {} +`, `icacls C:\ /grant Everyone:F /T` |
| `fork_bomb` | off | The classic shell fork bomb, under any function name. | `:(){ :\|:& };:` |
| `rc_download` | off | A download written into a shell startup file (`.bashrc`, `.zshrc`, `.zshenv`, `.bash_login`, `.bash_logout`, `.profile`, `.xprofile`, `/etc/profile`, fish `config.fish` and `conf.d`, an autostart `.desktop` file, a PowerShell profile such as `$PROFILE` or `Microsoft.VSCode_profile.ps1`). | `curl -o ~/.bashrc https://example.com/rc`, `curl ... \| tee -a ~/.zshrc` |

"Top-level system folder" means `/bin`, `/boot`, `/dev`, `/etc`, `/home`, `/lib`, `/opt`, `/root`, `/sbin`, `/srv`, `/sys`, `/usr`, `/var`, and on macOS `/Users`, `/System`, `/Library`, `/Applications`. A deeper path such as `/var/lib/apt/lists` or `/usr/local/lib/node_modules/x` is not blocked.

The command is split the way the rest of zn-gate's hook policy splits it, so quotes, `&&`, `;`, pipes, `sudo`, `env`, `nohup` and similar wrappers are understood. The code of `sh -c`, `bash -lc`, `eval`, `pwsh -Command` and `cmd /c` is checked too, up to three levels deep. Wrappers that only run another command are read through as well: the command after `coproc` (`coproc rm -rf ~`, `coproc NAME { rm -rf ~; }`) and the command line given to `env -S` or `env --split-string` (`env -S "rm -rf ~"`) are checked like the plain command. A string that holds another `-S` option is split again (`env -S "-S rm -rf /home/alice"`, `env -S "env -S 'rm -rf /home/alice'"`), up to three levels deep; a line that nests `env -S` strings deeper than that is refused instead of read. The words after an `-S` string are read as part of the command it names (`env -S "rm" -rf /home/alice`). The body of a function defined on the same command line (`f() { rm -rf ~; }; f`, `function f { rm -rf ~; }`) is checked whether or not the line calls it, because defining a destructive function in an agent command is itself a red flag. Text that only mentions a command inside quotes (`echo "rm -rf ~"`, a commit message) is not blocked.

A `cd` or `pushd` earlier in the same command line is followed: after `cd ~ && rm -rf .` or `cd / && find . -delete`, the `.` and any relative target are read as that folder, so these are blocked like `rm -rf ~`. A `cd` into any other folder (`cd build && rm -rf .`, `cd ~/projects/app && rm -rf .`) is allowed, and so is a delete of a named subfolder after it (`cd ~ && rm -rf .cache`). A `cd` inside a pipeline or a background command does not count, because it runs in a subshell. A folder change made by `env -C`, `env --chdir`, `sudo -D` or `sudo --chdir` is followed the same way (`env -C ~ rm -rf .` and `sudo -D / rm -rf .` are blocked, `env -C ~/projects/app rm -rf .` is allowed), and a nested shell (`sh -c`, `bash -lc`, `eval`) starts in the folder the command line has reached, so `cd ~/projects && sh -c "cd .. && rm -rf ."` is blocked like the same command without `sh -c`.

A command that follows a shell keyword is read like any other: inside `{ ...; }`, after `then`, `do`, `else`, `elif`, `if`, `while`, `until` and `!`, and inside backticks. `{ rm -rf ~; }`, `if true; then rm -rf ~; fi`, `while true; do rm -rf ~; done`, `! rm -rf ~` and ``echo `rm -rf ~` `` are blocked like `rm -rf ~`; the same commands on a project folder (`if true; then rm -rf ./build; fi`) are allowed.

## Shapes the table does not show

More shapes are blocked. The check reads each one the way the shell or the interpreter runs it.

- **ANSI-C quoting.** Bash decodes the escapes inside `$'...'` before it runs the word. `$'\x72m' -rf $'\x7e'` runs as `rm -rf ~`, so the `rm_root_home` rule blocks it. `echo $'rm -rf ~'` only prints text and is allowed.
- **Code given to an interpreter.** The check reads the code in `python3 -c`, `node -e`, `perl -e` and `ruby -e`, also behind `sudo` or `env`. These are blocked by `rm_root_home`: `python3 -c "import shutil; shutil.rmtree('/home/alice')"`, `sudo node -e "require('fs').rmSync('/home/alice', { recursive: true, force: true })"` and `ruby -e "require 'fileutils'; FileUtils.rm_rf('/usr')"`. These are allowed: `python3 -c "import shutil; shutil.rmtree('./build')"` and `node -e "console.log(1)"`. Any amount of whitespace around the path is read, and so is a `path=` keyword argument after other keyword arguments; a path literal too long to read (over 8,192 characters) is refused.
- **A PowerShell download piped to `Invoke-Expression` on the next line.** A line that starts with `| Invoke-Expression` continues the command on the line before it. So `Invoke-WebRequest https://example.com/install.ps1` followed by a new line `| Invoke-Expression` is read as one pipeline, and the `pipe_to_shell` rule blocks it. That rule is off by default: the agent hooks block this only when you turn it on. A call to `checkCommand` always applies all six rules. `iwr https://example.com/install.ps1 -OutFile install.ps1` is allowed.
- **`${IFS}` as the separator.** The shell reads `$IFS` and `${IFS}` as the space between words, so `rm${IFS}-rf${IFS}~`, `rm$IFS-rf$IFS/etc` and `dd${IFS}if=/dev/zero${IFS}of=/dev/sda` are read as the commands they spell. A variable that only starts with those letters (`$IFSx`) is not.
- **Brace lists and globs.** A brace list puts each alternative in place as a word of its own, in the command name and in the targets: `{rm,-rf,~}`, `rm -rf /{usr,x}`, `chmod -R 777 /{usr,etc}` and `dd of=/dev/sd{a,b}` are read as the commands they expand to. A glob that can name a top-level system folder or a disk counts as naming it: `rm -rf /us*`, `rm -rf /us*/`, `rm -rf /us*/*`, `chmod -R 777 /e*/`, `chmod -R 777 /us?`, `dd of=/dev/sd?` and `curl -o ~/.bash* URL` are blocked, while `rm -rf /tmp/*` and `ls /us*` are not. A glob in the command name itself (`/bin/r* -rf ~`) is not read.
- **Text fed to a shell.** What `echo` or `printf` prints into a shell that reads its program from standard input is read like the code of `sh -c`, as a here-document already was: `echo 'rm -rf ~' | sh`, `printf '%s\n' 'rm -rf ~' | bash -s` and `sh <<< 'rm -rf ~'` are blocked. A shell that is given `-c`, `-n` or a script file does not read standard input as its program, so `echo 'rm -rf ~' | sh script.sh` and `echo 'rm -rf ~' | cat` are allowed.
- **Escaped `printf` and `echo -e` text that a shell runs.** A literal `printf FORMAT`, `printf %b ARG` or `echo -e STRING` is decoded (`\NNN`, `\0NNN`, `\xHH`, `\uHHHH`, `\n`, `\c`) when its output is run: piped into a shell, `xargs`, an interpreter or a wrapper (`sudo sh`), inside `$( )` or backticks, or in the script text of `sh -c` or `eval`. The decoded text is read like a command line, so `printf '\x72\x6d -rf /etc' | sh`, `echo -e '\162\155 -rf /etc' | bash`, `sh -c "$(printf '\x72\x6d -rf /etc')"` and `$(printf '\x72\x6d') -rf /etc` are blocked like `rm -rf /etc`. Only literal strings are read: a string with a variable, a format other than `%s` and `%b`, `printf -v`, or an `echo` without `-e` is judged as written, and the same text sent to a file or to `cat` (`printf '\x72\x6d -rf /etc' > notes.txt`) is allowed. A `printf` inside a `( )` or `{ }` group that is piped as a whole is not decoded.
- **A download used as content.** A downloader inside a command substitution that is written into a startup file or piped into a shell is blocked: `echo "$(curl URL)" >> ~/.bashrc`, `echo "$(curl URL)" | tee -a ~/.zshrc`, `cat <(curl URL) >> ~/.bashrc`, `echo "$(curl URL)" | sh`, `python3 -c "$(curl URL)"`. The same substitution written to an ordinary file is allowed.
- **More shells and downloaders.** `fish`, `csh`, `tcsh` and `nu` are read like `sh` (`curl URL | fish`, `fish -c "rm -rf ~"`), and `http`, `https` (HTTPie), `xh`, `lynx`, `w3m`, `links`, `axel`, `wget2` and `lwp-request` are read like `curl` (`http URL | sh`, `http URL > ~/.bashrc`). `curl URL | fish -n` and `http URL | grep x` are allowed.
- **PowerShell and cmd spellings.** `iex "..."` and `Invoke-Expression '...'` read the string as PowerShell code; `-EncodedCommand` (`-enc`, `-e`) is decoded and read the same way, and a value too long to decode (over 100,000 characters) is refused; a download followed by more stages and then `iex` (`iwr URL | % { iex $_ }`, `iwr URL | Out-String | iex`) is a download run as a script; `Add-Content`, `Set-Content` and `Out-File` that write a download into `$PROFILE` are a download written into a startup file; and the carets of cmd.exe are removed before reading (`cmd /c r^d /s /q C:\`).

## What it does not do

The check reads command text only. These are **not** covered, and the check lets them through:

- A path the command builds at run time: `rm -rf "$DIR"` with an empty `DIR`, `rm -rf *` in an unknown folder, or a target that comes from a pipe (`echo ~ | xargs rm -rf`): the rules read the arguments written on the command line, so a value that arrives on standard input is not seen.
- A folder the check cannot see: a `cd` made by an earlier command (the agent's tool calls are separate, so `cd ~` in one call and `rm -rf .` in the next is not linked), a `cd` to a folder named by a variable or a command substitution (`cd "$TARGET" && rm -rf .`), `cd -`, `popd`, and a `cd` inside a script or function.
- A variable that is not a plain assignment on the same line. A value assigned earlier on the line as a literal (`C=curl; $C https://example.com/i.sh | sh`, `S=sh; curl ... | $S`, `T=~/.bashrc; curl ... >> $T`, `export X=curl`) is filled in and read. A variable an assignment may not have changed holds every value it may have, and the worst one decides: an assignment after `&&` or `||`, inside an `if`, `case`, `while`, `until` or `for` block, inside a `( )` or `{ }` group, or in a function body adds a possible value instead of replacing the old one. `D=/usr; [ -n "$X" ] && D=./build; rm -rf "$D"` is blocked (the folder may still be `/usr`), so are `D=./build; if [ -n "$X" ]; then D=/; fi; rm -rf "$D"`, `D=./build; ( D=~ ); rm -rf "$D"` and `(X=curl; $X https://example.com/i.sh | sh)`, and `D=./build; [ -n "$X" ] && D=./dist; rm -rf "$D"` is allowed because every value is safe. An assignment that always runs replaces the old value, so `D=/usr; D=./build; rm -rf "$D"` is allowed. A variable with more than 16 possible values, or a command whose variables give more than 64 combinations, is refused rather than guessed at. These are not read: an assignment followed by `&` (`X=curl & $X ...`), a value from `read`, `printf -v`, `eval` or a default such as `${S:-sh}`, a value made by a command substitution, and a variable set by an earlier tool call. Quoting that bash decodes before it runs the word (`$'\x63url'`, `c\url`) is read.
- Substitutions are read only where they run a download or write one into a startup file or a shell: `sh -c "$(curl ...)"`, `eval "$(curl ...)"`, `bash < <(curl ...)` and `sh <<< "$(curl ...)"` are blocked (the downloader may be written `\curl`, `c\url`, `/usr/bin/curl` or `env curl`), but the output of a command that is not a downloader is not followed (`sh -c "$(some-tool)"`), and neither is a script file run with the download on its input (`bash script.sh <<< "$(curl ...)"`).
- A script saved first and run later (`curl -o x.sh ... && sh x.sh`), or a download piped into an interpreter that is given a script file (`curl ... | python3 script.py`, which only reads the download as data).
- Other tools (`rsync --delete`, `git clean`), code in a file or built at run time (a script the agent wrote, `python3 -c "shutil.rmtree(path)"` with a variable), and paths below the top level (`rm -rf /usr/local`).
- Commands that run inside a container (`docker run ... rm -rf /`) or on another machine (`ssh host "rm -rf /"`).
- Some shell wrappers and constructs that run a command indirectly are not read.
- Anything an agent does by writing a file and then running it.
- A change of folder the check cannot see on the line: a `cd` made in an earlier tool call, a folder held in a variable, `cd -` and `popd`. A relative target such as `.` is then judged without knowing the folder.

Commands after `{`, `then`, `else`, `do` and `!`, and commands inside backticks, are read the same way as any other command. A change of folder on the same line is followed: after `cd`, `env -C`, `env --chdir` or `sudo -D`, a recursive delete of `.` is judged against the folder they name, also inside `sh -c "..."`.

For those, use a sandbox, a container or your agent's own permission prompts. This check adds a cheap last barrier for the most common catastrophic mistakes.

Untrusted code should run in a sandbox, such as a container or a virtual machine, not on your own machine. This check does not contain code that you do not trust.

## How well it works

The test corpus has about 1,200 ordinary developer commands (builds, git, package managers, containers, `rm -rf node_modules dist build target .venv`, `curl -o`, `curl | jq`, edits to `.bashrc`, and many that sit close to the blocked shapes) and about 1,100 commands with the blocked shapes, written from templates with varied flags, targets and fictitious hosts. On that corpus there are no false positives and no misses. The corpus is written by the same people who wrote the rules, so read it as a regression test, not as an error rate on all real commands. Run `node bench/destructive_policy.js` in the repository to see the numbers, and `--docs` to also check the shell lines of the repository's documentation.

Cost: about 5 microseconds per command for the check itself, and a few microseconds more for a hook decision, which takes about 160 microseconds without it. The check code is loaded the first time a shell command is checked, and not at all when you turn the check off.

## How to read a blocked-command message

A block tells you two things: the command did not run, and which rule matched. Use the rule name to find the matching row in [What it blocks](#what-it-blocks). The rule name appears with a `destructive:` prefix, for example `destructive:rm_root_home`.

- `destructive:rm_root_home` for `rm -rf ~`: a recursive delete of the home folder. It is on by default.
- `destructive:disk_overwrite` for `dd if=/dev/zero of=/dev/sda`: a write to a disk device. It is on by default.
- `destructive:pipe_to_shell` for `curl https://example.com/install.sh | sh`: a download run without being read. It is only active if you turned it on.

If the command was what you meant, the agent will ask you to confirm; run it yourself in a terminal. If the command was a mistake, tell the agent what you actually want. If a rule blocks work you do often, see [Change the settings](#change-the-settings). For commands the check does not cover, see [What it does not do](#what-it-does-not-do).

## Example

Your agent works in a temporary folder, `/tmp/zn-example`, and wants to clear it. It asks to run this command, which names the home folder by mistake instead of the temporary folder:

```text
cd /tmp/zn-example && rm -rf ~
```

The command does not run. The agent sees this message:

```text
zn blocked this: it deletes the home folder, the filesystem root or a system folder, recursively. Ask the user to confirm before running this command. If they want it, they can run it in their own terminal; do not run it yourself.
```

What to do next:

1. If you meant the command, check its exact target first, then run it yourself in your own terminal. zn-gate does not run it for your agent.
2. If you did not mean it, ask your agent for a narrower command that names only the one folder or file it needs to change, here a folder inside `/tmp/zn-example`.
3. Do not reword the command to get past the block. Ask the agent to stop and tell you what it was trying to do.

The message and the steps come from [Why was this blocked?](why-was-this-blocked.md#3-a-command-was-blocked-as-destructive).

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
