# Auto-allow: fewer prompts for read-only commands (experimental)

Claude Code asks you before it runs a shell command. For a command that only looks at your files, such as listing a folder or printing a file, the question can feel like noise. This optional, **experimental** setting lets zn-gate answer "yes" for a small set of commands that only read, inside your project, so you are asked less. **It is off by default.** Nothing changes until you turn it on yourself.

## What you need to know first

- It works in **Claude Code only**, on macOS and Linux. It never allows anything on Windows.
- It is **off by default**, and only you can turn it on, from your own settings file. A project, an environment variable or the agent cannot turn it on.
- It only ever says "yes" to the commands listed below. For every other command, nothing changes: Claude Code asks you as it always does.
- It never says "no" and never changes a command. Blocking is still done by zn-gate's normal rules, which run first.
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

   It needs an interactive terminal: run it yourself, not through an agent or a script.

4. Start a new Claude Code session.

zn-gate reads this setting only from the `.zn` folder in your own home folder. Pointing `ZN_HOME` or `HOME` somewhere else, or putting a `config.json` in a project, does not turn it on.

## Turn it off, or undo it

1. In `~/.zn/config.json`, set the value to `false` (or delete the `autoAllow` line):

   ```json
   {"hooks": {"autoAllow": false}}
   ```

2. Run `zn hooks install claude-code` again, yourself in a terminal. This removes the extra hook zn-gate added, and leaves any hook of your own alone.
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
| `grep` | Search for text in the files you name | the search text, then at least one file; use `grep -E` or `grep -F` instead of `egrep` or `fgrep` |
| `echo` | Print the words given | |

Each program accepts only a short list of display options, such as `-l`, `-n` or `-5`. An option that takes a value accepts only a plain number. The call must also pass zn-gate's normal rules with nothing to report, exactly as it does before any command.

For example, `/bin/ls`, `/bin/cat README.md` and `/usr/bin/grep -n hello README.md` are allowed without a question.

## What it never allows

In all of these cases Claude Code asks you as usual:

- **Any other program**, any other tool (editing files, web access, MCP tools) and any command that is not one plain call.
- **A program written without its full path**, such as `ls`. zn-gate cannot see which program a bare name would run on your machine, so it does not guess. The program file must also be outside your project folder, and it must not be a script.
- **Pipes, redirects, `&&`, `;`, `$(...)`, backticks, wildcards and similar.** The words must be plain, with no expansion.
- **Searching through folders or reading from elsewhere:** no recursive search (`grep -r`), no patterns or file names given through an option, and nothing that waits for input or follows a file as it grows.
- **Files outside the project folder:** absolute paths, `~`, and `..`.
- **Links that lead out of the project.** zn-gate follows each file name to the real file. If the link points outside the project, or to a file with a protected name, it does not answer yes and Claude Code asks you.
- **Options that list hidden names:** `ls -a`, `ls -A`, `--all` and `--almost-all` (also inside a group such as `-la`), because they would list names such as `.env` or `.ssh` without any file being named.
- **A session started in your home folder or a folder above it** (`/`, `/home`, ...). There every file of your account counts as part of the project, so everything asks.
- **Links to files that do not exist yet, and files with more than one hard link.** A dangling symbolic link, or a file that is also reachable under another name (a hard link may be the same file as a secret), asks.
- **Files whose name is not known to be ordinary.** `cat`, `head`, `tail`, `diff` and `grep` read only source files, web files (including `.svg`, which is text), text and docs, lockfiles, a short list of well-known project files (`package.json`, `tsconfig.json`, `Cargo.toml`, `pyproject.toml`, `pom.xml` and a few similar) and a short list of well-known names without an extension, such as `README`, `LICENSE`, `Makefile` and `Dockerfile`. Settings-style files (`.json`, `.jsonc`, `.json5`, `.yaml`, `.yml`, `.toml`, `.xml`) ask unless they are one of those well-known project files, because credentials such as a Firebase `...-firebase-adminsdk-....json` key are often stored in them under any name; Docker Compose files ask for the same reason. SQL files (`.sql`) ask too, because they are often data dumps. PHP settings files (`config.php`, `settings.php`, `local.php`, `parameters.php`, `database.php`, `env.php` and similar) ask because frameworks keep database passwords there; other `.php` source is read normally. Data-like or unknown names (`.log`, `.csv`, `.db`, `.conf`, `.bak`, raster images such as `.png` or `.jpg`, archives, or a double extension such as `config.json.bak`) ask.
- **Hidden files and secret-looking names:** anything starting with a dot (such as `.env` or `.ssh`), and names that contain words such as `secret`, `token`, `password`, `credential`, `private`, `.pem` or `.key`, and also Terraform state and variable files, service-account key files, wallet files, `kubeconfig`, `htpasswd`, Java keystores such as `.jks` and password-manager databases such as `.kdbx`. Names that contain `wp-config`, `pgpass`, `my.cnf`, `dump` or `backup` (including `.sql.gz`) ask as well.
- **Folders, devices and other special files** given to a program that reads files (`ls` may list a folder).
- **Background runs, and calls with extra fields** that Claude Code does not normally send.
- **Anything unexpected.** If zn-gate hits an error, or cannot tell, it does not answer yes and Claude Code asks you.

