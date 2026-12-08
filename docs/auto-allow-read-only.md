# Skip the prompt for read-only commands in Claude Code (experimental)

Claude Code asks you before it runs most shell commands. This optional setting lets zn-gate answer "yes" for you on a short list of commands that only read files in your project, such as listing a folder or reading one file. Everything else still asks, exactly as before.

It is **experimental and off by default**. zn-gate never denies, rewrites or hides anything with it: it can only say "allow" for a call that passes every check below. When in doubt, it says nothing and Claude Code asks you.

It works with Claude Code only.

## Turn it on

1. Add this to `config.json` in your `.zn` folder (`~/.zn/config.json`; on Windows, `.zn` in your user folder). Keep any settings already in the file:

   ```json
   { "hooks": { "autoAllow": true } }
   ```

2. Install the hooks again, so Claude Code learns about the new hook:

   ```
   zn-gate hooks install claude-code
   ```

3. Restart Claude Code.

Only the literal `true` counts. `"true"`, `1` or a typo leaves it off. An environment variable cannot turn it on, and neither can a file inside a project: the setting is read from your own account folder only, because a project could otherwise switch it on for itself.

## Turn it off

Set `"autoAllow": false` (or remove the line) and run `zn-gate hooks install claude-code` again. The extra hook is removed and Claude Code asks as it always did. Any permission hook of your own stays where it is.

## What is allowed without asking

All of these must be true:

