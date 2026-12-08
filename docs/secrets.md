# Keep secrets out of your coding agent (5 minutes)

zn-gate keeps secret values out of what your coding agent sends to its model.
The agent works with markers such as `__ZN_GITHUB_TOKEN__`; real values stay in
an encrypted vault on your machine and are filled in only where you allowed
them. Everything runs locally.

Supported agents (six): Claude Code, Codex CLI, OpenCode, Cursor, Google
Antigravity and the ZCode desktop app. GitHub Copilot CLI and Gemini CLI are
experimental. What each one can and cannot do is in [compat.md](compat.md);
the limits are in [threat-model.md](threat-model.md).

## The `zn secret` commands at a glance

| Command | What it does |
|---|---|
| `zn secret set NAME` | Store a secret, typed at a hidden prompt (or copied with `--clipboard`) |
| `zn secret list` | List your secrets: names and rules, never values |
| `zn secret rm NAME` | Remove a secret and the approvals it had |
| `zn secret allow NAME` | Add the hosts or commands that may use a secret |
| `zn secret approve NAME` | Approve the first use of a secret by a command that is already allowed |
| `zn secret import [FILE]` | Copy the values of a `.env` file into the vault (the file is not changed) |
| `zn secret adopt TOKEN` | Store a value that zn detected (such as `AWS_KEY_1`) under a name you choose |
| `zn secret get NAME` | Does not print the value: it refuses and points you to `zn run`, which uses the value without showing it |
| `zn secret log` | Show who used which secret, and where, without values |

