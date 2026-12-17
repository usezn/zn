# Auto-allow: fewer prompts for read-only commands (experimental)

Claude Code asks you before it runs a shell command. For a command that only looks at your files, such as listing a folder or printing a file, the question can feel like noise. This optional, **experimental** setting lets zn-gate answer "yes" for a small set of commands that only read, inside your project, so you are asked less. **It is off by default.** Nothing changes until you turn it on yourself.

## What you need to know first

- It works in **Claude Code only**, on macOS and Linux. It never allows anything on Windows.
- It is **off by default**, and only you can turn it on, from your own settings file. A project, an environment variable or the agent cannot turn it on.
- It only ever says "yes" to the commands listed below. For every other command, nothing changes: Claude Code asks you as it always does.
- Its only answer is "yes". It never changes a command and never turns a question into a refusal: when the call is not one it knows is safe, Claude Code asks you as it always does. Blocking is still done by zn-gate's normal rules, which run first. The one case that ends in a block is a request zn-gate cannot read at all (see [When zn-gate cannot decide](#when-zn-gate-cannot-decide)).
- It needs zn's hooks (`zn hooks install claude-code`). The plugin alone does not register it.

## Turn it on

1. Open `~/.zn/config.json` in your home folder. If the file does not exist yet, create it. There is no command for this; you edit the file yourself.
2. Add the setting. If the file already has other settings, keep them and add `hooks` next to them:

   ```json
   {"hooks": {"autoAllow": true}}
   ```

   Only the exact value `true` turns it on.
3. Run the install step again, so Claude Code is told to ask zn-gate:

   ```bash
   zn hooks install claude-code
   ```

4. Start a new Claude Code session.

zn-gate reads this setting only from the `.zn` folder in your own home folder. Pointing `ZN_HOME` or `HOME` somewhere else, or putting a `config.json` in a project, does not turn it on.

## Turn it off, or undo it

1. In `~/.zn/config.json`, set the value to `false` (or delete the `autoAllow` line):

   ```json
   {"hooks": {"autoAllow": false}}
   ```

2. Run `zn hooks install claude-code` again. This removes the extra hook zn-gate added, and leaves any hook of your own alone.
3. Start a new Claude Code session.

To remove zn-gate completely, see [Remove zn-gate](uninstall.md). The counter file described below is only a small file in your `.zn` folder; you can delete it at any time.

## What it allows

The command must be one plain call of one of these programs, written with its **full system path** (`/bin/ls` or `/usr/bin/ls`, not just `ls`):

| Program | What it does | Notes |
|---|---|---|
| `ls`, `pwd` | List a folder, show the current folder | |
| `cat`, `head`, `tail` | Print a file, or its first or last lines | needs at least one file |
| `wc`, `stat` | Count lines or words, show file details | needs at least one file |
| `diff` | Compare two files | needs two files |
| `grep`, `egrep`, `fgrep` | Search for text in the files you name | the search text, then at least one file |
| `echo` | Print the words given | |

Each program accepts only a short list of display options, such as `-l`, `-n` or `-5`. An option that takes a value accepts only a plain number. The call must also pass zn-gate's normal rules with nothing to report, exactly as it does before any command.

For example, `/bin/ls`, `/bin/cat README.md` and `/usr/bin/grep -n hello README.md` are allowed without a question.

## What it never allows

In all of these cases Claude Code asks you as usual:

