# Signed instruction and memory files

Agents read some files as standing instructions: `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, the Claude Code memory files and a few others. Anyone who can change one of them can change how the agent behaves, and the change is easy to miss.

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
{"hooks": {"instructionSignatures": true, "instructionSignatureKey": "/home/you/keys/cosign.pub"}}
```

### Settings

| Key | Values and effect |
| --- | --- |
| `instructionSignatures` | `true` or `"warn"` turns the check on. Absent, `false` or `"off"` (in any letter case) leaves it off. Any other value also turns the check on, and zn adds a warning that the setting is not valid, so a setting it cannot read never switches the check off. |
| `instructionSignatureKey` | Absolute path to a cosign public key file that exists. It verifies `<file>.sig` signatures, and Sigstore bundles when no identity is set. A relative path, or a path to a file that does not exist, is not used. |
| `instructionSignatureIdentity` | Signer identity (an email address or a URI) for keyless verification of Sigstore bundles. It needs `instructionSignatureIssuer` as well. |
| `instructionSignatureIssuer` | The OpenID Connect issuer URL that matches the identity. |
| `instructionSignatureOffline` | `true` tells cosign not to check the public transparency log (cosign's `--insecure-ignore-tlog=true`). |

A key, identity or issuer that is not a non-empty string under 4096 characters is reported as an invalid setting.

## Signatures

A signature sits next to the file it covers:

| File next to the instruction file | How zn verifies it |
| --- | --- |
| `<file>.sig` (a detached signature) | Needs `instructionSignatureKey`. Identity and issuer are not used for this form. |
| `<file>.sigstore.json` or `<file>.bundle` (a Sigstore bundle) | Uses `instructionSignatureKey` when it is set, otherwise `instructionSignatureIdentity` and `instructionSignatureIssuer` together. |

If a file has both a bundle and a `.sig`, zn checks the bundle only. The `.sigstore.json` name is looked for before `.bundle`.

zn does not verify signatures itself, and it adds no dependency. It runs `cosign verify-blob` when it finds `cosign` on your `PATH`. Only absolute folders on `PATH` are searched, so a `cosign` in the project folder is never run. A signature is accepted when cosign exits with status 0. Any other result counts as "does not verify", including a cosign that cannot be started or that runs past the time limit. What counts as a valid signature is decided by cosign. Create signatures with cosign; zn does not sign files.

Without cosign, a file that has a signature is reported as not verified. It is never reported as fine.

## What you see

Each problem is one line that starts with `zn:`. The file's name is shown as `CLAUDE.md`, `AGENTS.md` and so on, and as `memory/<name>.md` for the Claude Code memory folder.

| Situation | Message (after the file name) |
| --- | --- |
| Signature does not verify | `is not verified: its signature does not verify.` |
| Signature present, no cosign on `PATH` | `is not verified: it has a signature but zn found no cosign on PATH to verify it, so it is not verified.` |
| Signature present, no key or identity for it in the settings | `is not verified: it has a signature but no public key or signer identity is set in the zn config, so it is not verified.` |
| Signature present, file could not be read for verification (for example, a path that is not absolute) | `is not verified: it has a signature but the file could not be read for verification, so it is not verified.` |
| No signature, and the content changed since zn last looked | `changed since zn last checked it and has no signature.` |

A file that verifies gives no message.

Where the messages go:

- **Session start:** the messages are added to the context the agent gets at the start of a session, and shown to you. Up to five are shown.
- **Claude Code, when an instruction file is loaded:** the message is written to the decision log, `~/.zn/evidence.jsonl`, as a notice. It is not printed, and it is written once per session and file content.
- **A write to an instruction file:** when the check is on, the question zn asks before the write gets one more sentence: "Signed instruction files are on: this change leaves the file without a valid signature until you sign it again." Strict mode still refuses the write, with its own message.

## First time and changes

The first time zn sees a file, it only records the file. Nothing is reported for an unsigned file it has never seen before.

After that, zn records a fingerprint of the path and of the content (the first 16 hex characters of a SHA-256 hash) for every file it checks. If an unsigned file's content is different from the content last recorded for that path, zn reports the change. If the content is the same, nothing is reported.

The fingerprints are kept in `~/.zn/state/instruction-signatures.json`, the last 500 of them. The file is written only while the check is on.

Limits of this:

- If you delete a signature and leave the file's content unchanged, zn does not report it. The content is the same as the recorded content, so there is no change to report.
- A file that verifies also updates its recorded content, so the next unsigned change after a verified version is reported.

## Limits

- **At most 64 files** are checked for each run. Files past that point are not checked.
- **Files larger than 1 MiB are skipped without a message.**
- **Time limits:** each verification may take up to 5 seconds, and all verifications in one run share a budget of 12 seconds. Files that do not fit in the budget are reported in one message, "not verified: the check ran out of time", and their recorded content is left as it was, so the next run checks them again.
- **Only the files listed above** are checked. Files with other names, and files in other folders, are not.
- The check **warns only**. It does not stop an agent from reading or changing a file, and it does not undo a change.
- zn trusts the verifier you have installed. The result is only as strong as cosign's verification and the key or identity you set.

## Related

- [Hooks](cli.md#hooks): the hooks that run the check.
- [Threat model](threat-model.md): what zn-gate protects against, and what it does not.
- [Configuration](../README.md#configuration): the other settings in `~/.zn/config.json`.