The commands that add, change or remove a value need an interactive terminal,
and they refuse to run inside an agent. [Every option is in the CLI reference](cli.md#secret).

## 1. Install and unlock the vault

```bash
npm install -g zn-gate
zn unlock
```

> **Windows PowerShell:** `npm` and `npx` can fail with "running scripts is disabled on this system", because the default execution policy blocks `npm.ps1`. Use `npm.cmd` and `npx.cmd` instead (for example `npm.cmd install -g zn-gate`), run the commands from Command Prompt, or allow local scripts for your account with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`. This relaxes a PowerShell protection for your user account: scripts downloaded from the internet must be signed, and local scripts run. Using the `.cmd` forms (`npx.cmd`, `zn.cmd`) avoids changing it.

The first `zn unlock` creates the vault: an [age](https://age-encryption.org)
identity stored in your OS keychain (macOS Keychain, Windows Credential
Manager, or Secret Service on Linux), or behind a passphrase when there is no
keychain. The vault stays unlocked for 8 hours, or until 30 minutes without
use, or until `zn lock`.

After you update zn-gate, a vault that is still running from the older
version keeps secrets as markers in the agent hooks until it is restarted.
`zn vault status` shows the version of the running vault and flags an
outdated one, and `zn unlock` restarts it for you.

zn asks you to confirm some things outside the agent (step 4). On a desktop it
shows a system dialog. On a server or over SSH there is no dialog: run the
vault in a terminal of its own instead, and answer there (if the vault is already unlocked, run `zn lock` first, because `unlock --foreground` refuses with "already unlocked"):

```bash
zn unlock --foreground
```

## 2. Move your `.env` values into the vault

```bash
zn env shadow .env
```

Every sensitive value moves into the vault and `.env` keeps only markers:

```text
DATABASE_URL=postgres://app:__ZN_DATABASE_URL_PASSWORD__@db:5432/app
STRIPE_KEY=__ZN_STRIPE_KEY__
PORT=3000
```

For a connection string with a long password, only the password moves, as
`NAME_PASSWORD` (here `DATABASE_URL_PASSWORD`). With a short password, the
whole URL moves to the vault as `DATABASE_URL`, and `.env` keeps
`DATABASE_URL=__ZN_DATABASE_URL__`.

Your agent can read a `.env` only when every variable with a secret-looking name is
empty or holds a marker, however short its value is. A secret-looking name contains
KEY, SECRET, TOKEN, PASS, PWD, CREDENTIAL, AUTH, DSN, CONN or DATABASE_URL, or ends in
`_URL` or `_URI`, in any letter case. One exception applies: under a name that ends in
`_URL` or `_URI`, a value that starts with a scheme such as `https://` and carries no
password, like `https://example.com`, does not count. Any other value under such a
name counts, including `DATABASE_URL=sometoken`, and a URL under any other secret-looking
name, such as `API_KEY=https://example.com`, counts too. A short value left in the file keeps the read blocked, and the message names the variables that still hold a value (never the values). Variables with ordinary names (`PORT=8080`, `DEBUG=1`) never block the read.

`zn env shadow` leaves values under 8 characters in the file, because they cannot be
told apart from ordinary settings. They stay in `.env` in clear text, and it says so: it names each variable it left (never its value), and gives
the command to keep it out of the file. For example, for `API_KEY=abc`:

```text
  skipped API_KEY: stays in clear text in the file. The value is only 3 character(s), and zn moves values of 8 or more because shorter ones cannot be told apart from ordinary settings. Your agent cannot read the file while it does. To keep it out of the file, run `zn secret set API_KEY` and put __ZN_API_KEY__ in its place.
1 value(s) stay in clear text in .env: API_KEY. Until each one is stored with `zn secret set`, your agent cannot read this file.
```

There is no option to force a short value into the vault with `zn env shadow`.
Store it yourself with `zn secret set API_KEY` (it asks for the value at a
hidden prompt) and replace the value in `.env` with `__ZN_API_KEY__`. Multi-line
values, and names zn cannot use, are also left in the file and listed the same way.

An encrypted copy of the original is kept (`zn env unshadow` restores it). To
add a single secret, type it at a hidden prompt (never as an argument):

```bash
zn secret set GITHUB_TOKEN --host api.github.com
```

## 3. Install the hooks for your agent

```bash
zn hooks install claude-code     # or: codex, cursor, opencode
```

From now on, every file read, command output and pasted prompt goes through the
scrubber before it reaches the model. Known values, more than 60 secret formats
(cloud keys, tokens, private keys, connection strings) and checksummed PII are
replaced with tokens. Reads of `.env` files with real values, credential files
(`~/.aws/credentials`, `~/.ssh/id_*`, `~/.gnupg`, `~/.npmrc`…) and zn's own `~/.zn` are
blocked. For GnuPG, the files in `~/.gnupg` (`%APPDATA%\gnupg` on Windows) and the folder itself are
blocked: a command that names the folder, such as `tar`, `cp -r`, `grep -r` or `ls`, is refused,
while `gpg`, `gpg2`, `gpgconf`, `gpgsm` and `gpgv` can still name their own keyring folder when every option
of the call is a read-only one written in full (such as `--homedir`, `--list-keys`, `--list-secret-keys`,
`--fingerprint`, `--with-colons`, `--verify`, `--list-dirs`, or `--armor --export` of a public key). Any other option, including the ones that
start a helper program (`--agent-program`, `--dirmngr-program`, `--photo-viewer`) and abbreviations, makes
the call refused. `gpg-agent` and `gpg-connect-agent` can start another program, so naming the folder
through them is refused. Exporting a secret key is refused with any keyring:
`gpg --export-secret-keys` and `--export-secret-subkeys` (also abbreviated), the
`--export-secret-key-*` options of `gpgsm` and the agent's `EXPORT_KEY`. `gpg-connect-agent` is refused when zn cannot see the commands it would read: the command line has a pipe, an input redirection (`<`, `<<`, `<<<`) or a `$` or backtick expansion; one of its options starts with `--r` or is a short option group containing `r` (`--run FILE`, `-r FILE`, `-rFILE`); or it uses a control command other than `/bye` and `/echo` (such as `/run FILE`). `gpg --export`, which
exports a public key, is not affected.

Template files named `.env.example`, `.env.sample` or `.env.template` (also with a
middle part, such as `.env.local.example`) can be read, because they are meant to
hold placeholders. Any other name, such as `.env.example.bak`, `.env.examplex` or
`.env.local`, stays blocked. zn judges these commands by the file name; it does not
open the file, and it does not follow a symbolic link. Keep real values out of
template files.

### Name, address and username

Besides checksummed personal data (cards, IBAN, national IDs, e-mail, phone), the
scrubber detects three personal fields that have no checksum: a person's name
(`PERSON_NAME`), a postal address (`POSTAL_ADDRESS`) and a username (`USERNAME`).
They are matched only when an explicit key sits next to the value, so a bare
name in text is never touched. Only the value is replaced; the key stays.

| Type | HTTP header keys | Query string and form keys |
|---|---|---|
| `PERSON_NAME` | `X-User-Name`, `X-Full-Name` | `full_name`, `fullname`, `name` |
| `POSTAL_ADDRESS` | `X-Address` | `address` |
| `USERNAME` | `X-Username`, `X-User`, `X-Forwarded-User`, `X-Remote-User` | `username`, `user`, `login` |

- Keys are case-insensitive. A header value runs to the end of the line (or to
  the closing quote when the header sits in JSON or in `curl -H '...'`). A query
  or form value runs to the next `&`; spaces must be encoded (`+` or `%20`)
  inside a query string. A `key=value` line is also read when the key starts in
  column 0.
- Only headers, query strings and form bodies are in scope. Code (keyword
  arguments such as `f(user=x)`), JSON schemas, `package.json` and ALL-CAPS
  environment variables (`USER=...`) are not matched.
- Empty values, placeholders (`${USER}`, `<name>`, `null`, `anonymous`) and
  values that cannot be what the key says are skipped: `name=build` is not a
  person, and a generic `name=` needs two capitalised words. A username must
  be a plain token (letters, digits, `.`, `_`, `-`) and not `root`, `admin`,
  `ubuntu` or similar. An address needs a number and at least two words, so
  URLs, e-mails, IPs and wallet addresses are skipped.

They are personal data, not secrets: they follow the scrubber's `pii` setting
(`pii: false` turns all personal data off) and can be switched off one by one
with `pii: { name: false, address: false, username: false }`. They are on by
default.

A prompt that contains a secret is not sent. In prompts, zn also blocks a
value of 8 characters or more given to a credential name, in the middle of a
sentence too
(`my key is STRIPE_KEY=...`, `DB_PASSWORD=...`), unless the value is a
placeholder (`changeme123`, `<key>`), a reference (`${API_KEY}`,
`__ZN_STRIPE_KEY__`) or code. Store the value with `zn secret set NAME` and
write `__ZN_NAME__` in the prompt instead.

The block message names the credential when the text shows its name, for example
`this prompt was not sent because it contains a secret (DB_PASSWORD)`. The value is never shown.

A value that says it is fake is a placeholder and is not blocked, on purpose, so examples and test data still work.
`STRIPE_KEY=FAKE_NOT_A_REAL_KEY_1234` passes silently. A value counts as fake when it contains a word such as
FAKE, DUMMY, EXAMPLE, MOCK, SAMPLE, PLACEHOLDER or CHANGEME. Use a real value only through the vault.

Codex runs new hooks only after you trust them: open Codex and use `/hooks`.

On a computer managed by an organization, Claude Code can be set up to ignore
the hooks and MCP servers you install yourself (`disableAllHooks`,
`allowManagedHooksOnly`, `managed-mcp.json`, or an MCP allowlist or denylist),
and it does not tell you. `zn hooks install claude-code` and `zn-gate status`
read the managed settings files on this computer and your own settings, and
say when one of these stops zn's hooks or its `secrets` server. Ask your
administrator to add zn to the managed settings. Policy sent through claude.ai,
device management (MDM) or the Windows registry is not read, and when such a
policy exists Claude Code may ignore the managed settings files; `claude
doctor` and `/status` show which source Claude Code used.

## 4. Let a command use a secret

A program gets a secret through its environment, never through its arguments:
an argument is visible to every process of your user (`ps`) and ends up in
command-line logs, so zn does not put a value there. If the agent writes a
marker such as `__ZN_NAME__` in a command's arguments, zn refuses the command
and tells the agent to pass the secret as an environment variable instead.

Store the secret under the name the program reads and allow that program. For
example, `psql` reads its password from `PGPASSWORD`:

```bash
zn secret set PGPASSWORD --command psql
```

The agent then runs the command through `zn run`, naming the secret with
`--secrets`:

```bash
zn run --secrets PGPASSWORD -- psql -h db.example.test -U app -c "select 1"
```

The value goes only into that process's environment. Its output is masked (raw,
base64, hex and URL-encoded forms come back as the marker; standard output and
standard error are masked separately, so a value that a program splits between
the two is not caught), and the first time the vault asks you to confirm in its
dialog or its terminal. That prompt shows the exact program that will run.
Changing a secret's policy (`zn secret allow`) is confirmed the same way. The
agent cannot answer these prompts from its own terminal.