- **Any other program**, any other tool (editing files, web access, MCP tools) and any command that is not one plain call.
- **A program written without its full path**, such as `ls`. zn-gate cannot see which program a bare name would run on your machine, so it does not guess. The program file must also be outside your project folder.
- **Pipes, redirects, `&&`, `;`, `$(...)`, backticks, wildcards and similar.** The words must be plain, with no expansion.
- **Searching through folders or reading from elsewhere:** no recursive search (`grep -r`), no patterns or file names given through an option, and nothing that waits for input or follows a file as it grows.
- **Files outside the project folder:** absolute paths, `~`, and `..`.
- **Links that lead out of the project.** zn-gate follows each file name to the real file. If the link points outside the project, or to a file with a protected name, it does not answer yes and Claude Code asks you.
- **Options that list hidden names:** `ls -a`, `ls -A`, `--all` and `--almost-all` (also inside a group such as `-la`), because they would list names such as `.env` or `.ssh` without any file being named.
- **A session started in your home folder or a folder above it** (`/`, `/home`, ...). There every file of your account counts as part of the project, so everything asks.
- **Links to files that do not exist yet, and files with more than one hard link.** A dangling symbolic link, or a file that is also reachable under another name (a hard link may be the same file as a secret), asks.
- **Files whose name is not known to be ordinary.** `cat`, `head`, `tail`, `diff` and the `grep` family read only source files, web files (including `.svg`, which is text), text and docs, lockfiles, a short list of well-known project files (`package.json`, `tsconfig.json`, `Cargo.toml`, `pyproject.toml`, `pom.xml` and a few similar) and a short list of well-known names without an extension, such as `README`, `LICENSE`, `Makefile` and `Dockerfile`. Settings-style files (`.json`, `.jsonc`, `.json5`, `.yaml`, `.yml`, `.toml`, `.xml`) ask unless they are one of those well-known project files, because credentials such as a Firebase `...-firebase-adminsdk-....json` key are often stored in them under any name; Docker Compose files ask for the same reason. SQL files (`.sql`) ask too, because they are often data dumps. PHP settings files (`config.php`, `settings.php`, `local.php`, `parameters.php`, `database.php`, `env.php` and similar) ask because frameworks keep database passwords there; other `.php` source is read normally. Data-like or unknown names (`.log`, `.csv`, `.db`, `.conf`, `.bak`, raster images such as `.png` or `.jpg`, archives, or a double extension such as `config.json.bak`) ask.
- **Hidden files and secret-looking names:** anything starting with a dot (such as `.env` or `.ssh`), and names that contain words such as `secret`, `token`, `password`, `credential`, `private`, `.pem` or `.key`, and also Terraform state and variable files, service-account key files, wallet files, `kubeconfig`, `htpasswd`, Java keystores such as `.jks` and password-manager databases such as `.kdbx`. Names that contain `wp-config`, `pgpass`, `my.cnf`, `dump` or `backup` (including `.sql.gz`) ask as well.
- **Folders, devices and other special files** given to a program that reads files (`ls` may list a folder).
- **Background runs, and calls with extra fields** that Claude Code does not normally send.
- **Startup variables in the agent's settings.** zn-gate reads the `env` of the settings files Claude Code takes its variables from: `~/.claude/settings.json` (or the folder `CLAUDE_CONFIG_DIR` names), and `.claude/settings.json` and `.claude/settings.local.json` in the project folder and in every folder above it. If one of them sets a variable that changes how even a full-path program starts, it asks. The names checked are the loader variables (`LD_...`, `DYLD_...`), shell startup variables (`BASH_ENV`, `ENV`, `PROMPT_COMMAND`, `PS0` to `PS4`, `SHELLOPTS`, `BASHOPTS`, `IFS`, `CDPATH`, `GLOBIGNORE`, `ZDOTDIR`, `BASH_FUNC_...`), interpreter startup variables (`NODE_OPTIONS`, `PYTHONSTARTUP`, `PYTHONPATH`, `PYTHONHOME`, `PERL5OPT`, `PERL5LIB`, `RUBYOPT`, `RUBYLIB`), a few library and lookup paths (`GCONV_PATH`, `LOCPATH`, `NLSPATH`, `HOSTALIASES`, `RESOLV_HOST_CONF`), pager variables (`PAGER`, `MANPAGER`, `LESSOPEN`, `LESSCLOSE`, `LESSSECURE`) and Git variables that run a program or inject settings (`GIT_CONFIG...`, `GIT_EXEC_PATH`, `GIT_PAGER`, `GIT_EDITOR`, `GIT_SSH`, `GIT_SSH_COMMAND`, `GIT_ASKPASS`, `GIT_PROXY_COMMAND`, `GIT_EXTERNAL_DIFF`). The values are never judged. A settings file that cannot be read or parsed, that is not a JSON object, or whose `env` is not an object, asks too. A file that does not exist is fine.
- **Anything unexpected.** If zn-gate hits an error, or cannot tell, it does not answer yes and Claude Code asks you. The cases that are not obvious are listed next.

