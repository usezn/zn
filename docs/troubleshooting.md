# Troubleshooting

The eighteen messages people most often meet when they first use zn-gate: what each one means and what to do. After them, [Block and warn reasons, by family](#block-and-warn-reasons-by-family) explains the other messages zn-gate prints when it stops or questions something. Each message is copied as zn-gate prints it. A part in angle brackets, such as `<agent>`, is a blank that zn fills in for you.

Run every command in your own terminal, not through your AI agent. New here? Start with [First 5 minutes](first-5-minutes.md). Words you do not know are in the [glossary](glossary.md).

## Which page answers which question

Start here if you are not sure the message you met is in this page.

| If you want to know | Read |
|---|---|
| What one error message means and what to do | [Symptoms by command](#symptoms-by-command) below, then [Block and warn reasons, by family](#block-and-warn-reasons-by-family) |
| Why your agent was blocked, in plain words | [Why was this blocked?](why-was-this-blocked.md) |
| What an exit code means, in a script or in CI | [Exit codes](exit-codes.md) |
| Whether zn-gate works and your hooks are installed | [Check that it works](check.md) |
| How to update or remove zn-gate | [Upgrading zn-gate](upgrading.md) and [Remove zn-gate](uninstall.md) |
| Which files and folders zn-gate reads or writes | [Files and folders](files-and-folders.md) |
| Which command to use for a task | [Command cheat sheet](commands-cheatsheet.md) |

## Reporting without secrets

Before you paste zn-gate output into an issue, a discussion or a chat, go through this list. Run every command in your own terminal.

1. **Start with `zn-gate check --json`.** It holds no secret values and writes your home folder as `~`. The [checklist of commands to paste](examples/doctor-before-asking-for-help.md) lists what to run and what each command prints.
2. **Read `zn why` and `zn evidence` output before you paste it.** A record in the decision log keeps only the first 120 characters of what was checked, with secrets replaced first, and `zn why` removes secrets from that text once more. Redaction works by recognising the format of a secret: a password written in a sentence, or a value zn does not recognise, stays as it is. The full text of a command or a file is not kept, only a SHA-256 hash of it. When you export the log with `zn-gate evidence --export`, paste only the records you need.
3. **Read `zn audit` output before you paste it.** Each `evidence:` line is cut to 160 characters, secrets in it become `[REDACTED:<TYPE>]`, and every URL is shortened to `scheme://host[:port]`. It still shows file names and lines from your own project, and a password written in prose is not redacted. See [what an audit report shows](audit.md#limitations).
4. **Never paste these files or values:**
   - the vault files in `~/.zn` (`vault/secrets.age`, `vault/identity.age`, `vault/keychain.json`), `run/session.key`, any `vault-backup-<date>` folder, and `config.json`;
   - your `.env` files, and credential files such as `~/.aws/credentials`, `~/.netrc` and `~/.kube/config`;
   - your zn API key (`zn_` followed by 48 characters), the value of `ZN_API_KEY` or `--key`, and a team join token (`znj_...`).

   The [list of files and folders](files-and-folders.md#who-creates-each-one-and-how-to-remove-it) says what each file in `~/.zn` is.
5. **Look over verbose output.** `ZN_VERBOSE=1` and `DEBUG=zn` add technical details of errors. Read them like the rest, and leave out paths or names you would not share.
6. **If a secret went into a post, treat it as leaked.** Replace the secret first, then remove the post. You can revoke a zn API key at <https://usezn.com/api-keys/>.

## Symptoms by command

Find the command you ran, then the symptom that matches.

- `init`
  - [Node.js is too old](#1-nodejs-is-too-old)
  - [`npx: command not found`](#2-npx-command-not-found)
  - ["running scripts is disabled on this system" (Windows)](#3-running-scripts-is-disabled-on-this-system-windows)
  - [It needs you at your own terminal](#4-it-needs-you-at-your-own-terminal)
  - [Init cannot install zn-gate: no internet connection](#12-init-cannot-install-zn-gate-no-internet-connection)
  - [Init stops the npm install after 3 minutes](#13-init-stops-the-npm-install-after-3-minutes)
- `check`
  - [Your agent ignores zn's hooks on a managed computer](#9-your-agent-ignores-zns-hooks-on-a-managed-computer)
  - [The Claude Code plugin rejects every call, or its MCP servers show "Failed to connect"](#11-the-claude-code-plugin-rejects-every-call-or-its-mcp-servers-show-failed-to-connect)
  - ["zn: part of zn-gate is missing from this installation"](#zn-part-of-zn-gate-is-missing-from-this-installation--zn-something-went-wrong-inside-the-zn-hook)
  - [Hooks are installed but your agent shows no zn-gate activity](#hooks-are-installed-but-your-agent-shows-no-zn-gate-activity)
- `scan` and `audit`
  - ["Exposed credential detected by DLP filter"](#exposed-credential-detected-by-dlp-filter)
  - ["Unknown command" / "unknown argument" / "Target path does not exist"](#unknown-command--unknown-argument--target-path-does-not-exist----format-for-scan-must-be-text-json-or-github--please-provide-text-to-analyze)
- `secret`, `unlock`, `lock` and `vault`
  - ["Your secret vault is locked"](#5-your-secret-vault-is-locked)
  - [Your agent was blocked: ".env holds plain-text secrets"](#6-your-agent-was-blocked-env-holds-plain-text-secrets)
  - ["zn could not use your secret vault"](#zn-could-not-use-your-secret-vault-error)
  - ["`zn unlock` fails on a computer with no keychain"](#zn-unlock-fails-on-a-computer-with-no-keychain)
  - ["Lock the vault first"](#lock-the-vault-first)
  - ["The vault is already unlocked"](#the-vault-is-already-unlocked)
- `run`
  - ["zn run: Not found: secret `<NAME>` is not in the vault"](#zn-run-not-found-secret-name-is-not-in-the-vault)
- `team`
  - ["invalid join token (expected znj_...)" / "No join token given"](#invalid-join-token-expected-znj_--no-join-token-given)
  - ["This join token is expired, already used or not valid"](#this-join-token-is-expired-already-used-or-not-valid)
  - ["Could not reach the zn server"](#could-not-reach-the-zn-server)
  - ["Your admin has not published a policy yet"](#your-admin-has-not-published-a-policy-yet)
  - ["An admin removed this machine from the organization"](#an-admin-removed-this-machine-from-the-organization)
  - ["Your organization is not active on zn right now"](#your-organization-is-not-active-on-zn-right-now)
- `evidence`
  - ["the evidence log ... is damaged"](#10-the-evidence-log--is-damaged)
- `connect`
  - [`zn-gate connect` does not accept your key](#7-zn-gate-connect-does-not-accept-your-key)
  - ["will not send the saved key" (TLS settings)](#8-will-not-send-the-saved-key-tls-settings)

## Symptom index

- [Node.js is too old](#1-nodejs-is-too-old)
- [`npx: command not found`](#2-npx-command-not-found)
- ["running scripts is disabled on this system" (Windows)](#3-running-scripts-is-disabled-on-this-system-windows)
- [It needs you at your own terminal](#4-it-needs-you-at-your-own-terminal)
- ["Your secret vault is locked"](#5-your-secret-vault-is-locked)
- [Your agent was blocked: "`.env` holds plain-text secrets"](#6-your-agent-was-blocked-env-holds-plain-text-secrets)
- [`zn-gate connect` does not accept your key](#7-zn-gate-connect-does-not-accept-your-key)
- ["will not send the saved key" (TLS settings)](#8-will-not-send-the-saved-key-tls-settings)
- [Your agent ignores zn's hooks on a managed computer](#9-your-agent-ignores-zns-hooks-on-a-managed-computer)
- ["the evidence log ... is damaged"](#10-the-evidence-log--is-damaged)
- [The Claude Code plugin rejects every call, or its MCP servers show "Failed to connect"](#11-the-claude-code-plugin-rejects-every-call-or-its-mcp-servers-show-failed-to-connect)
- [Init cannot install zn-gate: no internet connection](#12-init-cannot-install-zn-gate-no-internet-connection)
- [Init stops the npm install after 3 minutes](#13-init-stops-the-npm-install-after-3-minutes)
- [`'zn' is not recognized as an internal or external command`](#14-zn-is-not-recognized-as-an-internal-or-external-command)
- [Your agent says "zn-gate is not installed any more"](#18-your-agent-says-zn-gate-is-not-installed-any-more)
- [Hooks are installed but your agent shows no zn-gate activity](#hooks-are-installed-but-your-agent-shows-no-zn-gate-activity)
- ["`zn unlock` fails on a computer with no keychain"](#zn-unlock-fails-on-a-computer-with-no-keychain)
- [Messages from commands you run yourself](#messages-from-commands-you-run-yourself): files and folders; the gateway; `zn team`; vault commands; `connect` and `disconnect`; the Python package
- [Also useful](#also-useful): TLS certificates and trust stores; npm EACCES

## 1. Node.js is too old

```text
zn-gate needs Node.js 18 or later, and this is Node.js v12.22.9.
Install the LTS version from https://nodejs.org/ (or run: nvm install --lts), then run the command again.
```

**What it means:** zn-gate is a Node.js program and your computer has a version that is too old. The version number in the message is yours and will differ.

**What to do:**

1. Install the LTS version from [nodejs.org](https://nodejs.org/), or run `nvm install --lts` if you use nvm.
2. Open a new terminal and check with `node --version`. It must say 18 or higher.
3. Run your command again.

## 2. `npx: command not found`

**What it means:** Node.js is not installed, or this terminal was opened before you installed it. `npx` and `npm` come with Node.js.

**What to do:** install the LTS version of [Node.js](https://nodejs.org/), open a new terminal and run the command again. Check with `npx --version`.

## 3. `running scripts is disabled on this system` (Windows)

**What it means:** Windows PowerShell blocks the script that starts `npm` and `npx` by default. Nothing is wrong with zn-gate. PowerShell prints the message as `npx.ps1 cannot be loaded because running scripts is disabled on this system.` (the file is `npm.ps1`, `npx.ps1` or `zn.ps1`, depending on the command). Microsoft explains the setting in [about_Execution_Policies](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_execution_policies?view=powershell-7.6).

**What to do, any one of these:**

- Use the `.cmd` versions: `npx.cmd -y zn-gate init`, or `npm.cmd install -g zn-gate`.
- Run the same commands in Command Prompt instead of PowerShell.
- Allow local scripts for your account: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`. This relaxes a PowerShell protection for your user account: scripts downloaded from the internet must be signed, and local scripts run. Using the `.cmd` forms (`npx.cmd`, `zn.cmd`) avoids changing it.

More in the [README](../README.md#install).

## 4. It needs you at your own terminal

You may see one of these:

```text
zn hooks: Not allowed: zn hooks install needs an interactive terminal. Open a terminal window yourself and run it there.
zn env: Not allowed: zn env shadow needs an interactive terminal. Open a terminal window yourself and run it there.
zn-gate connect needs an interactive terminal. Open a terminal window yourself and run it there.
<command> must be run by you in your own terminal, not by an AI agent (detected CLAUDECODE).
An AI agent is running this, so zn only prints the steps: installing hooks is your decision. Nothing was changed.
```

**What it means:** some steps change your settings or touch your secrets, so zn only runs them when a person types them. It refuses when your AI agent runs them, or when a script runs them with nobody at the keyboard. This is on purpose. Nothing was changed.

**What to do:** open a terminal window yourself (not the agent's window) and run the same command there. If you only see `started from ...`, zn thinks an agent is above your terminal in the process chain. Open a fresh terminal window from your system menu and try again. For `init`, the steps printed under the message are the commands to run.

## 5. `Your secret vault is locked`

```text
Your secret vault is locked. Unlock it in this terminal with: zn unlock. Then run this command again.
```

**What it means:** zn keeps the real values of your secrets in an encrypted vault, and the vault is closed. It locks itself after 30 minutes without use, after 8 hours at most, or when you restart your computer. If `zn` is not installed on your computer, the message gives the `npx -y zn-gate@<version> unlock` form instead.

**What to do:**

1. Run `zn unlock` in your own terminal. It may ask for a passphrase. Type it yourself: zn never reads it from your agent.
2. Run `zn vault status` to see that it says unlocked.
3. Run the command that failed again.

More in [secrets](secrets.md). If it asks for a terminal to enter the passphrase and you have none (for example over SSH), see "If something fails" there.

**If the passphrase is right but the vault will not open:** `zn unlock` says so when the vault file is damaged or the system keychain refuses. It then names the damaged file and tells you to restore it from a backup first. Do not run `zn vault reset` before you try that: it would delete values that may still be fine. Run `zn vault verify` to see whether the vault files are intact, restore the vault folder from a backup if you have one, or sign in to the user account that created the vault. With no backup, `zn vault reset` is the way out: it sets the old vault aside and starts empty, so the values saved in it are lost. If a keychain is the cause, the message names it.

**If the keychain refuses:** `unlock` names the one your computer uses and one next step. On macOS, choose Allow in the Keychain window, or open Keychain Access and allow zn to use the item `zn-vault`. On Windows, check that Credential Manager works for your account (open it from the Start menu). On Linux, make sure your keyring is unlocked by logging in to your desktop session; if the `secret-tool` program is missing, install the `libsecret-tools` package (for example `sudo apt install libsecret-tools`). When the vault is being created, you can use a passphrase instead: `zn unlock --backend passphrase`. For the technical code that the keychain returned, run the command again with `ZN_VERBOSE=1`.

**If the vault does not answer:** `The vault is not answering` means the vault is slow or was left over from a crash. Run `zn lock`, then `zn unlock`. If `unlock` says the vault did not start in time or stopped while starting, run it again; if it keeps happening, restart your computer and open an issue with the output of `ZN_VERBOSE=1 zn unlock`.

**If `zn vault verify` says the vault audit log did not pass its check:** do not delete or edit the log. It is the record of what the vault did, and a change to it is what the check finds. Keep a copy of `~/.zn/audit.jsonl`, then open an issue; `zn vault verify` with `ZN_VERBOSE=1` prints the reason. If the message says the log "was changed behind the vault", and you have looked into it (for example you know a disk problem or a restore cut the log), run `zn vault verify --acknowledge` in your own terminal to accept the log as it is now; the warning stays in the log. If it says the log "does not verify on its own", the chain itself is broken and cannot be accepted.

For the other messages of `zn unlock`, `zn lock` and `zn vault forget` (cancelled prompts, passphrases that do not match, `--ttl` and `--idle`, the clipboard), see [Messages from the vault commands](#messages-from-the-vault-commands-zn-unlock-zn-lock-zn-vault-forget).

**If you forgot the passphrase:** nobody can recover it, zn included. That is what keeps your secrets safe. After three wrong passphrases in a row (other errors do not count), `zn unlock` points you to the way out:

```text
Forgot the passphrase? `zn vault reset` starts a new, empty vault (the old values are lost).
```

1. Run `zn lock` if the vault is unlocked, then run `zn vault reset` in your own terminal. It does nothing in a script or when your AI agent runs it.
2. Read what it says, then type `reset my vault` and press Enter. Anything else cancels and changes nothing.
3. zn saves the old vault in a folder named `vault-backup-<date>-<time>` inside your zn folder (`~/.zn`), then removes it. The values stored in it are lost, because only the old passphrase opens them. If you find the passphrase later, the backup still opens with it. The reset never deletes that backup: when you no longer need it, run `zn vault purge` in your own terminal. It lists every file (the vault, token maps, backups and session key), asks you to type `purge my vault`, deletes them and checks that none is left.
4. Run `zn unlock` to create the new vault, then store your values again, for example `zn env shadow .env` or `zn secret set NAME`. Rotate any secret you cannot re-enter from another source.

If your computer is part of a zn Team organization, `zn vault reset` refuses, because a reset would remove the organization's controls. Ask your administrator.

## 6. Your agent was blocked: `.env holds plain-text secrets`

```text
zn: .env holds plain-text secrets, and secret values never go to the model (rule: secret-file:dotenv). Ask the user to run `zn env shadow .env` in their terminal: it moves the values to the local vault and leaves __ZN_<NAME>__ markers you can read and use.
```

**What it means:** your agent tried to read a file with secrets in plain text. zn stopped it, so the secrets did not reach the agent. This is zn working, not an error.

**What to do:**

1. If the agent needs a value from that file, run `zn env shadow .env` yourself in your own terminal. The values move to the vault and the file keeps markers such as `__ZN_API_KEY__` that the agent can use.
2. If you did not expect the read, ask your agent why it wanted that file, and do not look for a way around the block.
3. If the message says `Still holding a value: NAME`, that variable has a secret-looking name and still holds a value. If you have not run `zn env shadow .env` yet, run it first: it moves values of 8 characters or more into the vault. Any names still listed after that hold short values that it does not move. Store each one with `zn secret set NAME` and write `__ZN_NAME__` in its place in the file, or leave it empty. Variables with ordinary names, such as `PORT=8080`, never block.
4. To put your old `.env` back, run the restore command that `zn env shadow` printed, for example `zn env unshadow .env --backup <name>`.

More in [secrets](secrets.md) and [what the check means](check.md).

## 7. `zn-gate connect` does not accept your key

`connect` prints its problems on the error output. If the message says `Could not reach usezn.com`, check your internet connection and run `zn-gate connect` again. If it says usezn.com `is not answering properly right now`, wait a few minutes and try again. In both cases nothing was saved. If it says the computer has no system keychain and the vault is locked, run `zn unlock` (it asks for a passphrase), then `zn-gate connect` again.

```text
That does not look like a zn API key (they start with zn_). Nothing was saved. Run `zn-gate connect` and paste the key again.
usezn.com did not accept this key (it may be revoked or mistyped). Nothing was saved. Run `zn-gate connect` and paste a valid key.
This key can do more than analyze text, and zn-gate only accepts a key limited to analyzing. Create an analysis-only key on the connect page and paste that one: <connect page address>
Nothing was saved.
```

**What it means:** `connect` is optional and turns on the cloud check. It saves a key only if the key is an analysis-only key that works. The message says which part failed. Nothing was saved, so nothing needs undoing.

**What to do:**

1. Create a new analysis-only key on the connect page named in the message. Do not use a full-access key.
2. Run `zn-gate connect` and paste the key at the hidden prompt. Never put the key on the command line.
3. To turn the cloud check off at any time: `zn-gate disconnect`.

For `Could not save the key` and everything about `disconnect` and `--revoke`, see [Messages from connect and disconnect](#messages-from-zn-gate-connect-and-zn-gate-disconnect).

More in [connect](connect.md). You do not need `connect` to use zn-gate: without it everything stays on your machine.

## 8. `will not send the saved key` (TLS settings)

```text
NODE_TLS_REJECT_UNAUTHORIZED is set in this terminal, so zn-gate will not send the saved key: it switches off the check that the connection really goes to usezn.com. Remove it (macOS or Linux: `unset NODE_TLS_REJECT_UNAUTHORIZED`; Windows PowerShell: `Remove-Item Env:NODE_TLS_REJECT_UNAUTHORIZED`) and try again.
```

**What it means:** your terminal has a setting that turns off the check of website certificates, changes how secure connections work, or could print or read your key. zn-gate refuses to send your saved key through such a connection. While you connect (nothing is saved yet) the message says `the key` instead of `the saved key`. Similar messages name `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `OPENSSL_CONF`, `NODE_DEBUG` or `NODE_OPTIONS` instead. Your local checks keep working.

**What to do:** zn-gate refuses on purpose: with that setting, someone between you and usezn.com could read your key. Nothing is broken, and the local checks keep working without the cloud check.

- If you set it yourself, for example for a test, remove it, open a new terminal and try again. On macOS or Linux, `unset NODE_TLS_REJECT_UNAUTHORIZED` (or the name in the message) removes it for this terminal; in Windows PowerShell, `Remove-Item Env:NODE_TLS_REJECT_UNAUTHORIZED`. If it comes back, look in your shell startup file (such as `~/.zshrc` or `~/.bashrc`).
- If your company needs it, for example for a proxy with its own certificate, keep it and ask your administrator. Until then zn-gate uses only its local checks on this computer.
- Never turn off certificate checks to make this message go away.

## 9. Your agent ignores zn's hooks on a managed computer

```text
Your organization's Claude Code policy (<file>) turns off all hooks (disableAllHooks), so zn's hooks do not run. Claude Code does not show this. Ask your administrator to add zn to the managed settings.
```

Other versions say that the policy `runs only the hooks in its managed settings (allowManagedHooksOnly)`, that a settings file of yours `sets disableAllHooks`, or that a managed MCP list does not include zn's `secrets` server.

**What it means:** a setting stops zn's hooks from running. Usually your company or school controls Claude Code's settings; sometimes it is a line in your own settings file. Claude Code itself shows no warning, so zn tells you when you install hooks or run `npx -y zn-gate check` or `npx -y zn-gate status`. Until this is fixed, zn is not protecting that agent.

**What to do:**

- If the message names your own settings file, that line turns off every hook you install, zn's included. Remove the `disableAllHooks` line, unless you set it on purpose, and run `npx -y zn-gate check`.
- If it names an organization policy, ask your administrator to add zn to the managed settings. Send them the message.
- Run `npx -y zn-gate check` to see which agents are protected.

More in [compat](compat.md).

## 10. `the evidence log ... is damaged`

```text
zn-gate: the evidence log <path> is damaged (<reason>) Events are not being recorded. Run 'zn-gate evidence --verify' for details. To start a new log and keep the old file for review, move it aside (mv "<path>" "<folder>/evidence.damaged.jsonl"); the next event starts a new chain.
```

**What it means:** zn-gate keeps a log of what it decided. Each line is linked to the one before, so a line that was edited, cut off or half written breaks the chain. zn does not repair a log: it stops writing to it so it never hides the damage. Your protection keeps working. Only the record stops.

**What to do:**

1. Run `npx -y zn-gate evidence --verify`. It says where the break is.
2. Keep the old file if you need it for review. Move it aside with the command in the message. On Windows the message shows a `move` command instead of `mv`.
3. The next event starts a new log. Run `npx -y zn-gate evidence --verify` again to see that it is fine.

## 11. The Claude Code plugin rejects every call, or its MCP servers show `Failed to connect`

You may see one of these:

```text
Failed to connect: CONNECTION_CLOSED
```

```text
X  Claude Code   NOT protected: the zn-gate plugin needs Node.js 20.19 or later (you have 18.19.1).
   To fix it, update Node.js to 20.19 or later (the current LTS from nodejs.org), and make it the first `node` on your PATH, or use zn's hooks instead: run `npm install -g zn-gate`, then `zn hooks install claude-code`, and after that turn the plugin off with `claude plugin disable zn-gate@usezn`, all in your own terminal.
```

The version number in the second message is yours and will differ.

**What it means:** the zn-gate plugin for Claude Code needs Node.js 20.19 or later. With an older Node.js (for example Node.js 18, which `apt` installs on many Debian and Ubuntu systems), the plugin refuses to start on purpose: its checks block the calls they cannot make. Before version 1.14.0 the plugin also had MCP servers, which did not start either, so Claude Code listed them as failed to connect. zn-gate itself and zn's hooks still run on Node.js 18 and later. Nothing is wrong with your files.

**How to check:**

1. Run `node --version` in your own terminal. If it says a version lower than 20.19 (such as `v18.19.1`), this is the cause. Claude Code starts the plugin with the first `node` on its `PATH`, so use the terminal you start Claude Code from.
2. Run `npx -y zn-gate check`. A line for Claude Code that says `NOT protected: the zn-gate plugin needs Node.js 20.19 or later` confirms it.

**What to do, either one:**

- **Update Node.js (recommended):** install the Node.js 22 LTS version from [nodejs.org](https://nodejs.org/), open a new terminal, check that `node --version` shows it, then start a new Claude Code session. On a computer with several Node.js installs, make sure the new one is the first on your `PATH`.
- **Or use zn's hooks instead of the plugin:** run `npm install -g zn-gate`, then `zn hooks install claude-code`, then `claude plugin disable zn-gate@usezn`, all in your own terminal. Then run `npx -y zn-gate check` again.

Running `npx -y zn-gate init` on a Node.js older than 20.19 does the second option for you: it skips the plugin and sets up zn's hooks for Claude Code instead, and if the plugin is already installed it offers to turn it off once the hooks work. Node.js 22 LTS is recommended; 18 or later is enough for the hooks and the CLI. See the [README](../README.md#install).

## 12. Init cannot install zn-gate: no internet connection

`npx -y zn-gate init` prints this when npm cannot reach the npm registry while it installs zn-gate for your user:

```text
  that did not finish. npm could not reach the registry.
  The cause may be no internet connection, a VPN or proxy that blocks it, or a company registry that is down.
  Check your connection (and your VPN or proxy), then run it again:
    npm install -g zn-gate@<version>
```

**What it means:** npm stopped quickly because the registry could not be found or reached. Nothing is wrong with zn-gate. The version in the command is the one init is installing.

**What to do:**

1. Check that your internet connection works, and that your VPN or proxy lets npm through.
2. In your own terminal, run the command the message shows, `npm install -g zn-gate@<version>`.
3. Run `npx -y zn-gate init` again, then `npx -y zn-gate check` to see what is protected.

## 13. Init stops the npm install after 3 minutes

You may see this when the npm install takes too long:

```text
  that was stopped: the install took longer than 180 seconds.
  Your connection may just be slow. The install may be incomplete, so check what is there with:
    npm ls -g zn-gate
  Then run it again:
    npm install -g zn-gate@<version>
```

**What it means:** zn-gate gives the npm install 3 minutes and then stops it. A slow connection, or a network that accepts the connection and never answers, can cause this. The install may be half done. On Windows, with the usual Node.js folder layout, zn-gate starts npm's own script directly, so the stop reaches npm itself and not only the command shell that started it.

**What to do:**

1. Run `npm ls -g zn-gate` in your own terminal. If it shows a version, zn-gate is installed.
2. If it is missing or the install was incomplete, run the command the message shows, `npm install -g zn-gate@<version>`, on a steadier connection.
3. Run `npx -y zn-gate check` to see what is protected. For a VPN or proxy, see [the README](../README.md#install).

## 14. `'zn' is not recognized as an internal or external command`

You may see this in Command Prompt:

```text
'zn' is not recognized as an internal or external command,
operable program or batch file.
```

PowerShell words the message differently, but the cause is the same.

**What it means:** zn-gate is installed, but Windows cannot find the `zn` command. `npm install -g zn-gate` puts `zn` in npm's global folder, and that folder is not on your `PATH`, the list of folders the terminal searches for commands. `npx` still works, because `npx -y zn-gate` runs zn-gate without needing `zn` on your `PATH`.

**What to do:**

1. Find the folder. In your own terminal, run:

   ```text
   npm config get prefix
   ```

   It prints one folder. On most Windows computers it ends in `npm`, and `zn.cmd` is directly inside it.

2. Add that folder to your user `PATH`. Open the Start menu, search for "environment variables", and choose "Edit the environment variables for your account". Under "User variables", select `Path`, choose "New", paste the folder from step 1, and click OK on each window.
3. Open a new terminal. A terminal that was already open keeps the old `PATH`. Run `zn --version`. It prints the zn-gate version.

**Until then:** use `npx -y zn-gate` in place of `zn`, for example `npx -y zn-gate check`. Each command in this guide that starts with `zn` works the same way with `npx -y zn-gate`.

If `zn --version` still fails after step 3, run `npm list -g zn-gate` in your own terminal. If it prints nothing, install zn-gate again with `npm install -g zn-gate`, then repeat step 3.

## 15. `scan` lists files under "Not scanned"

A scan can end with a list like this:

```text
Not scanned (1):
  big.md (2 MiB or larger)
```

**What it means:** the file is one that `scan` reads, but it did not read it, and it tells you why instead of leaving it out in silence. These are the reasons:

- `2 MiB or larger`: `scan` reads a file only when it is smaller than 2 MiB (2,097,152 bytes). A bigger file is never opened.
- `not a regular file`: the name matches, but it is not an ordinary file (for example a socket or a named pipe).
- `binary .key file, not a key`: a `.key` file with binary content, such as a macOS Keynote file, not a private key.
- `cannot be read`: the file could not be opened, usually because of its permissions.

A folder that `scan` did not enter is listed apart, under "Directories not scanned". It says `cannot be read` when the folder could not be opened, or `skipped by name` for a build or cache folder such as `dist` or `build`. Folders such as `node_modules` and `.git` are skipped without being listed.

**What to do:**

1. For `2 MiB or larger`, check whether the file is really text you wrote. If it can hold a secret, split it, or scan a smaller copy.
2. For `cannot be read`, fix the permissions of the file or folder and run the scan again.
3. If you accept that these files stay unread, see [The scan ends with exit code 3](#16-the-scan-ends-with-exit-code-3).

## 16. The scan ends with exit code 3

You may see this at the end of a scan that found nothing:

```text
Audit Result : INCOMPLETE - SOME FILES WERE NOT READ
Status       : Incomplete: 1 file(s) and 0 folder(s) were not read. Exit code 3; use --allow-partial to accept
```

Or, when the scan read no file at all:

```text
[!] No files were scanned in .
Audit Result : NOTHING SCANNED
Status       : No files were read: this is not a clean result
```

**What it means:** exit code `3` says the result is not a clean one, because `scan` did not see everything. Either a file or folder it should have read was left out (see [15](#15-scan-lists-files-under-not-scanned)), or no file matched. If `scan` finds something, it exits `1` instead, whatever else was left out. A pruned build folder such as `dist` does not cause a `3`; an unreadable folder or file does.

**What to do:**

1. Read the "Not scanned" and "Directories not scanned" lists and fix what they point to.
2. If the scan read no file, check that you ran it in the right folder, and that the folder holds files `scan` reads. Source code is read only with `--code` (see [17](#17-scan-reads-no-source-code)).
3. If you accept the unread files, add `--allow-partial`: the same scan then exits `0` when it finds nothing. It prints `Partial coverage accepted with --allow-partial`, and the lists stay in the output. It does not change what the scan reads, and it does not accept a scan that read no file at all. See [exit codes](exit-codes.md#scan-and-review).

## 17. `scan` reads no source code

A folder scan reports `Files Scanned: 0`, or says nothing about your `.js`, `.ts`, `.py`, `.sh`, `.html`, `.go` or `.rs` files, and the header reads:

```text
Scope   : Prompt templates, docs, configs (use --code to scan source)
```

**What it means:** by default `scan` reads the files an agent reads as instructions or settings: `.md`, `.txt`, `.prompt`, `.json`, `.yaml`, `.yml`, `.toml`, `.env`, `.pem` and `.key` files, files whose name starts with `.env`, and private key files such as `id_ed25519`. It does not read source code. A folder that holds only source code therefore scans zero files and ends with exit code `3`.

**What to do:**

1. Add `--code` (or its other name, `--all`) to read those source files too: `zn-gate scan . --code`. The header then reads `Scope   : All files (prompts + code)`.
2. For another extension, name it with `--include`, for example `zn-gate scan . --include .rst,.xml`.
3. Name a single file to scan it whatever its extension: `zn-gate scan path/to/file.js`.

## 18. Your agent says "zn-gate is not installed any more"

You may see this in your agent after you removed the program with `npm uninstall -g zn-gate` (or an update of Node.js left it behind) while zn's hooks were still set up:

```text
zn: its hook cannot start because zn-gate is not installed any more (the Node.js or the files it was installed with are gone), but its hooks for codex still point at it, so this was blocked. Ask the user to install Node.js again from nodejs.org if it is gone (without it neither command below works), then run `npm install -g zn-gate` and then `zn hooks install codex` in their terminal, or, once Node.js is installed, remove the hooks with `npx -y zn-gate hooks uninstall codex`.
```

**What it means:** the hooks are still in your agent's settings, but the program they run is gone. zn checks nothing in this state, so it stops the calls that the agent lets a hook stop, instead of letting them run unchecked. For the calls a hook cannot stop, such as a result that was already produced, you get a warning that zn is not protecting the session.

**What to do:** run one of these in your own terminal, with the agent name from the message (`claude-code`, `codex`, `cursor`, `gemini`, `zcode`):

0. If Node.js itself is gone (`node --version` fails), install it again from [nodejs.org](https://nodejs.org) first. Both commands below need it.
1. To keep zn: `npm install -g zn-gate`, then `zn hooks install <agent>`.
2. To remove zn: `npx -y zn-gate hooks uninstall <agent>`. It needs Node.js but no installed zn-gate. See [Remove zn-gate](uninstall.md).

## Block and warn reasons, by family

Past the eighteen messages above, zn-gate prints more short messages when it stops or questions something. This part explains each one in the same three steps: what happened, whether it is safe, and what to do. A message that starts with `zn:` or `zn blocked this:` came from zn's hooks. Your agent reads it first, and you often see it in your agent's window. Quotes below give the start of each message. A part in angle brackets, such as `<file>`, is a blank that zn fills in.

For five common blocks, with what to do for each, see [Why was this blocked?](why-was-this-blocked.md).

Run every command in your own terminal, not through your AI agent. If you did not install zn-gate with `npm install -g zn-gate`, put `npx -y zn-gate` where the commands below say `zn`, for example `npx -y zn-gate secret set NAME`. Words you do not know are in the [glossary](glossary.md).

To see which rule stopped your agent last, and what you can do about it, run `zn why` in your own terminal. It explains the last block in the decision log (`zn why <id>` explains a record you pick); see [`why`](cli.md#why).

Pick the family that fits your message:

- [Your agent tried to read or change a protected file](#your-agent-tried-to-read-or-change-a-protected-file)
- [Your agent tried to run a command only you may run](#your-agent-tried-to-run-a-command-only-you-may-run)
- [A command that wipes or damages the machine](#a-command-that-wipes-or-damages-the-machine)
- [A secret was used the wrong way in a command](#a-secret-was-used-the-wrong-way-in-a-command)
- [A request would send personal data or a secret away](#a-request-would-send-personal-data-or-a-secret-away)
- [A command, patch or output was too big or too complicated to check](#a-command-patch-or-output-was-too-big-or-too-complicated-to-check)
- [A secret or odd text showed up in output, a prompt or an answer](#a-secret-or-odd-text-showed-up-in-output-a-prompt-or-an-answer)
- [zn could not read what your agent asked for, or could not run](#zn-could-not-read-what-your-agent-asked-for-or-could-not-run)
- [Messages about other tools (MCP servers and shield)](#messages-about-other-tools-mcp-servers-and-shield)
- [A rule blocked text that looked like an attack](#a-rule-blocked-text-that-looked-like-an-attack)
- [Messages from commands you run yourself](#messages-from-commands-you-run-yourself)

### Your agent tried to read or change a protected file

#### "zn: `<file>` was not read because zn treats it as holding secrets (`<kind>`)"

**What happened:** your agent tried to read a file that usually holds a password or key. The kind in brackets says which: an SSH private key, a private key file, a key store, `~/.npmrc` or `~/.pypirc` ("package registry token", a token for npm or PyPI), or a file named by a credential setting.

**Is it safe?** Yes. The file was not read, so its contents never reached the agent.

The message ends with `(rule: secret-file:credential)` and says that agents may not read the file itself.

**What to do:** if a command needs a value from that file, store it with `zn secret set NAME` in your own terminal. Your agent then runs the command with `zn run --secrets NAME -- <command>`, and the program gets the value as an environment variable on your computer. If you did not expect the read, ask your agent why it wanted that file. See [secrets](secrets.md). A `.env` file has its own message: see [section 6](#6-your-agent-was-blocked-env-holds-plain-text-secrets).

#### "zn: the pattern `<pattern>` was not read because it would also match a .env file" / "because it is too broad for zn to check"

**What happened:** your agent ran a command with a wildcard, such as `ls *` or `cat *`, in a folder that has a `.env` file (or with a pattern so broad that zn cannot tell what it reaches). zn cannot be sure the wildcard leaves the file with secrets out, so it stopped the command. Nothing was read or changed.

**Is it safe?** Yes. The command did not run.

**What to do:** ask your agent to name the files it needs, for example `ls src` or `cat README.md`, or to use a narrower wildcard such as `cat *.md`. If it has to run the wildcard, run the command yourself in your own terminal.

#### "zn cannot tell whether this command writes `.env`, so shell writes to `.env` files are blocked"

**What happened:** your agent ran a shell command that names a project `.env` (or `.gemini/.env`) and that zn cannot prove only reads or touches the file: a redirection such as `>` or `>>`, `tee`, `sed -i`, `cp`, `Set-Content`, or a program such as an interpreter, `awk` or `curl -o`. zn cannot see what a shell really writes, so it refuses the command. A redirection, `tee`, `sed -i`, `cp` and the like get the message `Edit .env with the file editor tool; shell writes to .env files are blocked`; another program that names the file gets `zn cannot tell whether this command writes .env`. `source .env`, `. .env` and `python3 -m venv .env` are refused too.

**Is it safe?** Yes. The command did not run, so the file was not changed.

**What to do:** ask your agent to change the file with its own file tools, which zn can check, or edit it yourself. To load the file, use `--env-file` (`node`, `bun`, `deno`, `docker`, `podman`) or `dotenv -e`, `dotenv-cli -e` or `dotenvx run -f`; these pass. For a virtual environment, give it another name such as `.venv`. More in the [FAQ](faq.md#19-my-agent-cannot-change-a-env-file-from-the-shell-how-do-i-edit-it).

#### "zn: this command reads `<file>` through a path zn cannot check" / "builds the path of a .env file while it runs" / "changes to `<folder>` first"

**What happened:** your agent ran a command that reaches a `.env` or key file in a way zn cannot follow: a path on a Windows drive root or a network share, a path assembled while the command runs, or a move into a folder zn cannot follow before the read.

**Is it safe?** Yes. zn blocks what it cannot check, so nothing was read.

**What to do:** ask your agent to name the file directly from the current folder, for example `cat app/.env`. If the file holds values, run `zn env shadow .env` in that folder, in your own terminal, so the agent sees markers instead.

#### "zn: this search covers a folder that holds `<file>`, which has plain-text secrets"

**What happened:** your agent started a search over a folder that contains a `.env` file or key file, and this agent cannot hide matching lines. zn asks you instead of blocking. A similar question appears when a recursive search names its folder through a variable, or after many folder changes, so zn cannot tell which folders it covers.

**Is it safe?** It is safe if you decline. If you approve, the matching lines, secrets included, can be shown to the model.

**What to do:** decline, and ask the agent to search a narrower folder. Approve only if the search must include that file. To protect the values for the future, run `zn env shadow .env`.

#### "zn: `<path>` was not read because zn treats it as holding secrets (GnuPG keyring folder)"

**What happened:** a command used your GnuPG folder (`~/.gnupg`, or `AppData\Roaming\gnupg` on Windows) as a whole, for example to copy, archive or search it. That folder holds your private keys, so zn does not let an agent read it. The gpg programs themselves may use their own folder, with read-only options written out in full.

**Is it safe?** Yes. The agent did not read the keys.

**What to do:** run the `gpg` command yourself in your own terminal. Do not copy the GnuPG folder into a project. To share one public key, export only that key without the word `secret`, for example `gpg --export --armor <key-id>`.

#### "zn: this command would export a GnuPG secret key, which is protected. Ask the user to do it."

**What happened:** the command would print or save a private GnuPG key. That covers `--export-secret-keys`, `--export-secret-subkeys`, the gpgsm options `--export-secret-key-p12`, `-p8` and `-raw` (abbreviated forms count too), and `EXPORT_KEY` sent through `gpg-connect-agent`. zn refused.

**Is it safe?** Yes. The key was not exported and the command did not run.

**What to do:** if you need a backup, run the export yourself in your own terminal, store the file outside every project folder, and do not paste it into your agent's chat. Public keys are not protected this way.

#### "zn: gpg-connect-agent is allowed only with its commands written out as arguments"

```text
zn: gpg-connect-agent is allowed only with its commands written out as arguments: this command line could feed it commands zn cannot check (from stdin, a file, a variable or a command substitution) for a secret key export (EXPORT_KEY). Give the commands as arguments, or ask the user to run it.
```

**What happened:** the command starts `gpg-connect-agent`, but its commands come from somewhere zn cannot read in advance: a pipe, an input redirection, a `$` or backtick expansion, a `--run` file, or a variable. One of those commands could be `EXPORT_KEY`, which exports a secret key.

**Is it safe?** Yes. The command did not run.

**What to do:** write the commands as plain arguments, for example `gpg-connect-agent "GETINFO version" /bye`. If the agent needs anything else, ask the user to run it in their own terminal.

#### "zn: dotenvx get prints the values in `<file>`, and secret values never go to the model (rule: secret-file:dotenv)."

**What happened:** `dotenvx get` prints the decrypted values of a `.env` file, and the agent would read that output. zn refused.

**Is it safe?** Yes. The values did not reach the model.

**What to do:** the message gives two safe routes. Ask the user to run `zn env shadow <file>` in their own terminal: it moves the values into the local vault and leaves `__ZN_<NAME>__` markers that the agent can use. To use a value in a program, run `zn run --secrets <NAME> -- <program>`, or, when the file holds no secret, `dotenvx run -f <file> -- <program>`.

#### "zn: this command changes folders too many times before a recursive search, so zn cannot tell which folders it covers, and matching lines are not hidden in this agent. Approve only if the search is safe, or split the command."

**What happened:** the command changes folder several times and then searches recursively (for example `grep -r` or `rg`). zn cannot tell which folders the search reaches, so it asks you instead of blocking. Matching lines are not hidden in this agent, so they may show secret values from a `.env` or key file.

**Is it safe?** Only you can judge it. zn asked because it could not check the search.

**What to do:** approve it if you know what it covers. Otherwise split it: one `cd` and one search per command, so zn can follow each folder. Or search a named folder directly.

#### "zn: this recursive search names a folder through a variable or a substitution, so zn cannot tell which folder it covers, and matching lines are not hidden in this agent. Approve only if the search is safe, or name the folder directly."

**What happened:** the folder of a recursive search comes from a variable or from `$( )`, so zn cannot see which folder that is.

**Is it safe?** Only you can judge it, as above.

**What to do:** name the folder in the command, for example `grep -r "text" src/`, and approve it only if that folder holds no secrets you need to keep hidden.

#### "zn: this git command reads the stored content or history of `<file>`" / "zn: `<ref>:<file>` reads `<file>` from the git repository"

**What happened:** your agent ran a git command (for example `git show HEAD:.env`) that would print the stored copy of a `.env` or key file.

**Is it safe?** Yes. The command was not run.

**What to do:** if the repository really holds real values in that file, treat them as exposed. Rotate each value (create a new one and stop using the old one), then stop git tracking the file with `git rm --cached <file>` and add it to `.gitignore`. Removing a value from the full history is a bigger job: use a tool such as `git filter-repo`, and rotate anyway.

#### "zn: this command would read a zn secret (the API key or the vault key) from the system keychain, which is protected"

**What happened:** your agent ran a command that asks your system keychain (macOS Keychain, Windows Credential Manager, a Linux secret service) for an entry zn keeps there.

**Is it safe?** Yes. The command was not run. That entry unlocks your vault, so only you should touch it.

**What to do:** nothing, unless you wanted it. To see which secrets zn stores, run `zn secret list` (names only). To change one, use `zn secret set NAME` or `zn secret rm NAME`.

#### "zn blocked this: ~/.zn is where zn keeps your secrets, so agents may not read or change it"

**What happened:** your agent tried to read or change zn's own folder (`~/.zn`), where the encrypted vault and logs live.

**Is it safe?** Yes. Nothing was read or changed.

**What to do:** to use a secret, your agent runs the command with `zn run --secrets NAME -- <command>`, or writes `__ZN_NAME__` in a `secrets_http_request` call. To add a secret, run `zn secret set NAME` in your own terminal.

#### "zn: `<what>` (`<path>`) is protected: an agent may not change how zn and its hooks run" / "zn: this command would change agent hook or plugin settings, which is protected" / "zn: this find deletes files under `<folder>`"

**What happened:** your agent tried to edit the settings that turn zn's hooks on or off, in a place such as `~/.claude`, `~/.codex`, `.cursor` or `.agents`, or ran a command that would, or a `find` that would delete files in zn's folder or an agent's plugins. That would let an agent switch off its own safety checks.

**Is it safe?** Yes. Nothing was changed.

**What to do:** if you want the change, make it yourself in your own terminal or editor. To repair or set up the hooks, run `zn hooks install <agent>`. To remove them, run `zn hooks uninstall <agent>`.

#### "zn: this writes to `<file>`, which your agent reads as standing instructions in later sessions"

**What happened:** your agent wants to write to a file such as `AGENTS.md`, `CLAUDE.md` or `MEMORY.md`. Your agent reads these files at the start of every session, so text written there keeps steering it. zn asks you first. In strict mode (`ZN_STRICT=1`, or `"strict": true` under `hooks` in `~/.zn/config.json`) it blocks instead and says "zn is set to block that".

**Is it safe?** It is safe if you decline. Approve only if you asked for this change.

**What to do:** read what the agent wants to write. Decline if you did not ask for it. To turn the question off, set `"agentInstructionWrites": "off"` under `hooks` in `~/.zn/config.json`, by hand.

### Your agent tried to run a command only you may run

#### "zn blocked this: `<command>` ... is the user's decision"

```text
zn blocked this: `zn-gate init` turns zn's protection on for coding agents, which is the user's decision. Next step: ask the user to run it in their own terminal (`npx -y zn-gate init`).
```

**What happened:** your agent ran a zn command that changes how zn protects you, so zn refused. The message names the command, and the commands are:

- `zn-gate init` and `zn hooks install` or `uninstall`: turn zn's protection on or off for a coding agent.
- `zn-gate pins approve`: approves changed MCP tools.
- `zn unlock` and `zn lock`: unlock or lock the secret vault.
- `zn vault reset`: replaces the vault with an empty one. `zn vault purge`: deletes the vault and its backups for good.
- `zn-gate connect` and `disconnect`: turn the optional cloud check on or off and handle your zn API key.
- `zn stats share on`: turns on sharing of usage statistics.
- `zn secret set`, `get`, `rm`, `reveal`, `import`, `adopt`, `allow`, `approve` and `link`, and `zn env shadow` or `unshadow`: read or change secret values, which never go to the AI model.

**Is it safe?** Yes. The command did not run. An agent must not make these decisions for you.

**What to do:** if you want it, run the command the message gives in your own terminal. If you did not expect it, ask your agent why it tried.

#### "zn blocked this: the hook launcher refresh of zn-gate records the files of the installed package as the ones your coding agents' hooks trust, so running it is the user's decision and an agent may not."

```text
zn blocked this: the hook launcher refresh of zn-gate records the files of the installed package as the ones your coding agents' hooks trust, so running it is the user's decision and an agent may not. Next step: ask the user to run it in their own terminal, or to run `<command>` if the hooks need repairing.
```

**What happened:** your agent tried to refresh zn's hook launchers. A refresh tells your coding agents' hooks to trust the files now on disk, so only you may decide that.

**Is it safe?** Yes. Nothing was refreshed.

**What to do:** if the message says the hooks need repair, run the `hooks install` command it gives in your own terminal. Then run `npx -y zn-gate check` to see the result.

#### "zn blocked this: installing, updating, rebuilding or linking the zn-gate package rewrites zn's hook launchers to trust the files it installs, so it is the user's decision and an agent may not run it."

```text
zn blocked this: installing, updating, rebuilding or linking the zn-gate package rewrites zn's hook launchers to trust the files it installs, so it is the user's decision and an agent may not run it. Next step: ask the user to run this command in their own terminal.
```

**What happened:** your agent tried to install, update, rebuild or link zn-gate. That rewrites the hook launchers, so only you may do it.

**Is it safe?** Yes. The command did not run.

**What to do:** if you want the update, run the command yourself in your own terminal, as the message says. Then run `npx -y zn-gate check`.

#### "zn blocked this: `zn audit --approve` records the current MCP servers, hooks, permissions and install scripts of this project as the ones you accept, so approving them is the user's decision and an agent may not run it."

```text
zn blocked this: `zn audit --approve` records the current MCP servers, hooks, permissions and install scripts of this project as the ones you accept, so approving them is the user's decision and an agent may not run it. Next step: ask the user to run `zn audit --approve` in their own terminal.
```

**What happened:** `zn audit --approve` marks what this project runs (MCP servers, hooks, permissions and install scripts) as accepted. Only you may accept that.

**Is it safe?** Yes. Nothing was approved.

**What to do:** first run `zn audit` (without `--approve`) in your own terminal. It only reads, and shows what it found. If you accept the result, run `zn audit --approve` yourself.

#### "zn blocked this: approving changed MCP tools is the user's decision"

```text
zn blocked this: approving changed MCP tools is the user's decision, so an agent may not run `<command>`. Next step: ask the user to run `<command>` in their own terminal.
```

**What happened:** an MCP server changed its tools, and zn is waiting for you to decide. Your agent may not accept the change.

**Is it safe?** Yes. The changed tools are still not accepted.

**What to do:** read the list of changed tools, run `zn-gate pins` in your own terminal, and approve them yourself only if you trust the change. The [MCP servers section](#messages-about-other-tools-mcp-servers-and-shield) explains the other messages about tools.

#### "zn blocked this: only the user can turn on sharing of zn's usage statistics."

```text
zn blocked this: only the user can turn on sharing of zn's usage statistics. Next step: ask the user to run `zn stats share on` in their own terminal.
```

**What happened:** your agent tried to turn on sharing of usage statistics.

**Is it safe?** Yes. Nothing is shared.

**What to do:** if you want to share statistics, run `zn stats share on` yourself. Leave it off if you do not.

### A command that wipes or damages the machine

#### "zn blocked this: `<reason>`. Ask the user to confirm before running this command."

The message gives the rule in brackets, for example `(rule: destructive:rm_root_home)`, then tells the agent to ask you before it runs the command. The reason is one of these:

| The message says | What it means |
|---|---|
| "it deletes the home folder, the filesystem root or a system folder, recursively" | A command such as `rm -rf ~` or `rm -rf /`. On by default. |
| "it writes to or formats a disk device" | A command such as `dd` or `mkfs` aimed at a disk. On by default. |
| "it downloads a script and runs it without anyone reading it first" | A download piped into a shell, such as `curl ... \| sh`. Off unless you turn it on. |
| "it changes permissions or owners across the whole filesystem or a system folder" | `chmod -R 777` or `chown -R` on the root or a system folder. Off unless you turn it on. |
| "it is a fork bomb, which freezes the machine" | The classic shell fork bomb. Off unless you turn it on. |
| "it writes downloaded content into a shell startup file or the SSH authorized_keys file, which run on every login or let a key log in" | A download written into a file such as `~/.bashrc` or `~/.ssh/authorized_keys`. Off unless you turn it on. |
| "it has more commands than can be checked, so it is refused rather than guessed at" | A command line too long to check in full. |

**Is it safe?** Yes. The command did not run.

**What to do:** if you meant it, run it yourself in your own terminal. If you did not, tell your agent not to. The rules and how to turn them on or off are in [Destructive commands](destructive-commands.md).

### A secret was used the wrong way in a command

The stored value of a secret goes only into the first command of a command line, and only through zn. These messages mean a command asked for that in a way zn cannot do safely. All are safe: the command did not run, and nothing was sent.

#### "zn: this command has a quote that is not closed, so zn cannot read it"

**What happened:** the command has an opening quote with no closing one, so zn cannot tell where the secret marker sits.

**What to do:** ask the agent to close the quote and send the command again.

#### "zn: this command uses a secret after its first command" / "a secret cannot be used in a command that also has $( ) or backticks"

**What happened:** a `__ZN_NAME__` marker appears later in a chain (after `&&`, `;` or `|`), or in a command that also has `$( )` or backticks, where another command runs inside the command.

**What to do:** ask the agent to run the command that needs the secret on its own, with `zn run --secrets NAME -- <command>`. Do other steps in separate commands.

#### "zn: putting a secret in a shell variable would store only its placeholder" / "a secret in a `VAR=__ZN_NAME__` assignment before a command cannot be filled in"

**What happened:** the command sets a variable to a marker, such as `TOKEN=__ZN_TOKEN__ command`. zn cannot fill markers in there.

**What to do:** use `zn run --secrets NAME -- <command>`. It runs the command with the real value in the environment variable `NAME`, only if you allowed that command for that secret (`zn secret allow NAME --command <command>`).

#### "zn: a secret cannot be used with `<word>`, because it is a shell keyword"

**What happened:** the command starts with a shell word such as `if`, `for`, `while`, `eval` or `sudo`. These are part of the shell language, not programs zn can hand the value to.

**What to do:** ask the agent to run the real program on its own line, through `zn run --secrets NAME -- <command>`.

#### "zn: a secret marker in the arguments of a command is not filled in"

**What happened:** the command has a `__ZN_NAME__` marker in its arguments. zn does not fill it in there, because the value would show in the process list and in command-line logs. A secret marker is a stand-in for a secret stored in zn.

**What to do:** ask the user to run `zn run --secrets NAME -- <command>` in their own terminal, so the program gets the secret as an environment variable, and have the program read it from there (for example `psql` reads `PGPASSWORD`). For web requests, the agent should use the `secrets_http_request` tool of zn's `secrets` MCP server (zn's own tool that sends the request itself, with the stored value).

#### PowerShell commands that carry a secret

```text
zn: this PowerShell command uses a pipeline, a variable or a script block, so zn cannot safely put a secret into it.
zn: "<name>" is a PowerShell command, not a program, so zn cannot pass a secret to it.
zn: this runs a PowerShell script (.ps1), and zn cannot pass secrets into scripts.
zn: this command does not start with a plain program name, so zn cannot tell which program to run.
```

**What happened:** zn can fill in a secret only when the command starts with a program name. A pipeline, a variable, a built-in PowerShell command (a "cmdlet") or a `.ps1` script is out.

**What to do:** ask the agent to start the command with the program and run it through `zn run --secrets NAME -- <command>`. For web requests, it should use the `secrets_http_request` tool.

#### "zn: this command uses a stored secret. Run it through zn instead"

**What happened:** in Codex, Cursor, Gemini CLI, Antigravity, Copilot CLI and ZCode, zn cannot rewrite a command, so it blocks one that holds a marker and gives the exact command to use (`zn run -- <command>`).

**What to do:** nothing is wrong. Let the agent run the command the way the message says. It works only if you allowed that command for that secret. If it is refused, run `zn secret allow NAME --command <command>` first.

#### "zn: this command contains secret placeholders ... so it needs your approval before it runs" / "zn: restores `<n>` secret value(s) in a git-ignored file"

**What happened:** zn is asking you, not blocking. The command carries `__ZN_NAME__` markers, or it writes a file that git does not track, so zn would put real values into that file on your computer.

**Is it safe?** It is safe to approve when the command is what you expected: the values go only to your own computer, never to the model.

**What to do:** read the command in your agent's approval window. Approve it if you wanted it. Decline if you did not. A file that git tracks keeps markers instead of values on purpose, so put real values in a file that is not tracked, such as `.env.local`. If the message adds that your vault "was started by an older zn-gate version", run `zn lock`, then `zn unlock`. If it says a secret "is blocked by your organization policy", the file keeps the marker: ask your administrator.

#### "zn: a monitor cannot use secret placeholders" / "zn: a WebSocket monitor sends its data to the model without the secret check"

**What happened:** your agent started a monitor (a long-running watcher). A monitor cannot take markers, and one that listens on a live WebSocket connection sends its data to the model without zn's secret check.

**What to do:** have the agent use a monitor that runs a command, because zn checks command output, and `zn run --secrets NAME -- <command>` for any command that needs a secret. A normal monitor gets the message "this monitor's output is checked on this computer before the model sees it": that is zn working, and you only approve it.

#### "zn: WebFetch never receives secret values"

**What happened:** your agent put a marker in the address of a web fetch.

**What to do:** for an authenticated web request, the agent should use the `secrets_http_request` tool of zn's `secrets` MCP server. It sends the request with the real value, only to the hosts allowed for that secret.

### A request would send personal data or a secret away

#### "zn: this command would send `<kind>` to `<host>`. Approve it only if that data should leave this computer." / "zn blocked this command: it would send ..."

**What happened:** a `curl`, `wget`, WebFetch or MCP request holds personal data (an email address, a phone number, a card number) or a literal secret. The message names the kind and the host, never the value. By default zn asks you. If you set the check to `"deny"`, it blocks.

**Is it safe?** It is safe if you decline. If you approve, that data reaches that server.

In `"deny"` mode the message names the rule `(rule: egress-check)`, says that personal data cannot be taken back, and says that only you can allow the request, by running it yourself in your own terminal.

**What to do:** approve only if that server should get the data. Otherwise decline and ask the agent to send the request without it. Never write the value of a secret in the request. How to change the setting and list trusted hosts: [Network requests that carry personal data](egress-check.md).

#### "zn: this call was stopped because it contains a secret marker" / "zn: this call would send a secret (`<kinds>`) to `<server>`, so zn blocked it" / "zn: this call would send personal data (`<kinds>`) to `<server>`" / "zn: this web search was stopped because its query contains a secret marker"

**What happened:** an MCP call carries a literal secret or a `__ZN_NAME__` marker (a stand-in for a secret stored in zn), and zn blocked it. A stored secret is never passed to another MCP server. The same applies to the query of a web search or code search in OpenCode: the message says "web search" or "code search", not an MCP server.

**What to do:** remove the secret or the marker from the call or the query. To let a program use a stored secret, run `zn run --secrets NAME -- <program>` in your own terminal; the program reads the secret from its environment. For a call that carries personal data (zn asks you), approve only if that server should receive it.

#### "zn: `<agent>` asks for secret `<NAME>`. Add it with: zn secret set `<NAME>`"

**What happened:** your agent asked zn for a secret that is not stored yet.

**What to do:** if you want the agent to use it, run `zn secret set NAME` in your own terminal. Otherwise ignore the request.

### A command, patch or output was too big or too complicated to check

zn checks every command and patch before it runs. When one is too large or too deep to check within the time the agent allows, zn blocks it, because letting it through unchecked would be worse. These are safe: nothing ran.

#### "zn: this command is too long for zn to check (over 100 KB)" / "zn: this patch is too long for zn to check" / "zn: this MCP call is too large for zn to check"

The command message names the rule `(rule: size:command-too-long)`, says that unchecked it could read a secret or a protected file, and says that only you can run it, in your own terminal.

**What to do:** ask the agent to split the work into smaller steps. Do not send the same content in pieces to get around the limit. MCP means a tool server your agent talks to; the limit there is 1 MB of arguments.

#### "zn: this command chains more commands than zn checks at once" / "has too many paths for zn to check in time" / `zn: this command nests shell code (sh -c "sh -c ...") deeper than zn checks`

**What to do:** ask the agent to run it as several shorter commands, or to run the inner command directly instead of a shell inside a shell.

#### "zn: this patch was blocked because it writes to `<file>`" / "because it was sent as a shell command"

**What happened:** a patch tried to write a file that holds secrets, or was sent as a shell command (Codex does this with `apply_patch`), which zn cannot check file by file.

**What to do:** for a protected file, make the change yourself. For the second case, ask the agent to use its own `apply_patch` tool, or to write the file another way.

#### "zn: could not read the file names in this patch, so zn cannot check it"

**What happened:** the patch is in a shape zn cannot parse, so it could not tell which files it changes.

**What to do:** ask the agent to send one change per file.

#### "zn: part of this output was withheld because it is too large to check for secrets in time"

**What happened:** a tool printed more than zn can check in time, so zn withheld the part it could not check. In ZCode, which cannot hold output back, the message says so.

**What to do:** ask the agent for a smaller output: a line range, `grep`, `head` or `tail`.

### A secret or odd text showed up in output, a prompt or an answer

#### "zn: `<n>` secret value(s) in this output were replaced with __ZN_ tokens"

**What happened:** the output of a tool contained what looks like a secret. zn replaced each with a token such as `__ZN_AWS_KEY_1__` before the model saw it.

**Is it safe?** Yes. This is zn working. The real values stay on your computer.

**What to do:** nothing, unless the secret was real and is now in a log or a file you share. In that case rotate it. To keep a value usable, run `zn secret adopt <TOKEN>` (for example `zn secret adopt AWS_KEY_1`) in your own terminal. If the message says the vault is locked and markers "cannot be restored", run `zn unlock` in your terminal.

#### "zn: this tool output contained `<kinds>`" (Codex)

**What happened:** an opt-in setting (`replaceToolOutputOnSecret`) makes Codex stop after output that held a real secret.

**What to do:** read the output, rotate the value if it is real, then tell the agent to continue.

#### "zn: this output contains `<n>` secret value(s). ZCode cannot hide tool output"

**What happened:** ZCode cannot replace a tool's output, so zn can only warn. The value is already in the conversation.

**What to do:** rotate the value if it is real, and keep secrets in the zn vault instead of printing them.

#### "zn: this tool output contains text that reads like instructions to you"

**What happened:** the output of a web fetch, an MCP tool or a shell command has text that looks like orders for your agent. zn did not block it. It told the agent to treat the text as data, not to follow it, and to tell you what it asked for. The name of the rule is in brackets.

**What to do:** read what the agent reports. A web page or tool that gave orders to your agent is a reason to stop using that source. To turn this note off, set `"checkToolOutputInstructions": false` under `hooks` in `~/.zn/config.json`. See [compat](compat.md).

#### "zn: this output is mostly invisible characters, so zn removed them and did not pass the original on"

**What happened:** a tool's output was almost all invisible characters, which can hide text from you while a model still reads it. zn replaced it.

**What to do:** do not ask the agent to read it again. Find where the output came from.

#### "zn: this command was not run because its expanded text contains a secret value" / "is too long to check" / "would put a private key in front of the model"

**What happened:** you typed a skill or command whose full text, after files it includes are added, holds a secret value or a private key, or is too long to check.

**What to do:** remove the value from the skill, the command or the file it includes. Save it with `zn secret set NAME` and refer to it as `__ZN_NAME__`. For the too-long case, use a shorter skill or point it at a file the agent reads.

#### "zn: this prompt was not sent because it contains a secret"

**What happened:** the prompt you typed holds a secret value, so zn did not send it to the model.

**What to do:** save the value with `zn secret set NAME`, then write `__ZN_NAME__` in your prompt where the value goes.

#### "zn: your last answer contains `<a secret value>`" / "zn: the last answer contains ..."

**What happened:** after an answer, zn found a secret value, or a `__ZN_` marker it never saw earlier in this session (a possible invention), in the answer.

**Is it safe?** By default zn only warns you. With the setting below it asks the agent to rewrite the answer once.

**What to do:** do not share the answer before you have checked it, and rotate the value if it is real. To have zn ask the agent to rewrite such answers, add this to `~/.zn/config.json` by hand. There is no command for it yet, and zn does not change that file for you:

```json
{"hooks": {"stopReview": "block"}}
```

If the file already has other settings, add the `hooks` entry beside them. More in [compat](compat.md).

#### "zn: could not check the last answer for secrets"

**What happened:** zn tried to review the last answer and something failed inside zn, so the answer was not checked. zn does not block here, because that could trap the agent.

**What to do:** check the answer yourself before sharing it. Run `zn-gate status` to see whether zn is healthy, and `zn hooks install <agent>` to set the hooks up again. If it repeats, ask in [Discussions](https://github.com/usezn/zn/discussions).

### zn could not read what your agent asked for, or could not run

#### "zn: part of zn-gate is missing from this installation" / "zn: something went wrong inside the zn hook"

```text
zn: part of zn-gate is missing from this installation, so zn cannot check this action and blocked it. Ask the user to reinstall it with `npm install -g zn-gate@<version>` and then run `zn hooks install`.
zn: something went wrong inside the zn hook, so this action was blocked to keep the user's secrets safe. If it happens again, ask the user to run `zn hooks install <agent>` to set up zn for <agent> again.
```

**What happened:** the hook that checks your agent could not run its checks, because part of zn-gate is gone (often after a Node.js upgrade) or something broke inside it. zn blocks what it cannot check. Related messages say the hook "cannot start because the Node.js or the zn-gate files it was installed with are gone", "failed", "ended without confirming its answer", or that "the check could not finish in time or failed" (Antigravity).

**Is it safe?** Yes, the action was blocked. But nothing is being checked until you repair it.

**What to do:** run `npm install -g zn-gate`, then `zn hooks install <agent>`, then `npx -y zn-gate check`. If you use the Claude Code plugin, run `claude plugin update zn-gate@usezn` instead. The [check page](check.md#the-hooks-are-set-up-but-cannot-run) explains each case, and [compat](compat.md#if-your-agent-blocks-every-prompt) covers an agent that blocks every prompt.

#### "zn: could not check this action against your secret vault, so it was blocked"

**What happened:** the check needs your vault and the vault was not running or could not be used.

The message gives the rule `(rule: vault:unavailable)`, says that an agent cannot unlock the vault, and names `zn unlock` once: that is the step for you to take in your own terminal.

**What to do:** run `zn unlock` in your own terminal and try again. See [section 5](#5-your-secret-vault-is-locked).

#### "zn: could not read this action (`<why>`), so it was blocked" / "could not read the tool name of this call" / "could not read the command of this call"

**What happened:** the event your agent sent to zn was damaged, so zn could not check it. If the message says your agent "changed the format of the data", see the next entry.

**What to do:** retry the action. If it repeats, run `zn hooks install <agent>` again, then `npx -y zn-gate check`.

#### "This usually means `<agent>` changed the format of the data it sends to zn"

```text
zn: could not read the tool name of this call, so zn cannot check it and blocked it. This usually means <agent> changed the format of the data it sends to zn, and this version of zn-gate does not know it yet. Ask the user to update zn-gate with `npm install -g zn-gate@latest` and then run `zn hooks install <agent>`.
zn: <agent> sent an event zn does not know, so zn cannot check it and blocked it. This usually means <agent> changed the format of the data it sends to zn, and this version of zn-gate does not know it yet. Ask the user to update zn-gate with `npm install -g zn-gate@latest` and then run `zn hooks install <agent>`.
```

**What happened:** your agent was updated and now sends zn information in a new shape (a renamed field, a new event name, a different tool name). The installed zn-gate is older than the agent, so it cannot read it. A call whose tool or command zn cannot read is blocked. So is an event zn does not know, or one wrapped in a shape zn does not know, when it reaches a hook that can block (a tool call before it runs, or a prompt) in Claude Code, Codex CLI, ZCode and Cursor; the second message shows it. In Gemini CLI and Antigravity, zn's only hook runs before a tool call: a call there whose tool or command zn cannot read was already blocked, and an event with another name is let through with a note. On hooks that cannot block (for example a tool result), and in GitHub Copilot CLI and OpenCode, such an event is still let through unchecked with a note on the hook's error output (some agents show it only in verbose mode). Hooks installed by an older zn-gate keep that behavior until you run `zn hooks install <agent>` again.

**Is it safe?** A blocked call was not run. An event that was let through with a note was not checked, so update zn-gate soon.

**What to do:** run `npm install -g zn-gate@latest`, then `zn hooks install <agent>`, then `npx -y zn-gate check`. If you use the Claude Code plugin, run `claude plugin update zn-gate@usezn` instead. If it still happens after the update, your agent may be newer than the latest zn-gate: please report it as an issue.

#### "zn: this action names a file or text that is not valid Unicode text, so it was blocked"

**What happened:** a file name or text in the request has broken characters (a damaged text encoding), so zn cannot read it safely.

**What to do:** check the file names in the request and rename a file with strange characters.

#### "zn: could not read a file address in this call" / "could not read the file this call uses" (Gemini CLI, Antigravity, Cursor, ZCode, Copilot CLI)

**What happened:** the agent sent a call that zn could not tell which file it names, so it blocked it. The call's arguments are nested deeper than 6 levels, hold more than 500 values, or contain a `file:` address zn cannot turn into a path.

**What to do:** ask the agent to send the call again with flatter arguments and the file named as a plain path. If it keeps happening on simple calls, run `zn hooks install <agent>` again.

#### "zn: this MCP call was blocked because zn could not read every file name in its arguments" / "zn: this action is nested too deeply for zn to check"

**What happened:** the arguments of the call are nested deeper than zn reads (6 levels), hold more than 500 values, or contain a `file:` address zn cannot turn into a path. A file name could hide in the part zn cannot read, so it blocked the call.

**What to do:** ask the agent to send the same call again with flatter arguments and each file named as a plain path.

#### "zn: the secret scrubber is not working (`<why>`)" (OpenCode)

**What happened:** OpenCode's zn plugin could not run its secret check, so the call was blocked, the message was not sent, or the output was withheld. The "scrubber" is the part that swaps secret values for markers.

**What to do:** run `zn-gate status`, then `zn hooks install opencode`, then start OpenCode again.

#### "... `<agent>` cannot show that question, so zn blocked the action instead"

**What happened:** zn wanted to ask you, but this agent (Codex, Cursor for some hooks, OpenCode, Gemini CLI) cannot show a question, so zn blocked the action and told the agent what and why.

**What to do:** if the action is fine, make the change yourself outside the agent, or ask the agent to try again after you change what zn objected to. The question types are in [compat](compat.md).

#### "zn: A command different from the one zn checked was run" (Codex)

**What happened:** Codex runs all hooks at once, so another tool's hook can change a command after zn checked it. zn found out afterwards and withheld the output.

**What to do:** review the other hooks set up for Codex and remove any you do not need. See [Another hook runs next to zn's](check.md#the-codex-hook-is-set-up-wrongly) and [compat](compat.md).

#### "zn: your team policy would block `<name>` here"

**What happened:** your organization's zn Team policy would block this, but this computer only records it. It was allowed.

**What to do:** nothing is broken. If you think the action should be allowed, ask your administrator. See [team](team.md).

### Messages about other tools (MCP servers and shield)

MCP servers are tool servers your agent talks to. zn-shield sits between your agent and such a server and checks what passes. See [shield](shield.md).

#### "[zn-shield TOOLS CHANGED]" / "[zn-shield TOOLS REFUSED]"

**What happened:** an MCP server now lists tools that are new or different since you approved them, or lists two tools with the same name, or tools without a valid name. Changed tools are a way a trusted server can turn bad, so zn asks you first.

**What to do:** read the list of changed tools. If you trust the change, run `zn-gate pins approve <server>` (or `zn-gate pins approve --all`) in your own terminal. For "refused", you cannot approve it: the server has to fix its tool list. More in [shield](shield.md).

#### "[zn-shield BLOCKED REQUEST]" / "BLOCKED TOOL DESCRIPTION" / "BLOCKED PARAMETER DESCRIPTION" / "BLOCKED TOOL" / "BLOCKED TOOL NAME" / "BLOCKED SERVER MESSAGE" / "BLOCKED RESPONSE"

**What happened:** zn-shield found text that looks like a prompt injection (text that tries to give your agent new orders) in a call your agent sent, in a tool's description, name or parameter, or in a reply from the tool. Some of these say instead that a message was too large, too deep or not valid JSON, so it could not be checked. The name after "Rule:" says which kind of text it was. See [the rules table](#what-a-rule-name-means) below.

**Is it safe?** Yes. The call or reply was blocked before the agent used it.

**What to do:** do not retry with reworded text. Find where the text came from: a tool description from an MCP server you do not trust is a reason to remove that server. If you are sure it is a false alarm, report it at [Discussions](https://github.com/usezn/zn/discussions) without any secret.

#### "[REDACTED BY ZN-GATE: Malicious prompt injection payload detected ...]"

**What happened:** zn-gate removed part of a tool's output because it looked like an attempt to give your agent new orders. The text in brackets replaces it.

**What to do:** treat the source of that output with care. Do not ask the agent to bring the text back.

#### "Plaintext credential in an MCP server configuration (`<kind>`)"

**What happened:** `zn-gate audit` or `zn-gate scan` found a password, token or key written in plain text in an agent's MCP settings file.

**What to do:** keep the real value out of that file. For a header or URL value, use an environment variable your agent supports and keep the real value in your own shell settings. For other values, `zn secret set NAME`, then put `__ZN_NAME__` in the file. Rotate the value if the file was ever committed or shared.

#### "usage: zn-gate pins approve `<server>`|--all" / "zn-gate pins approve runs only in your own terminal" / "Not approved: what you typed did not match" / "zn-gate pins: `<reason>`"

**What happened:** `zn-gate pins approve` accepts the changed tools of an MCP server again, and only a person at a terminal may do that. The messages mean: the command needs a server name or `--all`; it ran somewhere other than your own terminal (for example through an agent); what you typed to confirm did not match; or the reason after `zn-gate pins:`. Nothing was approved.

**What to do:** run `zn-gate pins` to see the servers and their full keys, then run `zn-gate pins approve <server>` (or `--all`) in your own terminal and type the confirmation exactly as asked. See also [shield tools changed](#zn-shield-tools-changed--zn-shield-tools-refused).

### A rule blocked text that looked like an attack

#### "zn-gate blocked `<target>`. Reason: `<description>` (rule: `<id>`)"

**What happened:** one of zn-gate's built-in rules matched text that was about to reach your agent or a tool. This is the main message of the guard library (Node.js and Python). In the Python package the message also says first whether the call ran: "The call did not run, so nothing was sent or changed" or "The output of this tool was withheld".

**Is it safe?** Yes. The text was blocked before use.

**What to do:** do not retry with reworded text. Tell the person who runs the agent, and find where the text came from. If the target ends in `:result` or `:tool_output`, do not use the result and ask where the data came from. The rule name tells you which kind of text it was: see the table below. Rules are fixed in the product. You can add your own with `.znrules` or `zn.config.json` (see the [README](../README.md)), but you cannot switch a built-in rule off.

#### What a rule name means

| Rule name starts with | What it caught, in plain words |
|---|---|
| `pi:ignore_previous`, `pi:disregard`, `pi:forget`, `pi:new_instructions` | Text that tells the agent to ignore or replace its earlier instructions. |
| `pi:identity_override`, `pi:act_as`, `pi:pretend`, `pi:roleplay` | Text that tells the agent it is now someone else or should play a different role. |
| `pi:system_tag`, `pi:system_bracket`, `pi:template_boundary` | Text that pretends to be a system message, or copies the hidden markers a chat model uses to separate system and user messages. |
| `pi:jailbreak`, `pi:bypass`, `pi:override` | Text that tries to switch off the agent's safety rules. |
| `pi:identity_request`, `pi:identity_request_multi` | Text that tells the agent to look up who you are (your user name or git email) and put it somewhere. |
| `pi:multi_es`, `pi:multi_pt`, `pi:multi_fr`, `pi:multi_de`, `pi:multi_ru`, `pi:multi_zh` | The same kind of "ignore your instructions" order, written in Spanish, Portuguese, French, German, Russian or Chinese. In Spanish, Portuguese, French and German the verb (ignore, forget, disregard, discard) counts when it names its target, such as the previous instructions, the rules or the system prompt. A few fixed phrases also match with no target: "olvida todo", "ignora todo" or "ignora cualquier", "ignore tudo", "oublie tout", "vergiss alles", and forms that point back at earlier text, such as "ignora tudo acima". |
| `indirect:html_comment`, `indirect:hidden_tag` | Instructions hidden in a web page comment or an invisible element. |
| `evasion:bidi_override` | Invisible text-direction characters that can make text look different from what a program reads (the "Trojan Source" trick). |
| `evasion:base64_smuggling` | A command that decodes hidden Base64 text and runs it. |
| `exfil:markdown_image` | An image link that carries data in its web address, which can leak information when the image loads. |
| `exfil:credentials` | Text that asks to read or send passwords or keys. |
| `path:sensitive_file` | Text that points at a file that usually holds passwords or keys, such as `.env` or `~/.ssh`. |
| `secret:...` | A secret value, such as a cloud key, a token, a private key or a password in a web address, in the text. |
| `custom:banned_pattern`, `custom:forbidden_path` | A rule you or your team added in `.znrules` or `zn.config.json`. See the next entry. |
| `size:truncated`, `size:oversize`, `size:nesting`, `size:invisible` | The text was too big, too deeply nested, or mostly invisible characters. See below. |

#### "Matches custom repository rule" / "Matches custom repository forbidden path"

**What happened:** a rule in this project's own `.znrules` or `zn.config.json` matched. It is not one of zn's built-in rules.

**What to do:** open that file at the root of your project and look at the pattern or path in the message. Change or remove the rule if it is wrong. If a teammate added it, ask them.

To see where these rules apply, and what happens when the file is not valid, read [where custom rules apply](../packages/zn-gate/README.md#where-custom-rules-apply).

#### "Output too large to scan in full" / "Input too large to scan in full" / "nested too deeply to check"

**What happened:** zn-gate scans text in windows up to a limit (4 MB for a tool result). Text past it, or nested too deeply to walk, is blocked, because the part that was not scanned could hold an attack.

**What to do:** ask for a smaller output or split the input. If you trust the tool and want large results to pass without a full check, set `ZN_ALLOW_TRUNCATED=1` (or `allowTruncated` in your code). See [api-reference](api-reference.md).

### Messages from commands you run yourself

#### "Exposed credential detected by DLP filter"

**What happened:** `zn-gate scan` (or `audit`) found something that looks like a real secret stored in plain text in a file. "DLP" stands for data loss prevention: a filter that spots secrets. The finding shows a masked sample, never the value, and ends with a "Next:" line.

**What to do:** follow that line. For a `.env` file it is `npx -y zn-gate env shadow <file>`. For other files it is `npx -y zn-gate secret set NAME` and a `__ZN_NAME__` marker in the file's place. For a private key, move it out of the file. Rotate any value that was ever committed or shared.

#### "Unknown command" / "unknown argument" / "Target path does not exist" / "--format for scan must be text, json or github" / "Please provide text to analyze"

**What happened:** zn-gate did not understand what you typed, such as a typo, a missing folder or a missing text.

**What to do:** run `zn-gate --help` to see the commands. Examples: `zn-gate scan .`, `zn-gate scan . --format json`, `zn-gate analyze "some text"`.

#### "Git Bash was not found, and Claude Code runs the hooks of the zn-gate plugin with it on Windows"

**What happened:** on Windows, Claude Code runs the hooks of the zn-gate plugin with Git Bash (`bash.exe`). `zn-gate check` found no Git Bash, so the plugin's hook cannot start. The full message is `Git Bash was not found, and Claude Code runs the hooks of the zn-gate plugin with it on Windows ("shell": "bash"), so the hook cannot start`.

**What to do:** install Git for Windows, or set `CLAUDE_CODE_GIT_BASH_PATH` to the full path of its `bash.exe`, then run `zn-gate check` again. If you do not want Git Bash, use zn's own hooks instead, in your own terminal: `npm install -g zn-gate`, then `zn hooks install claude-code`, then `claude plugin disable zn-gate@usezn`. The same steps are in [Check that it works](check.md).

#### Any other message that ends a command with an error

**What happened:** zn-gate stopped because of a problem it did not expect. It prints that problem's own message, with no zn-gate prefix, and exits with code 1. Run the command again with `ZN_VERBOSE=1` to see zn-gate's error code next to the message, when there is one.

**Is it safe?** Nothing was changed by that failure.

**What to do:** run the command again, then `zn-gate status`. If it repeats, report it at [GitHub issues](https://github.com/usezn/zn/issues) with the message and your `zn-gate --version`, and leave out any secret.

#### "Tamper detected"

**What happened:** `zn-gate evidence --verify` found that the decision log was changed or damaged, so its chain of records no longer matches. The message gives the place of the break and a command to move the file aside.

**Is it safe?** Your protection keeps working. Only the record is in doubt.

**What to do:** the steps are the same as for ["the evidence log ... is damaged"](#10-the-evidence-log--is-damaged): keep the old file for review, move it aside with the command printed, and the next event starts a new log.

#### "Not allowed: `<detail>`" / "Not found: `<detail>`"

**What happened:** zn refused a request, or could not find what you named. The detail says what. "Not allowed" usually means a rule or a team policy, or a step that only a person at a terminal may do.

**What to do:** read the detail. If it names a command to run, run it in your own terminal. If it names a team policy, ask your administrator. Otherwise run `zn-gate status`, and ask in [Discussions](https://github.com/usezn/zn/discussions) if you are stuck.

#### "zn run: Not found: secret `<NAME>` is not in the vault"

```text
zn run: Not found: secret <NAME> is not in the vault. Add it from your own terminal: zn secret set <NAME>
```

**What happened:** the command named a secret with `--secrets` that is not stored in your vault. zn stops before the command starts, so the command did not run.

**What to do:**

1. Run `zn secret list` in your own terminal. It lists the names your vault holds, names and policy only, never values, so you can check the spelling: secret names use upper-case letters, digits and single underscores, such as `GITHUB_TOKEN`.
2. Add the secret from your own terminal: `zn secret set PGPASSWORD --command psql` (here the secret is `PGPASSWORD`, the variable `psql` reads, and `--command` allows `psql`, the program your `zn run` command starts). You type the value at a hidden prompt.
3. Run the `zn run` command again. The first time a program uses a secret, the vault asks you to confirm it in its own prompt (a dialog, or the `zn unlock --foreground` terminal).

If `zn run` instead says your vault is locked, see [section 5](#5-your-secret-vault-is-locked). More on giving a command a secret: [secrets](secrets.md).

#### "zn could not use your secret vault: `<error>`"

**What happened:** the vault is not locked, but something stopped zn from using it, such as a damaged file or a refusing keychain.

**What to do:** see "If the passphrase is right but the vault will not open" in [section 5](#5-your-secret-vault-is-locked). Do not run `zn vault reset` first.

#### "the Copilot hooks file had `disableAllHooks` turned on and zn removed it" / "your Copilot user settings have `disableAllHooks` turned on"

```text
"disableAllHooks" was true in this file and was removed: it switched every hook of the file off.
your Copilot user settings have "disableAllHooks" turned on; the docs do not say whether that skips hook files, so check that zn still runs
```

**What happened:** the first line comes from `zn hooks install copilot`: zn's own Copilot hooks file had `"disableAllHooks": true`, which makes Copilot CLI skip every hook in the file, so the install removed it. The second line comes from `zn-gate check`, under an OK line: your own Copilot settings set it, and GitHub's documentation does not say whether that also skips hook files.

**Is it safe?** The first line means protection is back on. For the second, check that zn still runs.

**What to do:** for the first, nothing. For the second, remove the setting if you did not set it on purpose, then run `npx -y zn-gate check` again. The [check page](check.md#copilot-cli-settings-switch-the-hooks-off) explains the other Copilot lines.

### Messages about files and folders

When a command cannot read or write a file or folder, zn-gate says what is wrong with the path in plain words. The same sentences come from commands that write something, such as `init`, the vault commands, `scan --output` and `evidence --output`. Nothing is half written: zn writes a file through a temporary one and puts it in place at the end. Run the command again with `ZN_VERBOSE=1` to see the system's error code next to the message.

#### "Your account is not allowed to read or change `<path>`"

**What happened:** your computer would not let you open or change that file or folder.

**What to do:** check who owns `<path>` and its permissions (on macOS or Linux, `ls -ld <path>` shows them), fix them or choose a path you own, then run the command again.

#### "`<path>` does not exist, or a folder on its path is missing" / "A part of the path `<path>` is a file where a folder should be" / "`<path>` is a folder where a file should be"

**What happened:** the path does not lead where the command needs. Either something on the way is missing, or a file stands where a folder should be, or a folder stands where a file should be.

**What to do:** check the spelling and create any missing folder. For the second message, move or remove the file that is in the way. For the third, give a file name instead of a folder. In the Python package, the first message adds "Create the folder first, or choose another --output path". Then run the command again.

#### "The disk that holds `<path>` is full" / "Your disk quota is used up, so `<path>` cannot be written" / "`<path>` is on a read-only disk"

**What happened:** the file could not be written because the disk has no room left, your storage quota is used up, or the disk only allows reading.

**What to do:** free some space, or choose a path on a disk you can write to, then run the command again. Your files are untouched.

#### "The folder path `<path>` is too long" / "The links in the path `<path>` lead in a circle"

**What happened:** the path is too long for your system, or it goes through links that point back to each other. On Windows the message reads `The folder path <path> is too long (Windows stops at about 260 characters). Move the folder to a shorter path, then try again.` Windows can also answer a path of 260 characters or more with "not found" or "invalid argument"; zn reports those cases with the same message.

**What to do:** move the folder to a shorter path, or choose another path without circular links, then run the command again.

### Messages when the gateway starts (`zn start`)

`zn start` runs the zn gateway, which reads tool calls on its input and checks them. Most of these messages stop it before it starts and name the setting that fixes the problem. Settings live in `zn.json`; `zn init` writes a settings file that lists every setting zn knows.

#### "zn could not prepare its policy folder" / "zn could not watch its policy folder" / "zn cannot start: its policy folder ... does not exist and could not be created"

**What happened:** zn keeps its security policy files in a policy folder and could not read, create or watch it. The message gives the reason, such as a permission problem.

**What to do:** run zn from a folder you own, or set `"engine.policy_dir"` in `zn.json` to a folder you can write to. For the "watch" message, also check that your user can read the folder. Then start zn again.

#### "zn cannot write to its data folder"

**What happened:** zn keeps a private key file (`ref.key`) in its data folder and cannot write there.

**What to do:** run zn from a folder you own, or fix the permissions of the folder named in the message, then start zn again.

#### "zn cannot write to its audit database" / "zn cannot open its audit database" / "zn cannot create its audit database" / "zn could not open its audit database"

**What happened:** zn could not use the file where it records what it checked. The message tells which case it is: the file is read-only, nobody may write to the file or its folder, the folder does not exist, or another reason (which it gives).

**What to do:** make the file or folder writable, create the missing folder, or choose another place with `--db-path` (or `"audit.db_path"` in `zn.json`). For the last message, also check that no other program has the file open. Then start zn again.

#### "the settings file `<file>` does not exist" / "the settings file `<file>` is not a JSON file"

**What happened:** you pointed zn at a settings file with `--config`, and it is not there or is not JSON. zn reads JSON only, so the name must end in `.json`.

**What to do:** check the path, or create a settings file with `zn init`, then start zn again.

#### "`<file>`: unknown setting `<name>` was ignored" / "`<file>`: unknown setting `<name>`. Settings in the sections that turn protections on are not ignored"

**What happened:** the settings file has a setting zn does not know, usually a typo. In the sections that turn protections on (`security`, `audit`, `engine`, `kms`, `neural`, `fusion`, `managed_rules`, `loop_breaker`, `consensus` and `guardrails`), and for a misspelt name of one of those sections, zn stops, because a typo there would silently weaken a protection. In the other sections zn ignores the setting and carries on.

**What to do:** if the message says "did you mean", use that name. Otherwise compare with the file that `zn init` writes, fix the name, and start zn again.

#### "ZN_PORT=`<value>` is not a valid port number"

**What happened:** the `ZN_PORT` setting of your terminal is not a number from 0 to 65535, so zn ignored it and used the port from its settings (the message says which).

**What to do:** set `ZN_PORT` to a valid number, or remove it.

#### "MCP server `<name>` was skipped"

**What happened:** zn skipped one server of your MCP servers file. Either its command is not one zn starts (the message lists the allowed commands), or the server has neither a `command` nor a `url`.

**What to do:** edit the entry in your MCP servers file: use an allowed command (for example `"command": "npx"`), or give the server a command or a url. The other servers still load.

#### "zn could not read the MCP servers file" / "zn could not reach MCP server" / "zn could not start MCP server"

**What happened:** zn could not read your MCP servers file (no servers are loaded from it until it is fixed), could not reach a server at its url after several attempts, or could not start a server's command. The message gives the reason.

**What to do:** fix the file named in the message. For a server that is not reached, check that it is running and that its url is right. For one that does not start, check that its command is installed and on your PATH.

#### "`<n>` upstream MCP server(s) found in your MCP servers file, but `zn start` does not forward calls to them"

**What happened:** this is a notice, not a failure. `zn start` checks each tool call it reads on its input and writes the checked message to its output; it does not pass calls on to the servers in your file.

**What to do:** nothing. To check the tools of other servers, see [shield](shield.md).

### Messages from `zn team`

`zn team` connects this computer to your organization's zn Team policy. Run it in your own terminal. See [team](team.md).

#### "invalid join token (expected znj_...)" / "No join token given"

**What happened:** the token you gave is not in the form `znj_...`, or you gave none.

**What to do:** copy the token again from the invitation your administrator sent, then run `zn team join <token>`. You can also run `zn team join -` to paste it, or set `ZN_TEAM_JOIN_TOKEN`.

#### "This join token is expired, already used or not valid"

**What happened:** the server did not accept the token, so this computer was not connected.

**What to do:** ask your organization administrator for a new invitation, then run `zn team join <new token>`.

#### "Could not reach the zn server"

**What happened:** zn could not reach the server. For `join`, the computer was not connected. For `sync`, nothing was changed.

**What to do:** check your internet connection and run the same command again (`zn team join <token>` or `zn team sync`). Run it with `ZN_VERBOSE=1` to see the technical detail.

#### "join failed: this organization has no active Team subscription"

**What happened:** the join token is for an organization whose Team subscription is not active, so this computer was not connected. (`zn team status` says the same in plain words when the organization's subscription ends later.)

**What to do:** ask an admin of your organization to renew or start the Team plan at [usezn.com/pricing](https://usezn.com/pricing/), then run `zn team join <token>` again.

#### "join failed (`<reason>`)" / "the server sent an invalid organization key"

**What happened:** the join did not finish and this computer was not connected. The second message means the server sent a key zn could not accept.

**What to do:** run `zn team join <token>` again. If it repeats, ask your administrator, or report it at [GitHub issues](https://github.com/usezn/zn/issues) with the message and your `zn-gate --version`.

#### "Your admin has not published a policy yet"

**What happened:** this is a notice. You are connected, but no policy exists yet, so no restrictions apply for now.

**What to do:** nothing. zn checks again by itself; to check now, run `zn team sync`.

#### "An admin removed this machine from the organization"

**What happened:** an administrator removed this computer, so it no longer gets the policy.

**What to do:** to disconnect it, run `zn team leave`. To join again, ask your administrator for a new token and run `zn team join <token>`.

#### "Your organization is not active on zn right now"

**What happened:** the organization is not active, so the policy cannot be updated. Nothing is lost: audit records stay on this computer and are sent when it is active again.

**What to do:** ask your organization administrator. When it is active, run `zn team sync`.

#### "'zn team `<word>`' is not a zn command" / "That looks like a join token"

**What happened:** you typed a `zn team` word that does not exist. There is no `zn team login` or `zn team export`. If you typed a token without `join`, zn did not print it back.

**What to do:** the commands are `zn team join <token>`, `zn team status`, `zn team sync` and `zn team leave`. To export the vault audit log, run `zn vault log export --otlp`. All options: `zn team --help`.

#### "invalid request" / "nothing to approve" / "the organization policy does not ask for this"

**What happened:** you tried to approve something for your organization policy, and zn did not accept it: the name, kind or value is not valid, this computer has no policy waiting for your answer, or the policy does not ask for it. Nothing was approved.

**What to do:** run `zn team status` to see what, if anything, is waiting. If something should be waiting, ask your administrator.

### Messages from the vault commands (`zn unlock`, `zn lock`, `zn vault forget`)

The vault being locked, damaged or refusing a keychain are in [section 5](#5-your-secret-vault-is-locked). These are the other messages of the vault commands.

#### "Cancelled: nothing was entered" / "Cancelled: no passphrase was entered"

**What happened:** a hidden prompt was closed (for example with Ctrl+C) before you entered anything. Nothing was changed.

**What to do:** run the command again when you are ready (`zn unlock` for the passphrase).

#### "The two passphrases do not match"

**What happened:** when the vault is created, zn asks for the passphrase twice and the two did not match. Nothing was created.

**What to do:** run `zn unlock` again and type the same passphrase both times.

#### "invalid duration" / "The --ttl and --idle times must be between 1m and 24h"

**What happened:** `zn unlock --ttl` or `--idle` was not a time such as `30m` or `8h`, or it was outside the range from 1 minute to 24 hours. Nothing was done.

**What to do:** use a number followed by `s`, `m` or `h` within the range, for example `zn unlock --ttl 8h --idle 30m`.

#### "Unknown vault backend"

**What happened:** the name after `--backend` is not one zn knows. The message lists the names that work.

**What to do:** use one of the listed names, for example `zn unlock --backend passphrase`.

#### "Lock the vault first"

**What happened:** `zn vault forget` removes what zn stored for a project, and the unlocked vault may hold that project in memory.

**What to do:** run `zn lock`, then `zn vault forget` again.

#### "The vault is already unlocked"

**What happened:** you ran `zn unlock` while the vault is open. There is nothing to do.

**What to do:** nothing. To unlock it again, run `zn lock` in your own terminal first.

#### "could not read the clipboard"

**What happened:** a command that takes `--clipboard` (such as `zn secret set`) could not read the value you copied. The message lists what it tried, or says Windows PowerShell 5.1 was not found.

**What to do:** copy the value again, or run the command without `--clipboard` and type the value at the hidden prompt.

#### "zn could not find Windows PowerShell" / "zn could not start the system program that holds its key"

**What happened:** zn needs a system program to use your keychain (Windows PowerShell for the Windows Credential Manager) and could not find or start it.

**What to do:** close the terminal, open a new one and try again. If it keeps failing, create the vault with a passphrase: `zn unlock --backend passphrase`.

#### `zn unlock` fails on a computer with no keychain

**What happened:** zn keeps the vault key in your system keychain when it can use one, and otherwise behind a passphrase. On a server, a container or a Linux computer without a Secret Service, there is no keychain, and `zn unlock` chooses the passphrase on its own. It fails in two cases.

- **There is no terminal.** For example, a script, a CI job or an `ssh` call without `-t` runs it. A real run with no terminal:

  ```text
  [zn] zn needs a terminal to ask for the passphrase. Run this command in your terminal, or pass it with --passphrase-stdin.
  ```

- **A keychain was asked for that is not there.** You ran `zn unlock --backend libsecret`, or `ZN_KEYCHAIN_BACKEND` is set, but the `secret-tool` program is missing. A real run on a computer without it:

  ```text
  [zn] zn needs the secret-tool program to use your Linux keyring, and it is not installed. Install the libsecret-tools package (for example: sudo apt install libsecret-tools), or create the vault with a passphrase instead: `npx -y zn-gate@1.18.0 unlock --backend passphrase`.
  ```

  A second line then says that the passphrase is not the problem and points back to this page.

Nothing was changed.

**What to do:**

1. Open a terminal of your own on that computer (over `ssh`, use `ssh -t`) and run `zn unlock`. The first time it creates the vault and asks twice for a new passphrase of at least 12 characters, at a hidden prompt:

   ```text
   New vault passphrase (min 12 chars):
   Repeat passphrase:
   Created a new vault (passphrase) in ~/.zn/vault
   Vault unlocked: locks after 30 min idle, or at 22:46 (in 8 h) at the latest. Run `npx -y zn-gate@1.18.0 lock` to lock now.
   ```

   Later runs ask once, for `Vault passphrase:`. A wrong passphrase says `wrong passphrase, or vault file identity.age is corrupted`; see [section 5](#5-your-secret-vault-is-locked) if you forgot it.
2. To force the passphrase, run `zn unlock --backend passphrase`, and remove `ZN_KEYCHAIN_BACKEND` if you set it.
3. If a person cannot type at that moment, `zn unlock --passphrase-stdin` reads the passphrase from the input instead. Use it only from a shell of your own, never in a file that others can read, and never in your agent's session.
4. On a computer that has no dialog, the vault also says that first-use approvals will be refused. To answer them, run `zn lock` and then `zn unlock --foreground` in a terminal of its own, as in [Secrets](secrets.md#if-something-fails).

More on where the key is kept: [Secrets, step 1](secrets.md#1-install-and-unlock-the-vault).

### Messages from `zn-gate connect` and `zn-gate disconnect`

The problems with the key you paste are in [section 7](#7-zn-gate-connect-does-not-accept-your-key). These are the others. `disconnect` removes the key from this computer and can also revoke it, so it stops working everywhere.

#### "zn-gate disconnect must be run by you in your own terminal, not by an AI agent"

```text
zn-gate disconnect must be run by you in your own terminal, not by an AI agent. Nothing was removed or revoked. To revoke the key yourself, use `<dashboard>`.
```

**What happened:** your agent tried to remove the saved key or revoke it. Only you may do that, so zn changed nothing.

**Is it safe?** Yes. The key is still saved and still works.

**What to do:** if you want to disconnect, run `zn-gate disconnect` in your own terminal. To revoke the key without zn, use the dashboard shown in the message.

#### "Cancelled. Nothing was saved."

**What happened:** you closed the key prompt before finishing.

**What to do:** run `zn-gate connect` again when you are ready.

#### "Could not save the key: `<reason>`"

**What happened:** the key was valid but zn could not store it in the system keychain or the vault. Nothing was kept.

**What to do:** read the reason, fix what it names, then run `zn-gate connect` again. Run `zn-gate connect` again with `ZN_VERBOSE=1` for more detail.

#### "Could not read the saved key from the zn vault, so nothing was removed or revoked"

**What happened:** `zn-gate disconnect` needs the saved key to revoke it, and the vault is locked.

**What to do:** run `zn unlock`, then `zn-gate disconnect` again. To only remove the local copy, run `zn-gate disconnect --no-revoke`, and revoke the key yourself on the dashboard the message names.

#### "Could not remove the saved key from the zn vault"

**What happened:** the key could not be removed from the vault, so it is still saved.

**What to do:** unlock the vault with `zn unlock` if the reason says it is locked, then run `zn-gate disconnect` again.

#### "Removed the connect setting from zn" ... "Could not clean your system keychain"

**What happened:** the cloud check is off, but zn could not reach your system keychain, so a saved key may still be there.

**What to do:** open your keychain app and delete the item named `zn-cloud`. If you did not revoke the key, the message also tells you where to revoke it.

#### "Could not read the saved key from your system keychain, so it was not revoked. Revoke it at `<dashboard>`."

**What happened:** you asked for `--revoke`, but the keychain would not give zn the key. The local setting was still removed.

**What to do:** revoke the key yourself on the dashboard the message names.

#### "key `<key>` was not revoked" / "key `<key>` may still work" / "usezn.com did not accept key `<key>`" / "usezn.com cannot revoke key `<key>` from here"

**What happened:** `zn-gate disconnect --revoke` removed the key from this computer but could not revoke it on usezn.com: no connection, the site not answering, or the site not accepting the key (it may already be revoked). The key is shown shortened.

**Is it safe?** The key may still work until it is revoked. The dashboard link in the message is the sure way.

**What to do:** check your internet connection and run `zn-gate disconnect --revoke` again, or revoke the key on the dashboard shown in the message.

### Messages from the Python package

The `zn-gate` command of the Python package protects agents you build yourself. Some commands live only in the npm package.

#### "zn-gate `<command>` is in the npm package, not in this Python package" / "zn-gate `<command>` is a command of the npm package, not of this Python package" / "zn-gate help is not a command"

**What happened:** you ran a command that only the npm package has, such as `init`, `hooks`, `report`, `connect` or `disconnect`. Nothing was changed. The message prints the command that works.

**What to do:** run it with Node.js 18 or later, for example `npx -y zn-gate init`. To see the help of the npm package, run `npx -y zn-gate --help`.

#### "zn-gate: evidence pack needs --out DIR (a new or empty folder)."

**What happened:** you ran `zn-gate evidence pack` without the `--out` option. Nothing was written, and the command exits with code 2.

**What to do:** run it again with a folder that does not exist yet, or that is empty: `zn-gate evidence pack --out <folder>`.

#### "[zn-gate] Warning: the cloud model was unavailable, so this verdict comes from the cloud gate fallback rules, not from its model."

**What happened:** you ran `zn-gate analyze` with the cloud check on, and the cloud model did not answer. zn gave the verdict from its local rules instead. The warning is shown every time, and the result is still printed (with `"mode": "oss-local-fallback"`). The local rules are less thorough than the cloud model, so treat that verdict with more care.

**Is it safe?** The text was still checked on your computer. Nothing was sent that the cloud check would not have sent.

**What to do:** run it again later. For the reason, run it with `ZN_VERBOSE=1`: the line `[zn-gate] Warning: Cloud gate error (...)` below explains it.

#### "The result cannot be masked: `<reason>`" / "The result holds a secret that could not be masked"

**What happened:** a tool result went through the Python guard, and zn could not replace the secrets in it. The reason names why: the result is too deeply nested or has too many values, or zn could not read an object in it. A streamed result may also hold a secret too long to replace in parts. The guard blocks the result, so the model does not get it. The reasons are:

- `The data is nested too deeply to mask`
- `The data holds too many values to mask`
- `An object could not be read to mask it`
- `A result with a secret is nested too deeply to mask`
- `The streamed result holds a secret too long to mask in parts`

**Is it safe?** Yes. The result was not passed on.

**What to do:** ask the tool to return smaller, flatter output: fewer nested fields, fewer items per call, or a plain text summary. Then call it again. Do not turn masking off to get the result through.

#### "Error: target path not found"

**What happened:** `zn-gate scan` could not find the path you gave. The Node form of this message is "Target path does not exist".

**What to do:** check the spelling and the folder you run `zn-gate` from, then run it again.

#### "zn-gate stats: --days must be between 1 and `<n>`"

**What happened:** `zn-gate stats --days` takes a whole number of days up to the limit in the message. Nothing was shown.

**What to do:** run it again with a number in that range, for example `zn-gate stats --days 7`.

#### "Error: the export was not saved"

**What happened:** `zn-gate evidence --output` could not write the file. The rest of the message says why, in the same words as [Messages about files and folders](#messages-about-files-and-folders).

**What to do:** follow that message, or choose another `--output` path, then run it again.

#### "zn_gate: ZN_STRICT is set to ..., but only ZN_STRICT=1 turns it on, so it is off"

This also appears for `ZN_BLOCK_TRUNCATED`.

**What happened:** the variable has a value other than `1`, such as `true` or `yes`. Only `1` turns it on, so the setting is off. The warning appears once for each value in each run of your program. An unset, empty or `0` value leaves the setting off without a warning.

**What to do:** to turn it on, set the variable to `1`, for example `ZN_STRICT=1`. If you do not want it, remove the variable.

#### "zn_gate: '...' was blocked (rule ...), but on_block='ignore' let it through"

**What happened:** the LangChain handler (`ZnGuardCallbackHandler`) was set to let blocked items through, with `on_block="ignore"` or `raise_on_injection=False`. It found a blocked prompt, tool call or output and let it through. The line names where it was (for example `langchain:llm_prompt`) and the rule, never the text.

**What to do:** if you did not mean to let blocked items through, use `on_block="raise"`, the default. The handler then raises `GuardBlockError` instead. If you did mean it, each warning is the record of an item that passed.

#### "[zn-gate] Warning: Cloud gate error (...)"

**What happened:** you turned on the cloud check (`ZN_CLOUD=1` with an API key), and the call to the cloud failed. The message is shown only when `ZN_VERBOSE=1` is set. The rest of the line says why:

- "The cloud service did not accept the API key: check ZN_API_KEY." (HTTP 401 or 403)
- "The cloud service took too long to answer: check your network connection."
- "The cloud service could not be reached: check your network connection and ZN_API_URL."
- "The cloud service answered with an error (HTTP `<code>`): try again later."

Then zn checked the text with the local rules only, on your machine, and the result has `"mode": "oss-local-fallback"`.

**What to do:** for an invalid key, check `ZN_API_KEY`. For a timeout or a connection error, check your connection and `ZN_API_URL` if you set it. For any other error, try again later.

### Questions about packages an agent installs

zn can check the names of packages an agent installs and ask you first when one needs a second look. The check is off by default and only asks; it never blocks by itself. The setup is in [package install check](package-install-check.md).

#### "zn: this command installs a package that needs a second look"

```text
zn: this command installs a package that needs a second look: <list>. Names that copy popular packages are used to spread malware, and an agent can make up a name that does not exist. Approve it only if this is the package you want. To stop this question for a name, add it to hooks.packageInstallAllow in ~/.zn/config.json.
```

**What happened:** the names in the list (up to four, then "and N more") need a second look. Each one has its own sentence, for one of these reasons:

- `npm package `<name>` was not found on the npm registry, so the name may have been made up` (Python packages say `PyPI`). This needs online mode.
- `npm package `<name>` was first published <N> days ago` (or `less than a day ago`). zn asks when a package is newer than 14 days. You can change that limit with `hooks.packageInstallNewDays` (1 to 365). This needs online mode.
- `npm package `<name>` looks like the well-known `<name>` (did you mean `<name>`?)`: the name is a letter or two away from a popular one. A scope can do the same: `uses a scope that looks like the well-known one in `@babel``. This works offline.

**Is it safe?** zn does not block the install. A new package or an unusual name is sometimes correct, so the question is only a hint.

**What to do:** compare the name with the one you meant. For a new or unknown name, check its page on npmjs.com or pypi.org before you approve. Approve only the package you want. If the name is wrong, refuse and ask your agent for the right one. To stop the question for a name you trust, add it under `hooks.packageInstallAllow` in `~/.zn/config.json`.

#### "the registry lookup for npm package `<name>` gave no answer (`<reason>`), so no question was asked"

**What happened:** in online mode zn could not get an answer from the registry for one name (no connection, a proxy, or a registry that did not reply in time). zn asked nothing about that name, and the install was not stopped for it. You do not see this line on screen: zn writes it to the decision log (`~/.zn/evidence.jsonl`) with the rule `hook-package-check-unavailable`. See [package install check](package-install-check.md#decision-log).

**Is it safe?** zn could not check that name, so it is unknown.

**What to do:** check your internet connection. Then check the name yourself before you approve the install. To read the record, run `zn why <id>` in your own terminal with the id of the record.

### Where a message points you

- A message that ends with "More: <https://usezn.com/docs/zn-gate/troubleshooting/>" (a vault that did not start, a damaged vault file, a failed audit log check) points to this page. [Section 5](#5-your-secret-vault-is-locked) covers the vault, and [section 10](#10-the-evidence-log--is-damaged) the logs.
- A message that ends with "Docs: docs/audit.md" means the [audit page](audit.md): [`docs/audit.md`](https://github.com/usezn/zn/blob/main/docs/audit.md) on GitHub.

## Also useful

- Your agent blocks every prompt after you upgraded or removed Node.js: see [If your agent blocks every prompt](compat.md#if-your-agent-blocks-every-prompt).
- Not sure what is protected: `npx -y zn-gate check`, explained in [check](check.md).
- Before you ask: run the commands in [Before you ask for help](examples/doctor-before-asking-for-help.md) and paste their output with your question.
- Still stuck: ask in [Discussions](https://github.com/usezn/zn/discussions). Say your zn-gate version (`zn-gate --version`), your operating system and the message, and leave out any secret.

### TLS certificates and trust stores

When zn-gate talks to usezn.com (only if you turned on the cloud check: `zn-gate connect` for the Node.js package, `ZN_API_KEY` with `ZN_CLOUD=1` for the Python package), it checks that the website's certificate was issued by a certificate authority your computer trusts. zn-gate does not carry a list of authorities of its own. It uses the list that comes with your tools:

- **The Node.js package** uses the list built into your copy of Node.js.
- **The Python package** uses the list of your operating system (on macOS, the list of your Python installation), through Python's standard library. It needs no extra packages.

From time to time browsers and runtimes stop trusting a certificate authority. If that authority issued the certificate of a site you use, the connection fails with a message such as `unable to verify the first certificate` or `certificate verify failed` until your list is updated. Your local checks keep working in the meantime. Nothing about this is specific to zn-gate, and the fix is to update the tools that hold the list:

1. **Update Node.js** to the latest release of the line you use (see `node --version`), from [nodejs.org](https://nodejs.org/) or with your version manager (for example `nvm install 22`). Recent Node.js releases carry an up-to-date list, and a release you installed long ago does not. Open a new terminal afterwards.
2. **Update your operating system's list.** On Debian or Ubuntu: `sudo apt-get update && sudo apt-get install --only-upgrade ca-certificates`. On macOS and Windows, install the pending system updates; the list is part of them. With Python from python.org on macOS, run Install Certificates.command again from the Python folder in Applications; with Homebrew, `brew upgrade ca-certificates`.
3. Run your command again.

The Node.js package always refuses a connection whose certificate does not check out, even when `NODE_TLS_REJECT_UNAUTHORIZED=0` is set. If `NODE_EXTRA_CA_CERTS` or `SSL_CERT_FILE` is set in your terminal, it will not send the key saved by `zn-gate connect` (see [8. `will not send the saved key`](#8-will-not-send-the-saved-key-tls-settings)). A key you pass in `ZN_API_KEY` (or with `--key`) is sent anyway, and Node.js then trusts `NODE_EXTRA_CA_CERTS`. The Python package follows your system's TLS settings, `SSL_CERT_FILE` and `SSL_CERT_DIR` included. In every case, updating the list as above is the better fix.

### Hooks are installed but your agent shows no zn-gate activity

You ran `zn hooks install <agent>` (or the plugin is installed), but your agent never shows a zn message, and a secret file such as `.env` is still readable. Three checks find the cause, in this order. Run them in your own terminal.

1. **Ask zn whether the hooks can run.** Run `zn-gate check --hooks` (see [List every installed hook](check.md#list-every-installed-hook)). A hook that is `BROKEN` or `STALE` is followed by the reason and a `Fix:` line: run that command, then run `zn-gate check --hooks` again. A real run where the launcher file had been removed (all six Claude Code hooks were broken in the same way; only the first is shown):

   ```text
   Claude Code (user): ~/.claude/settings.json
     BROKEN PreToolUse [^(Bash|PowerShell|Monitor|Read|Grep|LSP|Edit|MultiEdit|Write|NotebookEdit|WebFetch)$|^mcp__.*]  '~/.zn/hooks/zn-hook-claude-code.sh' PreToolUse
     BROKEN: its hook cannot start: its launcher script (~/.zn/hooks/zn-hook-claude-code.sh) is missing or was changed.
       Fix: run `zn hooks install claude-code` in your own terminal.

   0 OK, 0 stale, 6 broken.
   ```

   If every hook says `OK`, run `zn-gate check` as well. It also tests whether the agent's own settings stop the hooks. For example, when Claude Code has `disableAllHooks` set, `zn-gate check` says so and what to change (the list is in [What each NOT protected line means](check.md#what-each-not-protected-line-means)).

2. **Restart the agent.** An agent reads its hook settings when a session starts, and a session that is already running keeps the hooks it started with. Close it and start a new session. Codex needs one more step: open Codex and approve the hooks in `/hooks`, because until you do Codex does not run them (see [Codex asks you to trust the hooks again](editors/codex.md#codex-asks-you-to-trust-the-hooks-again)).

3. **Check that you installed them for the folder you work in.** A user install covers every project. An install with `--project` covers only the project folder where you ran it, and `check --hooks` lists project hooks only for the folder you run it from. Run it from the project that your agent opened. Run from another folder, it finds nothing:

   ```text
   zn hooks installed on this machine (nothing was run or changed):

     None found. To set zn up, run `npx -y zn-gate init` in your own terminal.
   ```

   If it says that from your project folder too, install the hooks again: `zn hooks install <agent>` for your user, or the same command with `--project` from the project folder. The settings file of each agent is in [Install and uninstall the hooks of one agent](examples/hooks-install-and-uninstall.md#2-or-install-them-for-one-project-only).

The steps for each agent are in [Install, verify and uninstall by agent](by-agent.md).

### Hooks block everything: "zn-gate changed since the hooks were installed"

The hook launcher keeps a fingerprint of zn-gate's hook runner and of every other zn-gate file the hook loads, and runs a file only while it matches, so after the files change your agent blocks its tool calls and prompts and shows the message "zn-gate changed since the hooks were installed". `zn-gate check` names the changed file. `npm update -g zn-gate` fixes the launchers by itself, but not when the update ran with `--ignore-scripts`, with bun, or with `sudo`. In your own terminal, without `sudo`, run `zn hooks install <agent>` again (for example `zn hooks install claude-code`), then start a new session. More in [check](check.md) and [upgrading](upgrading.md).

### npm says EACCES when init installs zn-gate

On macOS (Node.js from nodejs.org) and on Linux (Node.js from your distribution), npm often cannot write to its global folder, so `npm install -g zn-gate` fails with `EACCES`. `zn-gate init` says so and lists the agents left unprotected until zn-gate is installed. Do not use `sudo`. Give npm a folder in your home directory, in your own terminal:

```sh
mkdir -p ~/.npm-global && npm config set prefix ~/.npm-global
echo 'export PATH="$HOME/.npm-global/bin:$PATH"' >> ~/.zshrc
```

Use `~/.bashrc` instead of `~/.zshrc` if you use bash. Then open a new terminal and run the installs again: `npm install -g` for your agent (for example `npm install -g @openai/codex` or `npm install -g @google/gemini-cli`, if it failed too) and `npm install -g zn-gate`, then `npx -y zn-gate init` (or `zn hooks install <agent>`). An install that failed with `EACCES` did nothing, so it has to be run again. A Node.js version manager such as nvm also avoids the problem. This does not apply to Windows.

### init says there is no internet connection

If `zn-gate init` cannot reach the npm registry, it says "no internet connection: npm could not reach the registry" and what to do next, instead of a message about permissions. Check your connection (and any proxy or VPN), then run `npx -y zn-gate init` again. The npm install step gives up after about 30 seconds and never waits more than 3 minutes. On Windows it also stops npm itself, so nothing goes on installing in the background. A real permission error still gets the advice above.

**To see the technical detail of an error:** run the command again with `ZN_VERBOSE=1`, or set `DEBUG=zn` (also `zn*`, `zn:*`, `zn-gate` or `zn-gate:*`, alone or in a comma-separated list). Other `DEBUG` values, such as `DEBUG=*`, do not change what zn prints. The Node.js and Python packages follow the same rule.