A marker in the environment that `zn run` inherits (for example a value from
a shadowed `.env` that your shell or direnv loads) is filled in the same way,
when the secret allows that program and you have approved it
(`zn secret approve NAME --command psql`).

Allow a specific program. `node`, `python`, `npm`, `make` and other
interpreters run any code they are given, so allowing one lets every script it
runs read the secret; zn warns you when you do.

What an environment variable does and does not hide:

- It is not in the process list (`ps`), in shell history, or in a log of the
  command line.
- Other processes of your user can still read it (on Linux, from
  `/proc/<pid>/environ`), and the program can pass it on. If the program
  copies the value into the arguments of another program (for example
  `sh -c 'psql "$PGPASSWORD"'` expands it into the arguments of `psql`), that
  copy is visible again. Let the program read the variable itself, or take
  the secret from standard input or a file where it supports that.
- The loader and interpreter start-up variables are removed from the
  environment while values are injected; see
  [threat-model.md](threat-model.md#starting-the-approved-program).

## 5. Let the agent call an API

For HTTP APIs, use the `secrets` MCP server instead of putting the value in a
process. `zn hooks install` prints how to register it for your agent. The agent
calls `secrets_http_request` with the marker in a header:

```json
{ "method": "GET", "url": "https://api.github.com/user",
  "headers": { "Authorization": "Bearer __ZN_GITHUB_TOKEN__" } }
```

zn sends the request only to the secret's `allowHosts`, only with the value in
headers (the URL or the body need `zn secret allow NAME --in query|body`), and
returns the response with secrets replaced by markers. There is no tool that
returns a value.

Only a secret in `proxy` mode is sent this way, which is what `zn secret set
NAME --host api.github.com` stores. A secret stored for a program (`env` mode,
`--command`) or for a file (`file` mode) is never sent over HTTP by this tool,
even if it also has an allowed host: the tool refuses it and nothing is sent.
Change the mode yourself with `zn secret allow NAME --mode proxy` if the API
really needs it.

## MCP server configs

MCP server configs (`.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`,
`.codex/config.toml`, `claude_desktop_config.json`, Antigravity's
`mcp_config.json` and similar) often hold a key in plain text, in the server's
`env`, in a header or in its arguments, and then travel with the repository or
a backup. `zn scan` and `zn audit` find them, and never print the value: they
show the kind (environment variable, header, argument, URL), the name that
holds it, the file and the line.

```bash
zn scan .                  # this project's MCP configs, with the rest of the scan
zn scan --include-home     # also your own MCP configs (Claude Desktop, Claude Code, Cursor, Codex, ...)
zn audit .                 # the same finding as ZNA011, also as SARIF for code scanning
```

`--include-home` reads a config only when its real path, after following every symbolic link (also on a folder such as `~/.codex`), is inside your home folder. In `~/.claude.json` the key Claude Code uses to log in (`primaryApiKey`) is not reported, because moving it would break the login.

What the check calls a credential: a value under a name that ends in a secret
word (`BRAVE_API_KEY`, `token`, `password`, `Authorization`, `X-Api-Key`), the
value after a credential flag in `args` (`--api-key`, `--token`), and a key in a
URL (`?api_key=...`). It does not report a reference (`${NAME}`, `$NAME`,
`__ZN_NAME__`), a placeholder, a file path or a value that reads as ordinary
text.

To fix one:

1. Store the value: `zn secret set BRAVE_API_KEY` (it asks for the value at a
   hidden prompt).
2. Allow the server's program to use it: `zn secret allow BRAVE_API_KEY
   --command npx` (use the program the server's `command` runs).
3. Remove the value from the file and start the server through `zn run`: set
   the server's `command` to `zn` and put `run`, `--secrets`, `BRAVE_API_KEY`,
   `--` and the old command first in `args`. The server gets the value as the
   environment variable `BRAVE_API_KEY`, only inside that process (section 4
   above). A key that was a command-line argument (`--api-key ...`) has to move
   to an environment variable the server reads: `zn run` does not fill a marker
   written in an argument.
4. For a header or a URL of a remote server there is no process to start, so
   refer to an environment variable instead, written the way your agent
   expects (`${BRAVE_API_KEY}` in Claude Code, `${env:BRAVE_API_KEY}` in
   Cursor and VS Code, `{env:BRAVE_API_KEY}` in OpenCode), and keep the value
   in your shell settings or a secret manager. An agent that cannot read
   variables in its config (Claude Desktop does not) needs the server kept in
   a file outside the repository.
5. Rotate the value if the file was ever committed, synced or shared.

## AWS documentation example keys

Access key ids are redacted by their format, whatever their last characters
are. The key id used in AWS documentation (it ends in `EXAMPLE`) is
redacted too, for every prefix (`AKIA`, `ASIA`, `ABIA`, `ACCA`). A real key id
is never skipped because of how it ends, and redacting a documentation
example costs nothing.

## Egress allowlist for `zn run`

Off by default. `zn run --egress-allow HOST[:PORT],... -- <command>` starts a
proxy on `127.0.0.1` (random port) for the command's lifetime and sets
`HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` (and lowercase forms) to it, with
`NODE_USE_ENV_PROXY=1`. `NO_PROXY` is removed, so the command cannot route
around the proxy with it. The proxy opens CONNECT tunnels and `http://`
requests only to the listed hosts. Other requests get 403 before any DNS
lookup, and zn logs the refused host and port (never the body or headers).

- An entry is an exact host name or IP address. `api.example.com` does not
  allow `x.api.example.com` or `localhost`. An entry without a port
  allows every port of that host (so `github.com` also allows port 22); use
  `host:443` to allow only that port.
- It covers programs that read the proxy variables themselves (curl, gh,
  Python requests and urllib, axios). In Node it covers only versions that
  honour `NODE_USE_ENV_PROXY` (in our tests, 22.21 and later 22.x, and 24.5 and
  later; see `node --help` for `--use-env-proxy`). The `fetch` and `http`
  of an older Node, and SDKs built on a `fetch` without proxy support, ignore
  the variables and connect directly: they are not covered.
- An allowed name is trusted to resolve where it should: the proxy does not
  filter the address a listed name resolves to. CONNECT tunnels carry the
  client's own TLS server name and cannot be inspected.
- `--egress-allow` is not the `hooks.egressAllowHosts` setting, which lists
  hosts exempt from the personal-data check of the egress hook.
- It does not cover programs that ignore the variables, raw sockets, DNS
  lookups made by the program itself, or a command that unsets the variables.
  It is a guard for well-behaved tools, not a sandbox.

## Common mistakes

The mistakes below come up most with the vault and with `zn env shadow`. Run each fix in your own terminal.

1. **The vault is locked.** `zn secret list`, `zn run` and the other vault commands stop with "Your secret vault is locked." While it is locked, the hooks still redact what they can recognise, but with markers that cannot be restored. Fix: `zn unlock`, then run the command again.
2. **A secret name with a typo.** `zn run --secrets EXMPLE_API_KEY -- ...` stops with `zn run: Not found: secret EXMPLE_API_KEY is not in the vault` and exits `127`. Fix: `zn secret list` shows the exact names. A program that reads a fixed variable needs the secret under that name (`PGPASSWORD` for `psql`, see [section 4](#4-let-a-command-use-a-secret)).
3. **A program that is not allowed yet.** `zn run` exits `77` with "`env` is not allowed to use EXAMPLE_API_KEY yet" for a program the secret does not allow. Fix: `zn secret allow EXAMPLE_API_KEY --command <program>`, with the program you mean (see [section 4](#4-let-a-command-use-a-secret) for the warning about interpreters).
4. **A short value left in `.env`.** `zn env shadow` does not move a value shorter than 8 characters. It stays in clear text, and the command names it. Fix: `zn secret set API_KEY`, then put `__ZN_API_KEY__` in its place in the file (see [section 2](#2-move-your-env-values-into-the-vault)).
5. **Shadowing a file that was already committed.** `zn env shadow` changes the file, not the git history, so the old values stay in the history. Fix: rotate each value at its provider, and store the new one with `zn secret set NAME --force`. The `--force` option replaces the value, and you repeat the options the secret had (`--command`, `--host`), because they are not kept.
6. **Deleting the `~/.zn` folder by hand.** The vault is in it, and a deleted vault cannot be recovered. If you ran `env shadow`, the `.env` file then holds markers with no values behind them. Fix, before you delete: `zn env unshadow .env --backup <name>` puts the values back (the name is printed when you run `env shadow`). To remove the vault, use `zn vault purge` (see [Remove zn-gate](uninstall.md#4-your-env-files-and-the-vault)).

## Useful commands

| Command | What it does |
|---|---|
| `zn secret list` | Names, modes, hosts and commands (never values) |
| `zn secret rm NAME` | Remove a secret |
| `zn vault log` | Local vault audit log: who used which secret where (no values). Also `zn secret log`; `--since 1h` limits it. With the vault unlocked it checks the whole chain first and shows nothing if the check fails (the vault stores a warning); with the vault locked it says the chain was not checked. (`zn audit` reviews agent configs; see [audit.md](audit.md)) |
| `zn vault log export --otlp` | The same log as OpenTelemetry logs (OTLP/JSON Lines) for an OpenTelemetry Collector; `--since 7d`, `--out FILE`. An unlocked vault checks the chain first and refuses to export a log that does not verify; a locked vault cannot, so the export is refused unless you add `--unverified`, and then it warns that it is not a verified copy; `--out` refuses a symbolic link. See [team.md](team.md#export-the-audit-log-to-opentelemetry) |
| `zn vault verify` | Check the vault audit log's HMAC chain and compare its last record with the one the vault remembers. If the log was cut or replaced while the vault was locked or running, the vault keeps a warning (also after lock and unlock) and this command fails until you look into it and accept the log with `zn vault verify --acknowledge` in your own terminal (the vault asks you to confirm). The vault saves its checkpoint every minute and when it locks; if the vault process is killed, the records of the last minute may be missing without notice. Restoring an older `secrets.age`, with or without its older `audit.jsonl`, is not detected. After a power loss the check can report a false alarm |
| `zn lock` | Lock the vault now |
| `zn vault reset` | Forgot the passphrase? Sets the old vault aside (an encrypted backup) and starts a new, empty one. Your own terminal only; the old values are lost. See "If something fails" |
| `zn vault purge` | Deletes the vault for good: it lists every file (vault, token maps, audit log, all backups, session key), asks you to type `purge my vault`, deletes them and checks that none is left. Your own terminal only (`--yes` for a script); cannot be undone |
| `zn hooks uninstall <agent>` | Remove the hooks. For Claude Code it also removes zn's own `secrets` MCP server, and keeps any other server with that name |

If the vault is locked, the hooks still redact what they can recognise, but
with markers that cannot be restored (`__ZN_REDACTED_AWS_KEY__`), and remind
you to run `zn unlock`.

## Files that hold secrets, and how to remove each one

zn-gate keeps its files in a `.zn` folder in your home folder (`~/.zn`). If `ZN_HOME` is set, the same files are in that folder instead. [Files and folders](files-and-folders.md) lists the same paths with the command that creates each one. This section says what each file holds and how to remove it safely. Run every command in your own terminal, not through your agent.

Deleting the vault loses every value stored in it, and nothing brings them back. Before you remove the vault, put back the `.env` values you still need (see the last rows below).

### The vault

| File in `~/.zn` | What it holds | How to remove it safely |
|---|---|---|
| `vault/secrets.age` | Your named secrets, encrypted. The copies of `.env` files that `zn env shadow` set aside are kept here too. | One secret: `zn secret rm NAME`. Everything: `zn vault purge`, which loses all values. |
| `ENVBAK_X<hash>D<stamp>`, an entry inside `vault/secrets.age` (not a separate file) | The original `.env` file that `zn env shadow` set aside. | `zn secret rm NAME` deletes the copy, so use it only after you have restored what you need. `zn-gate env unshadow FILE --backup NAME` only restores the `.env` file; it does not delete the copy. |
| `vault/<32 hex characters>.age`, one per project | The values zn-gate detected in one project, so that it can put the markers back there. | `zn vault forget DIR`, for that project's folder, while the vault is locked. |
| `vault/identity.age` | The vault key, protected by a passphrase. It exists only on a computer with no system keychain. | Do not delete it by hand: without it the vault cannot be opened. `zn vault purge` removes it. |
| `vault/keychain.json` | Vault settings: which keychain holds the vault key, and its public part. No secret values. | Do not delete it by hand. `zn vault purge` removes it. |
| `audit.jsonl` | The vault audit log: which secret was used, and when. It holds no values, and each line is chained to the one before. | `zn-gate uninstall` (answer yes to the second question), or `zn vault purge`. By hand, you break the chain that `zn vault verify` checks. |
| `vault-backup-<date>` | An encrypted copy of an old vault, made by `zn vault reset`. | `zn vault purge` removes every backup. There is no command for one backup alone. |

The vault key is also stored in your system keychain, under the name `zn-vault` (set `ZN_KEYCHAIN_SERVICE` to use another name). `zn vault purge` removes that entry too. The API key for `zn-gate connect` is stored under the name `zn-cloud`, or in the vault. `zn-gate disconnect` removes it, and asks whether to also revoke it on usezn.com (see [Connect](connect.md)).

To delete the vault, follow [Remove zn-gate](uninstall.md#4-your-env-files-and-the-vault).

### Other files in `~/.zn`

| File | What it holds | How to remove it safely |
|---|---|---|
| `run/session.key` and `run/vault.sock` | The session key and socket of the running vault. zn-gate removes them when the vault locks. | `zn lock`. Do not delete them while the vault is unlocked. |
| `config.json` | Your settings, for example `hooks.blockDestructiveCommands`. It also has a marker for the cloud key: where the key is, and its last four characters. It never holds the key. | `zn-gate disconnect` removes the cloud key and its marker, and nothing else. Deleting the file resets your settings to the defaults, and loses no secret. |
| `evidence.jsonl` and `evidence.damaged.jsonl` | The decision log: what zn-gate allowed or blocked. The `damaged` file is an old log moved aside after it was found broken. | No command. Delete it by hand; deleting it does not touch any secret. |
| `stats.json` | Counts per day, such as checks and blocks. No values. | No command. Delete it by hand. `ZN_STATS=off` stops the counting. |
| `requests.jsonl` | A record of each time an agent asked for a secret: the name, the agent and the reason it gave. No value. | No command. Delete it by hand; the agent can ask again. |
| `package-registry-cache.json` | Saved answers to package lookups. | No command. Delete it by hand; the next lookup fetches the answer again. |
| `team.json`, `org-policy.json`, `team-upload.json`, `team-upload.lock` | The copies of the policy and the upload state of a zn Team, on a computer that joined one. | Do not delete them by hand: the hooks read them. Run `zn-gate team leave` (see [Team](team.md#leaving)). |
| `team-notice.json` | A record of which team notices were already shown, so that each one shows once. | No command. Deleting it only lets a notice show again. `zn-gate team leave` does not remove it. |
| `hooks/` | The launcher scripts that your agent's hooks start. No secrets. | Run `zn-gate hooks uninstall AGENT` first. If you delete the folder while the hooks are still installed, the hooks cannot start, and `zn-gate check` reports the agent as NOT protected. |

### Files outside `~/.zn`

| File | What it holds | How to remove it safely |
|---|---|---|
| Your `.env` files | Real values, or markers after `zn env shadow`. | `zn-gate env unshadow FILE --backup NAME` writes the original values back into the file, in plain text. Do this before you remove the vault. |
| `<settings file>.bak-zn-<stamp>` | A copy of an agent's settings file, made before `hooks install` or `hooks uninstall` changed it. | No command. Delete it by hand after you have checked the current settings. |
| `<config file>.bak.<number>` | A copy of an MCP config, saved before `init --wrap-mcp` changed it. | `zn-gate init --revert` puts the saved copy back. Delete the copy by hand only after you have checked the restored file. |

When you have finished, `npx -y zn-gate check` shows what is still set up. The [uninstall guide](uninstall.md#piece-by-piece) gives the full order for removing zn-gate.

## How the vault file is encrypted, and which kind you have

`zn vault status` prints a `Key:` line with the kind of key your vault file is encrypted to:

```text
Key: hybrid (ML-KEM-768 + X25519)
```

```text
Key: X25519 only (made by an older version)
```

- **Hybrid (ML-KEM-768 + X25519).** New vaults use an [age](https://age-encryption.org) hybrid identity. The file can be opened only with the vault key, and the hybrid scheme combines a post-quantum key exchange (ML-KEM-768) with X25519, so it stays closed as long as either one holds.
- **X25519 only.** A vault created by an older version uses a plain X25519 age identity. It works as before, and nothing in your daily use changes.
- **Passphrase mode.** When there is no system keychain, the vault key is wrapped with your passphrase (scrypt) in `vault/identity.age`. This is about where the key is kept, and it is independent of the kind above.

**What this protects.** A copy of `secrets.age` that someone reads later, for example from a backup or a stolen disk, without the vault key. For a hybrid vault that includes a future attacker with a quantum computer, who would have to break both parts of the scheme. For an X25519-only vault, a future quantum computer that can break X25519 could open a copy of the file that was saved earlier.

**What this does not protect.** The vault key itself in your system keychain (or the passphrase, for a passphrase vault): whoever can use it can open the file. Nor the unlocked vault: while it is unlocked, the decrypted secrets are in the memory of the vault process, as the [threat model](threat-model.md) describes. Malware running as your user is outside this protection.

### If `Key:` says X25519 only

There is no in-place migration yet, and zn does not re-encrypt an older vault when you write to it. Your options today:

- **Keep using it.** It is still encrypted and every protection except the one against a future quantum computer reading a copied file applies as before.
- **Start a new vault.** `zn vault reset` sets the old vault aside and the next `zn unlock` creates a new hybrid vault, but the stored values are **not** carried over: store them again with `zn secret set NAME` or `zn env shadow .env`, and keep the originals in your own password manager first. See [If something fails](#if-something-fails).
- **On a computer that belongs to a zn Team organization**, `zn vault reset` is refused. Keep using the vault, which is still X25519-protected, or ask your team administrator.
- **Old backups.** The `vault-backup-<date>` folders that `zn vault reset` leaves in `~/.zn` keep the old X25519 files until you run `zn vault purge`, which also deletes the current vault and its token maps (see [Useful commands](#useful-commands)).

## If something fails

- **You see `__ZN_REDACTED_...` markers**: the vault is locked. Run `zn unlock`.
- **No confirmation dialog appears** (a server, or SSH): run `zn lock` and then `zn unlock --foreground` in a terminal of its own and answer there.
- **You updated zn-gate and secrets still show as markers in the hooks**: the vault is still the old version. Run `zn vault status`, then `zn unlock`, which restarts it.
- **Codex does not run the hooks**: open Codex and approve them with `/hooks`.
- **Claude Code ignores the hooks on a computer managed by an organization**: `zn hooks install claude-code` and `zn-gate status` say when a managed setting stops them. Ask your administrator to add zn to the managed settings.
- **You forgot the vault passphrase**: nobody can recover it, so the values in that vault cannot be opened again. Run `zn lock`, then `zn vault reset` in your own terminal and type `reset my vault` when it asks. zn keeps the old vault in a `vault-backup-<date>-<time>` folder inside `~/.zn`, and the next `zn unlock` creates a new empty vault. The backup stays encrypted; `zn vault purge` is the separate command that deletes it, with the vault and its token maps. Store your values again with `zn env shadow .env` or `zn secret set NAME`, and rotate any secret you cannot re-enter. It refuses if your agent runs it, if there is no terminal, or if this computer belongs to a zn Team organization.
- **You want your old `.env` back**: run the restore command that `zn env shadow` printed, for example `zn env unshadow .env --backup <name>`, in your own terminal.
- **Not sure what is protected**: run `npx -y zn-gate check`.

## Common questions about the vault

**Where does the vault live?**
In `~/.zn/vault/` on your computer (or in the `vault` folder inside the folder
that the `ZN_HOME` variable names). Your named secrets are in `secrets.age`, an
encrypted file. The same folder holds one more encrypted `.age` file for each
project (the values zn detected there) and `keychain.json` (settings, no
values), or `identity.age` when there is no keychain. zn writes no secret value
in clear in that folder. The key that opens the vault is in your OS keychain, or
behind your passphrase when there is no keychain. See
[step 1](#1-install-and-unlock-the-vault) and [Files and folders](files-and-folders.md).

**Does the agent ever see a secret value?**
It is not meant to. The agent works with markers. `zn secret get` and
`zn secret reveal` do not print a value: they refuse and point you to `zn run`.
The `secrets` MCP server has four tools (`secrets_list`, `secrets_http_request`,
`secrets_render_file` and `secrets_request`), and none of them returns a value.
A value goes only to the program, the host or the file you allowed, and zn masks
the output and the response. `secrets_render_file` does write real values into
the file you allowed, and masking is a safety net, not a boundary: read
[the limits](threat-model.md). See [step 4](#4-let-a-command-use-a-secret) and
[step 5](#5-let-the-agent-call-an-api).

**Can the agent change what a secret is allowed to do?**
Not on its own. `zn secret set`, `rm`, `allow` and `approve` refuse to run
inside an agent's shell and need your own terminal. `allow`, `approve` and the
first use of a secret by a command are also confirmed in the vault's own
prompt, which is a system dialog or the `zn unlock --foreground` terminal.
`zn secret rm` asks you to confirm in the terminal where you ran it.

**How do I remove one secret?**
Run `zn secret rm NAME` in your own terminal and confirm. To see the names
first, run `zn secret list` (it never prints values). To delete everything, see
`zn vault purge` in [Useful commands](#useful-commands).

**I forgot my passphrase. Can I get my secrets back?**
No. Nobody can recover them. `zn vault reset` sets the old vault aside as an
encrypted backup, and the next `zn unlock` starts a new, empty one. It refuses
on a computer that belongs to a zn Team organization. The steps are in
[If something fails](#if-something-fails).

**How do I move to another computer?**
No command exports or syncs the secret values in the vault: `zn export` and
`zn vault log export` write logs, and `zn team sync` downloads your
organization's policy and uploads the audit log. So the vault does not travel.
On the new computer, install zn-gate, run `zn unlock`, and store your values
again with `zn secret set NAME` or `zn env shadow .env`. Keep the originals in
your own password manager so you can do this.

Words you do not know? See the [glossary](glossary.md).

## Related pages

- [Team setup on a developer machine](team.md): organization policy, managed settings and the audit log for a team.
- [Agent compatibility](compat.md): what each supported agent can and cannot do with zn-gate's hooks.
- [Threat model](threat-model.md): what the scrubber and the broker protect, and what they do not.
- [`zn audit`](audit.md): review a repository's agent configuration before you open it.
- [Troubleshooting](troubleshooting.md): the messages you are most likely to meet, and what to do.