## When zn-gate cannot decide

These are the cases where something is missing, broken or unreadable. None of them ever turns into a "yes".

- **Your `config.json` is empty, is not valid JSON, is not an object, is a folder or cannot be read.** zn-gate treats it as if auto-allow were off, so Claude Code asks. Only the exact value `true` turns it on.
- **An empty command, or one longer than 2000 characters or with more than 40 words.** It asks.
- **`hooks.whenUnavailable` set to `"allow"`.** That setting lets other zn-gate checks pass when zn-gate cannot run. It never makes auto-allow say yes: the call simply gets no answer from zn-gate and Claude Code asks.
- **No project folder or no session id in the request.** Without a project folder, zn-gate uses the folder its own hook process runs in, and the usual checks on that folder apply. Without a session id, the call is counted under `unknown`.
- **A request zn-gate cannot read, or a check that does not finish in time.** This is the one case that ends in a block, not a question: an empty input, an input that is not valid JSON or not a JSON object, or a check that runs out of time. zn-gate then writes a short message and ends with exit status 2, the status a hook uses to refuse the request. With `hooks.whenUnavailable` set to `"allow"`, these cases pass without an answer instead, so Claude Code asks.

If the zn-gate rules would block, warn about or rewrite the call, it does not answer yes either: the normal result applies.

## See what it allowed

Each call it allows also tries to add one record to the evidence log (`evidence.jsonl`, the same hash-chained log the other hook records use, in your `.zn` folder or in the folder `ZN_HOME` names). The record holds the tool name, the command as the agent sent it with secret values replaced and cut to a short preview, the rule `auto-allow-read-only`, the time and the project folder. It never holds file contents or environment values, and a call that is not allowed writes nothing. If the record cannot be written (for example the log is damaged or the disk is full), zn-gate prints a warning and the call is still allowed, so it can happen without a record.

zn-gate also keeps a small local counter of how many prompts it saved, in `auto-allow.json` in the same `.zn` folder as your `config.json`:

```bash
cat ~/.zn/auto-allow.json
```

The file holds, for each session, a number and the time of the last allowed call. For example:

```json
{"sessions":{"34655f39a6569d58":{"n":4,"last":1796754730941}}}
```

The session is shown as a short hash, and the file keeps the 200 newest sessions. It never holds a command, a file name or a file's content, and nothing is sent anywhere. `ZN_STATS=off` turns the counting off. A counter that cannot be read or written never changes the answer. The normal zn-gate check of the same call still runs and is counted in `zn-gate stats` like any other tool call.

## Known limits

This is experimental. Read these before you turn it on:

- **Run Claude Code from your project folder.** "Inside the project" means inside the folder the session was started in. If you start a session in your home folder or a folder above it (`/`, `/home`, ...), nothing is read without a question, because there every file of your account would count as part of the project. Start the session in a project folder inside your home folder instead. Inside a project, a file name is the only content check: a file with a harmless name that holds something private can still be read without a question.
- **Names, not contents.** The rules above judge names. A secret kept in a file whose name does not look secret (for example a config file with a plain name) can be printed. zn-gate's normal output scrubbing still replaces the secret shapes it knows, but that is a separate layer.
- **Links created after the check.** A link that is created between the check and the run is not seen by the check.
- **The check and the run are two moments.** Files can change in between.
- **Startup variables are checked by name, and only in the agent's settings files.** A variable that is not on the list above, or that comes from somewhere else (your shell, your system), is not checked and still applies to the full-path program.
- **macOS and Windows.** On Linux, `/bin` and `/usr/bin` both work. On macOS a program is allowed only if the full path you write exists there, and on Windows nothing is allowed.
- **Claude Code only.** The other agents are not affected by this setting.

If any of these does not fit how you work, leave the setting off. Nothing else in zn-gate depends on it.

## Related

- [Why was this blocked?](why-was-this-blocked.md)
- [Files and folders](files-and-folders.md)
- [Install, verify and uninstall by agent](by-agent.md)
- [Threat model](threat-model.md)