- The tool is `Bash` and the call is one single command. No pipe, `;`, `&&`, redirect, background `&`, substitution (`$(...)`, backticks), variable, glob (`*`, `?`, `[...]`, `{...}`), here-document or multi-line text.
- The program is written with its **full system path**, `/bin/<name>` or `/usr/bin/<name>`, and the file is a real program outside your project folder. A bare name such as `ls` still asks (see [Why a full path](#why-a-full-path)).
- The program is one of: `ls`, `pwd`, `cat`, `head`, `tail`, `wc`, `stat`, `diff`, `grep`, `egrep`, `fgrep`, `echo`.
- It uses only the options in the table below. Options that take a value accept a plain number only.
- Claude Code was started in a project folder, not in your home folder or a folder above it (`/`, `/home`, ...). There, every file of your account counts as "inside the project" and the name check cannot know them all, so everything asks.
- Every file it names is a path inside your project folder, with no `..`, no leading `/` or `~`, and no hidden or secret-looking name (anything starting with a dot, or containing words such as `secret`, `token`, `password`, `credential`, `private`, `.env`, `.ssh`, `.pem`, `.key`, and also Terraform state and variable files, service-account key files, wallet files, `kubeconfig`, `htpasswd`, Java keystores such as `.jks` and password-manager databases such as `.kdbx`). The real file, after following symbolic links, must also stay inside the project and pass the same name check.
- The words after `echo` get the same name check, so `echo .env` asks.
- `cat`, `head`, `tail`, `diff`, `grep`, `egrep` and `fgrep` read only files whose name is known to be ordinary (an allowlist; the secret-looking check above still applies and wins). Allowed: source files (`.js`, `.ts`, `.py`, `.rs`, `.go`, `.java`, `.c`, `.cpp`, `.rb`, `.php`, `.sh`, `.sql`, `.tf` and similar), web files (`.html`, `.css`, `.vue`, `.svg`), text and docs (`.md`, `.txt`, `.rst`, `.diff`, `.patch`), settings files (`.json`, `.yaml`, `.yml`, `.toml`, `.xml`), lockfiles and checksums (`.lock`, `.sum`, `.mod`), and a short list of well-known names with no extension (`README`, `LICENSE`, `CHANGELOG`, `Makefile`, `Dockerfile`, `CODEOWNERS` and a few more). Anything else asks: an unknown or data-like extension (`.log`, `.csv`, `.db`, `.conf`, `.ini`, `.properties`, `.bak`, images, archives), a name with no extension that is not on the list, and a double extension such as `config.json.bak` (only the last part counts). The real file behind a symbolic link must pass the same test. `ls`, `stat` and `wc` show names, sizes and counts, not content, so only the secret-looking check applies to them.
- Each file given to `cat`, `head`, `tail`, `wc`, `stat`, `diff`, `grep`, `egrep` and `fgrep` is a regular file (not a folder, device or pipe). `ls` may list a folder.
- zn-gate's own rules pass the call the same way they pass it before it runs (no block, no question, nothing hidden or rewritten).
- You turned the setting on (see above) and the call has no extra fields such as a sandbox override or background run.

| Program | Options allowed | Needs |
|---|---|---|
| `ls` | `-b -c -d -F -g -h -i -k -l -m -n -o -p -q -r -s -t -u -x -X -1 -C -G -L -H -S -U -v`, `--human-readable`, `--classify`, `--directory`, `--reverse`, `--size`, `--inode`, `--no-group`, `--numeric-uid-gid`, `--group-directories-first`, `--color` | nothing (lists the current folder). Options that list hidden names (`-a`, `-A`, `--all`, `--almost-all`, also inside a group such as `-la`) always ask |
| `pwd` | `-L -P` | nothing |
| `cat` | `-A -b -e -E -n -s -t -T -u -v`, `--number`, `--number-nonblank`, `--show-all`, `--show-ends`, `--show-tabs`, `--squeeze-blank` | at least one file |
| `head`, `tail` | `-q -v -z`, `-n N`, `-c N`, `-N`, `--quiet`, `--silent`, `--verbose`, `--lines=N`, `--bytes=N` | at least one file |
| `wc` | `-c -l -m -w -L`, `--lines`, `--words`, `--bytes`, `--chars`, `--max-line-length` | at least one file |
| `stat` | `-L`, `--dereference` | at least one file |
| `diff` | `-q -s -u -i -E -b -w -B -a -c -y -N`, `-U N`, `-C N`, `--brief`, `--report-identical-files`, `--ignore-case`, `--ignore-all-space`, `--ignore-space-change`, `--ignore-blank-lines`, `--text`, `--side-by-side`, `--new-file`, `--unified=N`, `--context=N` | two files |
| `grep`, `egrep`, `fgrep` | `-i -I -v -w -x -c -L -l -o -n -q -s -b -H -h -T -E -F -G -a -z`, `-A N`, `-B N`, `-C N`, `-m N`, `--ignore-case`, `--invert-match`, `--word-regexp`, `--line-regexp`, `--count`, `--files-with-matches`, `--files-without-match`, `--only-matching`, `--quiet`, `--silent`, `--no-messages`, `--byte-offset`, `--with-filename`, `--no-filename`, `--line-number`, `--initial-tab`, `--text`, `--extended-regexp`, `--fixed-strings`, `--basic-regexp`, `--color`, `--max-count=N`, `--after-context=N`, `--before-context=N`, `--context=N` | the pattern and at least one file |
| `echo` | `-n -e -E` | nothing |

Example that is allowed: `/usr/bin/grep -n TODO src/app.js`

## What still asks

| Command | Why it asks |
|---|---|
| `ls -la` | A bare program name is never allowed |
| `/usr/bin/cat .env` | A hidden or secret-looking name |
| `/usr/bin/ls` in your home folder, or in `/` | The session folder is the home folder or one of its parents, not a project |
| `/usr/bin/cat data.bin`, `/usr/bin/cat app.log`, `/usr/bin/head notes` | A file name that is not on the list of ordinary source, text and project files |
| `/usr/bin/grep -r TODO .` | A recursive search walks into hidden files and symbolic links |
| `/usr/bin/grep -f /etc/passwd x a.js` | An option that reads a file, or a path hidden inside an option |
| `/usr/bin/tail -f app.log` | It follows a file for as long as it grows |
| `/usr/bin/grep TODO` | It would read what is typed into the command instead of a file |
| `/usr/bin/diff . sub` | A folder is not a regular file |
| `/usr/bin/cat link.txt` | A symbolic link that leads outside the project |
| `/usr/bin/stat -f a.txt` | `stat` options other than `-L` mean different things on Linux and macOS |
| `/usr/bin/cat a.txt > b.txt` | A redirect writes a file |
| `/usr/bin/ls ; /usr/bin/ls` | More than one command |
| `/usr/bin/cat /etc/hosts`, `/usr/bin/cat ~/notes.txt`, `/usr/bin/cat ../x` | A path outside the project |

The `Read`, `Write`, `Edit`, `WebFetch`, `PowerShell` and MCP tools, and every other program (`find`, `sed`, `git`, `node`, `rg`, `curl` and so on), are never answered by this setting.

If zn-gate's own rules would block or question a call, that still happens first. The setting cannot turn a block or a question into an allow.

## Why a full path

zn-gate cannot see the `PATH`, the functions or the aliases of the shell that Claude Code runs the command in. With a bare `ls`, a program of the same name placed in a project folder on that `PATH` could run in place of the real one. A full system path avoids all of that, so the allow never depends on something zn-gate cannot check. The effect is that you save the prompt only when the agent writes `/usr/bin/ls` and similar. Linux and macOS keep these programs in `/bin` or `/usr/bin`; on a system where they live elsewhere, nothing is allowed and every command asks as usual.

## See how many prompts were saved

Each allowed call adds one to a per-session count in `auto-allow.json`, in the same `.zn` folder as your `config.json`. The file holds only a short hash of the session and the count, never the command. It stays on your computer and nothing is sent anywhere. Setting `ZN_STATS=off` turns this counting off too (the commands are still allowed).

```
cat ~/.zn/auto-allow.json
```

## Related

- [Commands cheat sheet](commands-cheatsheet.md)
- [Files and folders zn-gate uses](files-and-folders.md)
- [Upgrading](upgrading.md)
