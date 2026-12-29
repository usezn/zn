<p align="center"><a href="https://usezn.com"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/brand/zn-hero-dark.svg"><img src="assets/brand/zn-hero-light.svg" alt="zn-gate, the local security layer for coding agents. Isometric drawing: a laptop with a coding agent sends requests to the zn gate, which stands in front of a file with a key, a terminal and a database. One request goes through, one is stopped at the gate, and a result with a key comes back through the gate with the key covered. Runs on your computer, no account, MIT license." width="100%"></picture></a></p>

<p align="center">zn-gate guards your secrets, your data and your systems while you use Claude Code, Codex CLI, Cursor, OpenCode, Antigravity or ZCode desktop app (plus Gemini CLI (experimental) and Copilot CLI (experimental)).<br/>It runs on your machine, needs no account, sends nothing by default and is MIT-licensed.</p>

<p align="center"><a href="https://github.com/usezn/zn/actions/workflows/ci.yml"><img src="https://github.com/usezn/zn/actions/workflows/ci.yml/badge.svg" alt="CI"/></a> <a href="https://www.npmjs.com/package/zn-gate"><img src="https://img.shields.io/npm/v/zn-gate?color=cb3837&logo=npm&logoColor=white" alt="npm version"/></a> <a href="https://pypi.org/project/zn-gate/"><img src="https://img.shields.io/pypi/v/zn-gate?color=3775a9&logo=pypi&logoColor=white" alt="PyPI version"/></a> <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"/></a></p>

<p align="center"><a href="https://usezn.com/docs/">Docs</a> · <a href="packages/zn-gate/README.md">npm package</a> · <a href="packages/zn-gate-py/README.md">Python package</a> · <a href="SECURITY.md">Security</a> · <a href="https://discord.com/invite/WngUHPsA9D">Discord</a></p>

## Install

Run this in your own terminal. You need Node.js 18 or later (22 LTS recommended; use the latest patch of a supported line, because 18 and 20 are end-of-life).

```bash
npx -y zn-gate init
```

It finds the coding agents on your machine, shows the setup for each one and runs a step only after you confirm it. It ends by testing the protection. When an AI agent or a script runs it, it only prints the steps.

On Windows PowerShell, if it says running scripts is disabled, use `npx.cmd` instead of `npx`.

<a id="check-that-it-works"></a>**Check that it works:** `npx -y zn-gate check` asks each agent's hook to read a `.env` file with a fake key, in a temporary folder. A line that starts with `OK` means that agent is protected. A line that says **NOT protected** says how to fix it ([what the output means](docs/check.md)).

**Undo it:** if you moved `.env` values into the vault, first run `npx -y zn-gate env unshadow .env --backup <name>` (`env shadow` prints the command). Then `npx -y zn-gate uninstall` lists what it found, asks before removing anything and does it in the safe order ([uninstall guide](docs/uninstall.md)). It does not edit `.env` files and only deletes the vault if you confirm it separately. Remove a global program last with `npm uninstall -g zn-gate`.