If the zn-gate rules would block, warn about or rewrite the call, it does not answer yes either: the normal result applies.

## See what it allowed

zn-gate keeps a small local counter of how many prompts it saved, in `auto-allow.json` in the same `.zn` folder as your `config.json`:

```bash
cat ~/.zn/auto-allow.json
```

The file holds, for each session, a number and the time of the last allowed call. For example:

```json
{"sessions":{"34655f39a6569d58":{"n":4,"last":1796754730941}}}
```

The session is shown as a short hash, and the file keeps the 200 newest sessions. It never holds a command, a file name or a file's content, and nothing is sent anywhere. `ZN_STATS=off` turns the counting off; it does not change the answer. The normal zn-gate check of the same call still runs and is counted in `zn-gate stats` like any other tool call.

zn-gate also tries to write each call allowed without a question as one record in its local evidence log, with the rule `auto-allow-read-only`. Writing it is best effort: if the log cannot be written (for example while another process holds it), the call is still allowed and no record is kept. The record holds the tool, the command as the agent sent it (with secret values replaced, and cut to a short preview), the time and the project folder; never a file's content. The auto-allow step writes no record for a call it does not allow; that call gets the usual question, and if the usual zn-gate check denies it, that check writes its own record. To see the newest records:

```bash
zn-gate evidence
```

An allowed call shows up in the list of recent events as a line such as:

```text
  14:05:12 [ALLOW] tool=Bash rule=auto-allow-read-only hash=3f9a1c0b2d...
```

It lists the last 20 records; `zn-gate evidence --tail 50` lists up to 50.

## Known limits

This is experimental. Read these before you turn it on:

- **Run Claude Code from your project folder.** "Inside the project" means inside the folder the session was started in. If you start a session in your home folder or a folder above it (`/`, `/home`, ...), nothing is read without a question, because there every file of your account would count as part of the project. Start the session in a project folder inside your home folder instead. Inside a project, a file name is the only content check: a file with a harmless name that holds something private can still be read without a question.
- **Names, not contents.** The rules above judge names. A secret kept in a file whose name does not look secret (for example a config file with a plain name) can be printed. zn-gate's normal output scrubbing still replaces the secret shapes it knows, but that is a separate layer.
- **Links created after the check.** A link that is created between the check and the run is not seen by the check.
- **The check and the run are two moments.** Files can change in between.
- **Settings that change how programs start.** If the `env` of a Claude Code settings file (yours or the project's) sets a variable such as `PATH`, `LD_PRELOAD` or `BASH_ENV`, or if one of those files cannot be read, zn-gate does not answer and Claude Code asks you. Variables set anywhere else, for example in the shell you start Claude Code from, are not checked.
- **macOS and Windows.** On Linux, `/bin` and `/usr/bin` both work. On macOS a program is allowed only if the full path you write exists there, and on Windows nothing is allowed.
- **Claude Code only.** The other agents are not affected by this setting.

If any of these does not fit how you work, leave the setting off. Nothing else in zn-gate depends on it.

## Related

- [Why was this blocked?](why-was-this-blocked.md)
- [Files and folders](files-and-folders.md)
- [Install, verify and uninstall by agent](by-agent.md)
- [Threat model](threat-model.md)
