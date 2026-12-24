# Signed instruction files

Agents read some files as standing instructions: `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, the Claude Code memory files and a few others. Anyone who can change one of them can change how the agent behaves, and the change can go unnoticed.

zn-gate can check these files. For each one it looks for a signature next to the file, verifies it with [cosign](https://docs.sigstore.dev/cosign/overview/), and warns you when the file has a signature that does not verify, a signature zn cannot verify, or a change with no signature.

The check is **off by default**, **opt-in** in `~/.zn/config.json`, and **warn only**: it never blocks an agent from reading a file or writing one. It is part of the Node.js package (`zn-gate` on npm).

## What is checked

When the check is on, zn looks at these files for the session's folder and for your user account:

| Where | Files |
| --- | --- |
| The session folder | `MEMORY.md`, `SOUL.md`, `AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md`, `GEMINI.md`, `.cursorrules`, `.windsurfrules`, `.claude/CLAUDE.md` and `.github/copilot-instructions.md` |
| The Claude Code memory folder of the session folder (`~/.claude/projects/<folder>/memory/`) | Files directly in that folder whose names are plain Markdown names (letters, digits, `.`, `_` and `-`, ending in `.md`). Subfolders are not read. |
| Your user account | `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md` and `~/.gemini/GEMINI.md` |

The list of names comes from the instruction file list zn already uses for its other checks. Files that are not in these places are not checked.

## Turn it on

Add a `hooks` object to `~/.zn/config.json`. The smallest setting that checks signatures with a public key is:

```json
{"hooks": {"instructionSignatures": true, "instructionSignatureKey": "/path/to/cosign.pub"}}
```

Use the full path of your own public key: a path that starts with `~` is not expanded, so it is not used.

### Settings

| Key | Values and effect |
| --- | --- |
| `instructionSignatures` | `true` or `"warn"` turns the check on. Absent, `null`, `false` or `"off"` (in any letter case) leaves it off, as long as the config file, if there is one, can be used. Any other value also turns the check on, and zn adds a warning that the setting is not valid, so a setting it cannot read never switches the check off. A config file that exists but cannot be used also turns the check on, with default settings and a warning. |
| `instructionSignatureKey` | Absolute path to a cosign public key file that exists. It verifies `<file>.sig` signatures, and Sigstore bundles when no identity is set. A relative path, or a path to a file that does not exist, is not used. |
| `instructionSignatureIdentity` | Signer identity (an email address or a URI) for keyless verification of Sigstore bundles. It needs `instructionSignatureIssuer` as well. |
| `instructionSignatureIssuer` | The OpenID Connect issuer URL that matches the identity. |
| `instructionSignatureCosign` | Absolute path to the `cosign` program to run. Use it for a `cosign` that is not in a system folder, for example one in `~/go/bin` or in a Homebrew folder your account owns. When it is set, `PATH` is not searched. The program is still not run when it sits inside the project or session folder or the folder of the checked file (also through a link), or in a world-writable folder. |
| `instructionSignatureOffline` | `true` tells cosign not to check the public transparency log (cosign's `--insecure-ignore-tlog=true`). |

A key, identity, issuer or cosign path that is not a non-empty string under 4096 characters is reported as an invalid setting.

A missing `~/.zn/config.json`, or a valid one where `instructionSignatures` is absent, `null`, `false` or `"off"`, leaves the check off. Only a config that exists but cannot be used forces the check on. If the file exists but zn cannot use it (it cannot be read, it is not valid JSON, it is not a JSON object, or its `hooks` setting is not an object), the check turns **on** with its default settings and zn adds a warning, so a damaged config never switches the check off. A leading UTF-8 byte order mark (BOM) in the file is accepted.

These behaviours apply from the release that ships this change. Earlier releases treated an unusable config as off.

## Signatures

A signature sits next to the file it covers:

| File next to the instruction file | How zn verifies it |
| --- | --- |
| `<file>.sig` (a detached signature) | Needs `instructionSignatureKey`. Identity and issuer are not used for this form. |
| `<file>.sigstore.json` or `<file>.bundle` (a Sigstore bundle) | Uses `instructionSignatureKey` when it is set, otherwise `instructionSignatureIdentity` and `instructionSignatureIssuer` together. |

If a file has both a bundle and a `.sig`, zn checks the bundle only. The `.sigstore.json` name is looked for before `.bundle`.

zn does not verify signatures itself, and it adds no dependency. It runs `cosign verify-blob`, but only a `cosign` from a trusted location:

- **A system folder on your `PATH`**: `/usr/bin`, `/bin`, `/usr/local/bin`, `/opt/homebrew/bin` and `/home/linuxbrew/.linuxbrew/bin`; on Windows, the `cosign`, `Sigstore` and `Sigstore\cosign` folders under Program Files (named by the `ProgramFiles`, `ProgramW6432` and `ProgramFiles(x86)` environment variables). Other folders on `PATH`, and relative folders, are not searched. A `cosign` in one of these folders that your own account can change, or that sits under a folder it can change (for example a Homebrew install in a folder you own), is skipped too, because an agent running as you could replace it. When that is the only cosign found, the message names its path (see the table below), so you can name the one you trust in `instructionSignatureCosign`.
- **The path in `instructionSignatureCosign`**. A `cosign` in a user folder, such as `~/go/bin`, is only run when you name it there. When this setting is set, `PATH` is not searched.

Either way, a `cosign` inside the project or session folder, a subfolder of it, or the folder of the checked file is never run, also when it is reached through a link or when a link there points to a program elsewhere, and on Linux and macOS neither is one in a world-writable folder. A folder that is the file system root, your account's home folder or a folder above the home folder does not count as a project folder for this rule, so a `cosign` named in `instructionSignatureCosign` under your home folder can still be run when a session starts there. A signature is accepted when cosign exits with status 0. Any other result counts as "does not verify", including a cosign that cannot be started or that runs past the time limit. What counts as a valid signature is decided by cosign. Create signatures with cosign; zn does not sign files.

Without cosign, a file that has a signature is reported as not verified. It is never reported as fine.

## What you see

Each problem is one line that starts with `zn:`. The file's name is shown as `CLAUDE.md`, `AGENTS.md` and so on, and as `memory/<name>.md` for the Claude Code memory folder.

| Situation | Message (after the file name) |
| --- | --- |
| Signature does not verify | `is not verified: its signature does not verify.` |
| Signature present, no cosign in a trusted location | `is not verified: it has a signature but cosign was not found in a trusted location (a system folder such as /usr/local/bin, or the path in instructionSignatureCosign), so it is not verified.` |
| Signature present, a `cosign` on PATH was skipped because your account can replace it | `has a signature, but it was not checked: the cosign at <path> was not used because this account can replace it. To check it, set instructionSignatureCosign in the zn config to the path of a cosign you trust.` The path is the one on PATH (for example `/opt/homebrew/bin/cosign`). Only the first skipped path is named. |
| Signature present, no key or identity for it in the settings | `is not verified: it has a signature but no public key or signer identity is set in the zn config, so it is not verified.` |
| Signature present, file could not be read for verification (for example, a path that is not absolute, or a file your account has no permission to read) | `is not verified: it has a signature but the file could not be read for verification, so it is not verified.` |
| No signature, and the content changed since zn last looked | `changed since zn last checked it and has no signature.` |
| The config file exists but cannot be used | `zn: the zn config file (~/.zn/config.json) exists but cannot be used (<reason>), so the signed instruction files check runs with its default settings and signatures may not be verified.` The reason is one of `it could not be read`, `it is not valid JSON`, `it is not a JSON object` or `its "hooks" setting is not an object`. |
| File over 1 MiB | `is not verified: it is larger than 1 MiB, so zn did not check it and it is not verified.` |
| More than 64 instruction files | `zn: zn checks at most 64 instruction files per run and there are more here, so the rest are not verified.` |
| The record of seen files could not be read | `zn: the record zn keeps of the instruction files it has seen could not be read, so a change to those files since the last check may not be noticed.` |
| The record of seen files could not be saved | `zn: the record zn keeps of the instruction files it has seen could not be saved, so a change to those files may not be noticed in a later session.` |

A file that verifies gives no message.

Where the messages go:

- **Session start:** the messages are added to the context the agent gets at the start of a session, and shown to you. Up to five are shown, then a line counts the rest (for example, "zn: 2 more warnings not shown.").
- **Claude Code, when an instruction file is loaded:** the message is written to the decision log, `~/.zn/evidence.jsonl`, as a notice. It is not printed, and it is written once per session and file content. Up to three messages are shown for a file, then a line counts the rest. Files over 1 MiB, and files loaded with a relative path, are reported here too: a relative path gets "zn: an instruction file was loaded with a path zn cannot resolve (it is not absolute), so it is not verified."
- **A write to an instruction file:** when the check is on, the question zn asks before the write gets one more sentence: "Signed instruction files are on: this change leaves the file without a valid signature until you sign it again." Strict mode still refuses the write, with its own message.

## First time and changes

The first time zn sees a file, it only records the file. Nothing is reported for an unsigned file it has never seen before.

After that, zn records a fingerprint of the path and of the content (the first 16 hex characters of a SHA-256 hash) for every file that verifies or has no signature. If an unsigned file's content is different from the content last recorded for that path, zn reports the change. If the content is the same, nothing is reported.

The fingerprints are kept in `~/.zn/state/instruction-signatures.json` of your account, the last 500 of them, and never in the folder `ZN_HOME` points to. For the same reason, the signed-instruction settings in `config.json` are read only from `~/.zn/config.json` of your account: unlike the other hook settings, a `config.json` in the folder `ZN_HOME` points to is not read for them, because a project could use it to set the public key. The file is written only while the check is on. If the record cannot be read (for example, it is corrupt or not a list) or cannot be saved, zn reports it with the messages above instead of silently starting over, because without the record a change could go unnoticed.

Limits of this:

- If you delete the signature of a file that verified and leave the content unchanged, zn does not report it. The content is the same as the recorded content, so there is no change to report.
- A file whose signature was not verified does not update its recorded content. If you delete that signature, zn reports the file once, unless its content is the content recorded before.
- A file that verifies also updates its recorded content, so the next unsigned change after a verified version is reported.

## Limits

- **At most 64 files** are checked for each run. Your user-level files are checked first, and reaching the limit is reported.
- **Files over 1 MiB** are reported as not verified.
- **Time limits:** each verification may take up to 5 seconds, and a cosign that ignores the request to stop is killed at that limit; and all verifications in one run share a budget of 12 seconds. Files that do not fit in the budget are reported in one message, "not verified: the check ran out of time", and their recorded content is left as it was, so the next run checks them again.
- **Only the files listed above** are checked. Files with other names, and files in other folders, are not.
- The check **warns only**. It does not stop an agent from reading or changing a file, and it does not undo a change.
- **cosign runs with a reduced environment:** `PATH`, your account's home folder, the temporary folder, and the proxy and certificate variables. Variables that start with `SIGSTORE_`, `COSIGN_` or `TUF_` are not passed on.
- zn trusts the verifier you have installed. The result is only as strong as cosign's verification and the key or identity you set.

## Related

- [Hooks](cli.md#hooks): the hooks that run the check.
- [Threat model](threat-model.md): what zn-gate protects against, and what it does not.
- [Configuration](../README.md#configuration): the other settings in `~/.zn/config.json`.