**Next: move your `.env` values into the encrypted vault.** The file keeps markers such as `__ZN_STRIPE_KEY__`. Your app then reads the values through `zn run`, which needs `npm install -g zn-gate`, and you [allow the program](docs/secrets.md#4-let-a-command-use-a-secret) once ([5-minute guide](docs/secrets.md)):

```bash
npx -y zn-gate unlock            # creates the vault the first time
npx -y zn-gate env shadow .env
```

Problems? Old Node.js on Ubuntu, Alpine Linux, no internet, npm `install-scripts` warnings: [install notes](docs/install-matrix.md). PowerShell "running scripts is disabled", npm `EACCES`, `npx: command not found`: [troubleshooting](docs/troubleshooting.md). New to all this? [First 5 minutes](docs/first-5-minutes.md).

<details>
<summary><strong>Other ways to install</strong>: one agent at a time, other editors, Python, MCP server, wrapping your MCP servers</summary>

**Claude Code plugin** (needs Git, Claude Code 2.1.295 or later and Node.js 20.19 or later; [plugin notes](plugins/zn-gate/README.md)). If you ran `zn hooks install claude-code` before, run `zn hooks uninstall claude-code` first. The plugin adds no MCP server. It does not cover Claude Code sessions in the cloud, Cowork or chat.

```bash
claude plugin marketplace add usezn/zn#plugin-v1.19.1
claude plugin install zn-gate@usezn
```

**Hooks for one agent** (`claude-code`, `codex`, `cursor`, `opencode`, `antigravity`, `copilot`, `gemini` or `zcode`): run it in your own terminal. In Codex, approve the new hooks with `/hooks` ([by agent](docs/by-agent.md)).

```bash
npm install -g zn-gate
zn hooks install codex
```

**MCP server only** (the agent calls it when it decides to, so it is not automatic protection): the way for Windsurf, Cline, Zed, JetBrains and Continue ([setup](https://usezn.com/docs/integrations/editors/), [config snippets](packages/zn-gate/README.md)). In Claude Code:

```bash
claude mcp add zn-gate -- npx -y zn-gate mcp
```

In Codex CLI:

```bash
codex mcp add zn-gate -- npx -y zn-gate mcp
```

**MCP servers you already use:** zn-gate can wrap them in its proxy ([rules](packages/zn-gate/README.md#wrap-the-mcp-servers-you-already-use), [shield guide](docs/shield.md)). Preview the change:

```bash
npx -y zn-gate init --dry-run
```

Wrap them (a backup is saved first):

```bash
npx -y zn-gate init --wrap-mcp
```

To undo the wrapping later, put back the saved MCP configs:

```bash
npx -y zn-gate init --revert
```

**Python, for agents you build yourself** (LangChain, CrewAI, LlamaIndex or plain tool calling): use a virtual environment; it installs no hooks ([Python package guide](packages/zn-gate-py/README.md), also pipx and uv). On Windows, use `.venv\Scripts\pip` in the second command.

```bash
python3 -m venv .venv
.venv/bin/pip install zn-gate
```

</details>

## How it works

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/how-it-works-dark.svg"><img alt="What happens when your agent wants to do something. Step 1: your agent asks to read a file, run a command or call a tool. Step 2: zn-gate checks it on your computer; nothing is sent by default. Step 3: what happens next; sometimes zn-gate asks you first. It goes ahead, for example npm test. Or it is blocked, for example reading a .env file with real keys. In what a tool returns, secrets are covered, so the model sees __ZN_STRIPE_KEY__. Covering secrets in tool results depends on your agent." src="docs/diagrams/how-it-works-light.svg" width="100%"></picture>

1. **Your agent wants to do something:** read a file, run a command or call a tool.
2. **zn-gate checks it on your computer,** before it happens, through the agent's hooks.
3. **It goes ahead, or it is blocked** and the agent is told why. In some cases zn-gate asks you first. When a tool returns a secret, it is covered before the model reads it, in the agents that allow that ([table below](#supported-agents)).

<a id="see-what-zn-gate-did"></a>See what it did in the last 7 days with `npx -y zn-gate report` (reads only local files; [what it shows](docs/report.md)). Run the built-in self-test with:

<!-- snippet-test -->
```bash
npx -y zn-gate test
```

The self-test is 51 curated vectors (26 attacks, 25 benign): a smoke test, not a detection rate. To see the redaction yourself, [send a fake key through zn-gate](docs/secrets.md#see-the-redaction-by-hand).

## What it protects you from

| Your agent is about to... | What zn-gate does | More |
|---|---|---|
| Read a `.env` file with real values, or a credential file | Blocks the read and tells the agent how to carry on with markers | [Why was this blocked?](docs/why-was-this-blocked.md) |
| Read a tool result that holds an API key, token or private key | Replaces the value before the model sees it, in the agents that allow it | [Secrets](docs/secrets.md) |
| Receive a secret you pasted into a prompt | Blocks the prompt, in the agents that allow it | [Compatibility](docs/compat.md) |
| Delete your home folder or write over a disk | Blocks the command (more rules can be turned on) | [Destructive commands](docs/destructive-commands.md) |
| Send personal data to a network address or MCP tool | Asks you, or blocks it where the agent cannot ask | [Network requests](docs/egress-check.md) |
| Follow instructions hidden in a web page or tool output | Checks output that goes through zn-gate (its tools, the `shield` proxy or the Python guards) | [Shield](docs/shield.md) |
| Use an MCP server whose tools changed | For wrapped servers, flags the changed tool; in `block` mode it cannot be called until you approve it | [Tool pins](docs/shield.md) |
| Trust a repository's skills, hooks or configs | `zn-gate scan` and `zn audit` report traps and leaked secrets | [Audit](docs/audit.md) |

## Supported agents

| Agent | Reads of secret files | Secrets in what tools return | Secret pasted in a prompt |
|---|---|---|---|
| Claude Code | Blocked | Replaced, every tool | Blocked |
| Codex CLI | Blocked | Result replaced by scrubbed text; Codex's own log keeps the original | Blocked |
| Cursor | Blocked | Replaced, MCP output only | Blocked |
| OpenCode (1.x; 2.x is not covered) | Blocked | Replaced, every tool | Blocked |
| Antigravity | Blocked | Not removed | Not blocked |
| ZCode desktop app | Blocked | Not removed; zn adds a notice | Blocked |
| Gemini CLI (experimental) | Blocked | Not removed | Not blocked |
| Copilot CLI (experimental) | Blocked | Replaced for read and shell tools; Copilot's own log keeps the original | Not blocked |

"Blocked" means through zn's hooks, once installed. Copilot CLI has not been tested on Windows. What happens when a hook fails or times out differs between agents, and so does what was tested: read [agent compatibility](docs/compat.md) and, per agent, [Antigravity](docs/editors/antigravity.md), [ZCode](docs/editors/zcode.md) and [Gemini CLI](docs/editors/gemini.md). Hermes Agent and the Cursor CLI are not covered yet.

<a id="what-each-piece-does"></a>

## Architecture

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/architecture-isometric-dark.svg"><img alt="zn-gate architecture. On your computer, coding agents (Claude Code, Codex CLI, Cursor, OpenCode, Antigravity, ZCode desktop app; experimental: Gemini CLI, Copilot CLI) send tool calls through zn-gate (hooks before and after each tool call, rules engine, scrubber, encrypted vault, decision log) to files, the shell and MCP servers, and the result comes back through zn-gate. Outside your computer: your agent's own model provider, which is the agent's connection and not zn's, and zn cloud, which is optional and off by default." src="docs/diagrams/architecture-isometric-light.svg" width="100%"></picture>

- **Hooks and plugin:** how zn-gate attaches to your agent. They run before and after tool calls, as far as each agent allows.
- <a id="scrubber-secrets-stay-out-of-the-models-context"></a>**Scrubber and vault:** secrets stay out of the model's context. It recognises AWS, OpenAI and Anthropic keys, GitHub tokens, JWTs, private keys, database URL passwords and personal data. Your values sit in a local encrypted vault; `zn run` gives one only to a command you approved ([secrets](docs/secrets.md)).
- <a id="galvanize-prompt-injection-detection"></a>**Galvanize, prompt-injection detection:** locally, a deterministic rules engine checks prompts, tool arguments, tool output and MCP tool descriptions. Optionally, the Galvanize 3.2 classifier in the cloud also checks the text you send to `analyze_prompt`, `zn-gate analyze` or Python `analyze()`; the hooks never call it for your prompts ([open weights](https://huggingface.co/usezn/Galvanize-3.2), [announcement](https://usezn.com/blog/galvanize-3-2/?utm_source=github&utm_medium=readme&utm_campaign=galvanize-3-2)). Running it locally is on the roadmap.
- **MCP server and `shield` proxy:** tools your agent can call, and a proxy that checks other MCP servers ([shield](docs/shield.md)).
- **Decision log:** a local record of what the hooks and the proxy blocked or hid ([decision log](docs/evidence-checkpoints.md)).
- <a id="scan-audit-what-your-agent-is-about-to-trust"></a>**Scan and audit:** `npx -y zn-gate scan <path>` looks for injection traps and leaked secrets in prompts, skills and configs; `scan --package <name>` checks an npm package before you add it ([CLI](docs/cli.md)). MCP servers can also be checked at [usezn.com/scan](https://usezn.com/scan/).

One tool call step by step: [architecture](docs/architecture.md). The npm package's only runtime dependency is `age-encryption` (with its `@noble`/`@scure` dependencies), bundled in the package; the Python package has none.

## What leaves your machine

**Nothing, by default.** Tool-call arguments and MCP tool descriptions are never sent. Data leaves only through things you turn on or run yourself:

- **Cloud check, only for text sent to `analyze_prompt`, `zn-gate analyze` or Python `analyze()`** (the hooks never call it for the prompts you type): it is on after `zn-gate connect`, or with `ZN_CLOUD=1` and `ZN_API_KEY`. Python's `analyze_cloud()` sends whenever you call it with a key. Detected secrets are removed first; personal data, and secrets zn-gate does not recognize, are sent as written.
- **Cloud check of tool output (Claude Code):** only after `zn-gate connect` and `{"hooks": {"cloudCheckToolOutput": true}}` in your own `~/.zn/config.json`. A capped sample of web, MCP and shell results.
- **`zn-gate connect` / `disconnect`:** the API key, to check or revoke it.
- **Usage counts:** only after `zn-gate stats share on`.
- **zn Team:** only on a machine you have joined to a team: audit metadata and, if accepted, a status report.
- **Network features you run yourself:** `scan --package`, the online package check, the installs `init` runs, and requests with a secret to hosts you allowed.

<a id="turn-on-the-optional-cloud-check"></a>The cloud check needs an account with a [paid plan](https://usezn.com/pricing/?utm_source=github&utm_medium=readme&utm_campaign=pricing). To turn it on, run `npx -y zn-gate connect` in your own terminal ([how it works](docs/connect.md)). `ZN_LOCAL_ONLY=true` overrides it. Exactly what each request holds: [local checks and API data](docs/local-checks-and-api-data.md). Version 1.4.0 and earlier sent more with `ZN_API_KEY` set ([CHANGELOG](CHANGELOG.md)).

## Limits

<a id="what-zn-gate-is-not"></a>

- **Not a sandbox.** zn-gate checks what its hooks, MCP wrappers and library calls can see. A program the agent starts can still do things the hooks cannot read: use your agent's own sandbox or permission prompts too ([threat model](docs/threat-model.md)).
- **Coverage depends on the agent.** `npx -y zn-gate check` shows what yours are covered for.
- **The local rules are signatures, not a semantic classifier.** They can flag ordinary code comments in source files (for wrapped MCP servers, `--shadow` logs without blocking), and they can miss loosely worded injection attempts and some [credential name styles](docs/secrets.md#see-the-redaction-by-hand).

## For teams

<a id="what-the-cloud-adds-for-teams"></a>The local checks run on your computer, for free, with no account. The optional cloud at [usezn.com](https://usezn.com) adds an evidence dashboard with the metadata of each cloud decision (90-day retention, CSV/JSONL export) and a larger detection model for prompts. zn Team, a paid plan, adds one signed secrets policy for your organization and an audit trail you can export (metadata only). `zn team join <token>` connects a machine: [zn Team](docs/team.md). The shared policy is tested and supported for Claude Code and Codex CLI. Cursor and OpenCode follow in a later release.

## Performance and accuracy

We only publish numbers we can reproduce, with the method next to them.

- **Local engine latency** (p50, with secret redaction): about 0.045 ms for a 200 B prompt, 0.3 ms for a 4 KB tool output, 3.8 ms for 64 KB. [Table, hardware, date and script](packages/zn-gate/README.md#performance-local-rules-engine-no-network). Starting the hook process takes longer than the check itself: [hook performance](docs/performance.md).
- **Detection rates** of the cloud classifier, on a multilingual set of 3,309 examples (long documents: 658 legitimate ones):

  | Model | Recall | False positives: short harmless texts | False positives: long documents, read in full | False positives: long documents, first 512 tokens |
  |---|---|---|---|---|
  | Galvanize 3.2 | 96.3% | 1.4% | 4.4% | 1.4% |
  | Galvanize 3.1 | 96.4% | 1.9% | 5.6% | 1.2% |

  The set was not used for training; it was used during model selection, so treat it as a development benchmark. These numbers are for the cloud classifier only: they do not measure the local rules engine and are not protection that zn-gate gives you offline (the local engine has no detection rate, only the self-test and latency above). It is one layer of defense, not a guarantee. Method, and where Galvanize 3.2 does worse than Galvanize 3.1, are in the [announcement](https://usezn.com/blog/galvanize-3-2/?utm_source=github&utm_medium=readme&utm_campaign=galvanize-3-2). The earlier models, Galvanize 3.1, Galvanize 3 and Galvanize 2, have open weights and their own results on their model cards ([Galvanize 3.1](https://huggingface.co/usezn/Galvanize-3.1), [Galvanize 3](https://huggingface.co/usezn/Galvanize-3), [Galvanize 2](https://huggingface.co/usezn/Galvanize-2)).

## GitHub Action

<details>
<summary><strong>GitHub Action and pre-commit</strong>: scan prompts and audit agent configs in CI or before each commit</summary>

The Action runs on the runner only and sends nothing. `scan` looks for injection traps and leaked secrets; `audit` reviews what your agents are configured to trust. Run it on `pull_request`, never on `pull_request_target`. The example runs both as steps of one job. Full workflows (with checkout and the SARIF upload), all inputs, outputs, permissions and safety notes: [GitHub Action guide](docs/github-action.md).

```yaml
      - name: Scan AI agent prompts and tools
        # Pin the action to a full commit SHA; the comment names the release.
        uses: usezn/zn@e338ce4e7ea18a39a218dd46253f638f3d20b4c9 # v1.19.1
        with:
          version: '1.19.1'
          package-sha256: '2aca039fdec4a5e85ece81aab5facc7ed18dcaa75aa1fe725da580b781a12730'
          path: '.'
          fail-on-threat: 'true'
          format: 'github'
      - name: Audit agent configs
        id: zn
        # Pin to the full commit SHA of an Action release v1.10.0 or later.
        # The zn-gate package version is set by version below.
        uses: usezn/zn@e338ce4e7ea18a39a218dd46253f638f3d20b4c9 # v1.19.1
        with:
          version: '1.19.1'
          mode: 'both'
          format: 'sarif'
          severity-threshold: 'medium'   # stricter than the default (high)
```

The release version the Action installs by default:

| Input | Default | Description |
|---|---|---|
| `version` | `1.19.1` | Exact `zn-gate` version to install. Ranges and `latest` are refused. `audit` needs 1.6.0 or later. |

### pre-commit

Run both checks before each commit with the [pre-commit](https://pre-commit.com) framework (needs Node.js 18 or later; ids `zn-gate-scan` and `zn-audit`). The hooks file ships from release 1.14.0, so `rev` must be a release tag of 1.14.0 or later: earlier tags have no `.pre-commit-hooks.yaml` and pre-commit fails with `InvalidManifestError`. Add `repos: [{repo: https://github.com/usezn/zn, rev: v1.19.1, hooks: [{id: zn-gate-scan}, {id: zn-audit}]}]` to `.pre-commit-config.yaml`. Each tag's hooks run the exact zn-gate version of that tag (`npx --yes zn-gate@1.19.1 ...`), so the `rev` you pin decides which version runs on every commit. The scan hook reads the whole repository, so a file of 2 MiB or more makes it exit 3; to accept skipped files, add `args: [--allow-partial]` to the `zn-gate-scan` hook.

</details>

## Configuration

No setting is required. Environment variables (`ZN_CLOUD`, `ZN_API_KEY`, `ZN_LOCAL_ONLY`, `ZN_HOME` and more): [CLI reference](docs/cli.md). Your own rules go in `.znrules` or `zn.config.json` ([example](packages/zn-gate/README.md#custom-rules-znrules-or-znconfigjson)). Also: [signed instruction files](docs/signed-instruction-files.md), the [decision log](docs/evidence-checkpoints.md) (`npx -y zn-gate evidence --verify`) and [the files zn-gate keeps](docs/files-and-folders.md), in `~/.zn`. If you set `ZN_HOME`, your agents still use the vault in `~/.zn`: run `zn unlock` and `zn secret set` for them in a terminal without `ZN_HOME`.

## Documentation

<a id="contents"></a>

- **Start:** [first 5 minutes](docs/first-5-minutes.md) · [by agent](docs/by-agent.md) · [check](docs/check.md) · [install notes](docs/install-matrix.md) · [troubleshooting](docs/troubleshooting.md) · [uninstall](docs/uninstall.md) · [glossary](docs/glossary.md)
- **Use:** [secrets](docs/secrets.md) · [shield](docs/shield.md) · [reach](docs/reach.md) (what your agents can reach) · [report](docs/report.md) · [connect](docs/connect.md) · [team](docs/team.md) · [GitHub Action](docs/github-action.md)
- **Reference:** [CLI](docs/cli.md) · [compatibility](docs/compat.md) · [threat model](docs/threat-model.md) · [API quickstart](docs/api-quickstart.md) · [verify a release](docs/verify-release.md) · [Rust core](docs/rust-core.md) (legacy, not released) · [all pages](docs/README.md)

<a id="examples"></a>Runnable examples for Python, Node.js, agent frameworks, Promptfoo and GitHub Actions: [`examples/`](examples/README.md).

## FAQ

- **Do I need an account or API key?** No. Only the optional cloud needs one, with a paid plan.
- **Does it slow my agent down?** A little: [measured times](docs/performance.md).
- **Will it block legitimate content?** Sometimes. `init --shadow` or `shield --shadow` log without blocking ([shield](docs/shield.md)).
- **Can it remove keys from tool output?** Yes, in the agents [that allow it](#supported-agents).
- **How do I remove it?** `npx -y zn-gate uninstall`. If you ran `env shadow`, [put your `.env` values back](docs/uninstall.md) first. More questions: [FAQ](docs/faq.md).

## Community and support

Questions and ideas: [Discussions](https://github.com/usezn/zn/discussions). Bugs and concrete requests: [Issues](https://github.com/usezn/zn/issues), after [troubleshooting](docs/troubleshooting.md) and [before you ask for help](docs/examples/doctor-before-asking-for-help.md). Security vulnerabilities do not go in either: see [Security](#security).

## Contributing

Issues and pull requests are welcome: [CONTRIBUTING.md](CONTRIBUTING.md), [where to start](CONTRIBUTING.md#where-to-start) and [worked examples](docs/examples/README.md).

## Security

Report vulnerabilities privately with [GitHub private vulnerability reporting](https://github.com/usezn/zn/security/advisories/new) or by email to [security@usezn.com](mailto:security@usezn.com). Policy and safe harbor: [SECURITY.md](SECURITY.md). Hall of Fame: [usezn.com/security](https://usezn.com/security/). Releases from the release workflow (after 1.5.0-beta.1) are signed and carry build provenance: [verify a download](docs/verify-release.md).

## License

MIT. Copyright (c) 2026 usezn ([usezn.com](https://usezn.com)). The [Galvanize 3.2](https://huggingface.co/usezn/Galvanize-3.2), [Galvanize 3.1](https://huggingface.co/usezn/Galvanize-3.1), [Galvanize 3](https://huggingface.co/usezn/Galvanize-3), [Galvanize 2](https://huggingface.co/usezn/Galvanize-2) and [Galvanize-60M](https://huggingface.co/usezn/Galvanize-60M) weights are Apache-2.0. The [zn-prompt-injection-bench](https://huggingface.co/datasets/usezn/zn-prompt-injection-bench) dataset is CC-BY-4.0. The npm package bundles third-party code listed in [THIRD_PARTY_NOTICES.md](packages/zn-gate/THIRD_PARTY_NOTICES.md).
