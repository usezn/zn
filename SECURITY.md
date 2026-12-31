# Security Policy

## Supported Versions

Security fixes are released for the latest minor version of `zn-gate` (npm and PyPI).
Upgrade to it to receive them.

| Version  | Supported          |
| -------- | ------------------ |
| 1.19.x   | :white_check_mark: |
| < 1.19.0 | :x:                |

Prereleases (`-alpha`, `-beta`, `-rc`) are not supported once the final release is out.

To install zn-gate, run `npx -y zn-gate init` in your own terminal ([Install](README.md#install)). To update it, see [Upgrading zn-gate](docs/upgrading.md). To remove it, run `npx -y zn-gate uninstall` ([removal guide](docs/uninstall.md)).

This policy is only for security vulnerabilities. For a question, use [Discussions](https://github.com/usezn/zn/discussions); for a bug you can reproduce, open an [issue](https://github.com/usezn/zn/issues) ([Community and support](README.md#community-and-support)).

Releases ship weekly; out-of-cycle releases only for high or critical vulnerabilities or a broken install.

---

## Reporting a Vulnerability

We take the security of zn, the MCP Gateway, and our client SDKs seriously. If you have discovered a security vulnerability, please report it to us privately. Do not open a public issue or pull request.

* **Preferred: GitHub private vulnerability reporting.** Open the [Security tab](https://github.com/usezn/zn/security) of this repository and click **Report a vulnerability** ([direct link](https://github.com/usezn/zn/security/advisories/new)). The report stays private between you and the maintainers, and we can work on the fix and the advisory with you there.
* **Alternative: email** [security@usezn.com](mailto:security@usezn.com), for example if you do not have a GitHub account or the issue affects the usezn.com platform rather than this repository.

Please include detailed reproduction steps, proof-of-concept payloads or scripts, and affected versions, components or commits. Testing against local Docker containers or isolated test accounts is strongly encouraged.

Do not paste secrets into a report. Leave out your `.env` files, the vault files in `~/.zn/vault/` (`secrets.age`, the per-project `<32 hex characters>.age` files and, on a computer with no system keychain, `identity.age`), the session key `~/.zn/run/session.key`, and credential files such as `~/.aws/credentials`, `~/.netrc` and `~/.kube/config`. The output of `zn-gate check --json` has no secret values and is safe to include. The full list of files zn-gate keeps is in [Files and folders](docs/files-and-folders.md).

### What we accept

We accept a report when it shows, with steps that we can repeat, what an attacker gains that they did not have before.

We close these without a reply:

* Reports with no working proof, or that only describe a theory or a best practice.
* Reports that need the attacker to already have the victim's session, account or device, unless the report shows that a protection we document does not hold in that case.
* Behavior that our documentation describes, or that it does not promise to prevent, with no impact shown.

A secret format or an attack wording that zn does not recognize yet is a detection improvement. We fix it and note it in the changelog, with no advisory and no Hall of Fame entry, unless it defeats a documented protection with Medium or higher impact.

You may use AI tools, but you must have repeated the result yourself. Severity is ours to decide. Follow-up messages with no new evidence do not change the result or the order. We assess reports that meet these rules within 48 hours.

These rules apply to reports received from the day they were published here. Entries and results from before that day stay.

### Reporting a hook bypass

A hook bypass is a tool call that zn-gate should have stopped, or a secret it should have hidden, but did not. Report it privately, the same way as any other vulnerability (see above). A secret format or an attack wording that zn does not recognize yet is handled as a detection improvement, as described in [What we accept](#what-we-accept). To let us reproduce it quickly, include:

* The agent you used and its version.
* The zn-gate version, from `zn-gate version`, and how you installed it (npm, PyPI or a plugin).
* The exact tool call that got through: the tool name and its arguments, or the command line. Replace every secret value, token and personal path with a made-up placeholder first. Do not send real secrets.
* The output of `zn-gate check --json`, which shows which agents are protected and holds no secret values (your home folder is shown as `~`).
* The output of `zn-gate why`, if zn-gate blocked a related call. It explains the last block in your local decision log, and the preview it prints already has secrets removed.
* What you expected to happen and what happened instead.

Read each output before you send it. These commands only read local files and send nothing over the network.

### For reporters

Before you paste zn output into a report, read it once and mask what you would not post in public. zn already removes the secret values it recognises from the lines it keeps: the preview of an evidence record (`zn evidence`), the output of `zn why` and the `evidence:` line of a `zn audit` finding. It cannot recognise every secret, though: a password written in a sentence, for example, has no format zn can match ([limits of `zn audit`](docs/audit.md#limitations)). The output can also name things that are not secrets but that you may not want to share, such as the full path of a file in a block message, which holds your user name, or the names of your projects and MCP servers. Replace each such value with a placeholder such as `<token>` or `<path>`, say in the report that you masked it, and keep the rest as it is. If a real secret does appear in zn output, tell us in the report and rotate that secret.

### What to expect

The project has a single maintainer today (see [MAINTAINERS.md](MAINTAINERS.md)). These are targets, for both channels:

| Step | Target |
| --- | --- |
| Initial assessment: validity and severity (CVSS), for reports that meet the rules under [What we accept](#what-we-accept) | within 48 hours |
| Fix released, critical or high severity | within 30 days |
| Fix released, medium or low severity | within 90 days |

For accepted reports, we keep you updated at least every 14 days until the issue is resolved, and tell you if a target will be missed and why.

### Out of scope

These reports are not accepted as vulnerabilities (see also [What we accept](#what-we-accept)):

* Denial of Service (DoS/DDoS) attacks
* Social engineering or phishing targeting zn personnel
* Third-party services hosting our assets (for example AWS, Cloudflare)
* Automated scanner spam without actionable proof-of-concept
* Missing hardening headers or best practices without a demonstrable security impact
* Findings that require physical access or a compromised end-user device
* A hook launcher that cannot undo a library the dynamic loader already put into the shell (`LD_PRELOAD` and similar), or a shell that the loader ends before the launcher runs: the launcher refuses to run the hook when it sees these variables, and the remaining limit is described in the threat model
* Unverified reports (no reproduced steps and no observed result)

### If you find a malicious package in our dependencies

If you find a malicious package in zn-gate's dependency tree, report it through one of the channels above, the same way as a vulnerability. Give the package name and version, how zn-gate pulls it in, and what the code does. Do not open a public issue or pull request about it.

---

## Coordinated Disclosure

1. **Private triage.** We confirm the issue, assess its severity and affected versions, and open a draft GitHub Security Advisory (or use the one you opened through private vulnerability reporting). You are invited to it.
2. **CVE.** For an issue in a released package, we request a CVE through GitHub from the advisory.
3. **Fix.** For a reported issue, the fix is developed and reviewed privately (for example in the advisory's temporary private fork), with tests that reproduce the issue. For an issue we find ourselves, the fix may go through public pull requests: a critical or high severity fix ships in a patch release as soon as it is ready, with only the fixes it needs, from a `release/X.Y.Z` branch; a medium or low severity fix ships in the next weekly release with its advisory (see the [release schedule](GOVERNANCE.md#release-schedule)).
4. **Release.** The fixed version is published to npm and PyPI by the [`Release` workflow](.github/workflows/release.yml), with signatures and provenance. A fix for a critical or high severity issue ships in a patch release as soon as it is ready; a fix for a medium or low severity issue ships in the next weekly release ([release schedule](GOVERNANCE.md#release-schedule)).
5. **Disclosure.** We publish the advisory, the release notes and the changelog entry together: affected versions, impact, what to do, and credit to the reporter (unless you prefer to stay anonymous). Advisories describe the class of problem, not step-by-step exploitation.

We ask you to keep the details private until the advisory is published, and we aim to publish within 90 days of your report. If a fix needs longer, we agree a date with you; if the issue is being exploited, we may publish earlier with mitigations.

Example: [GHSA-rf3f-ppm5-3xrx](https://github.com/usezn/zn/security/advisories/GHSA-rf3f-ppm5-3xrx) (`zn run` on Windows) was found in an internal review. The fixes were merged through pull requests, cherry-picked onto a `release/1.5.1` branch made from `main`, published as 1.5.1 through the release workflow, and disclosed with the advisory and the release notes on the same day.

---

## Verifying Releases

Starting with the first release after 1.5.0-beta.1, the npm and PyPI packages are built and published by the [`Release` workflow](.github/workflows/release.yml) with trusted publishing; no long-lived publish tokens are used. From 1.14.1 on, npm versions go through npm staged publishing: the workflow stages the package and it becomes public only after a maintainer approves it with two-factor authentication. The npm package declares its content as dual-use (`contentPolicy` in `package.json`) and explains it in a `DISCLOSURE` file at the root of the package. 1.5.0-beta.1 and earlier versions were published by hand and have no signatures, attestations or provenance. Each GitHub Release from the workflow includes `SHA256SUMS` and Sigstore bundles, every file has a GitHub build provenance attestation (SLSA Build Level 3 from 1.12.0 on: built and signed by the reusable `build-release.yml` workflow), and npm and PyPI show provenance for each version. Step-by-step checks: [docs/verify-release.md](docs/verify-release.md).

---

## Safe Harbor

We consider security research conducted in accordance with this policy to be authorized. If you make a good-faith effort to avoid privacy violations, data destruction, and service interruption, we commit to:
* Not pursuing legal action against you.
* For an accepted report, working with you transparently to understand and validate the issue.
* Crediting you in the advisory when your report leads to one (unless you prefer anonymity).

This holds whether or not we accept your report.

---

## Security Hall of Fame

We gratefully acknowledge independent security researchers who have helped protect the zn ecosystem through coordinated, responsible disclosure:

| Date | Identifier | Summary | Researcher |
| :--- | :--- | :--- | :--- |
| **2026-09-07** | [SEC-2026-01](docs/advisories/SEC-2026-01.md) | Control-plane authorization gap on policy and consensus handlers | **[WinstonRedGuard (github.com/WRG-11)](https://github.com/WRG-11)** |
| **2026-09-30** | [SEC-2026-02](docs/advisories/SEC-2026-02.md) | Insufficient session and token revocation on password reset (CWE-613) | **[Ganesh RK](https://www.linkedin.com/in/ganesh-rk-6b827828a/)** |
| **2026-10** | [SEC-2026-03](https://usezn.com/security/) | Incomplete session revocation on password change (CWE-613 follow-up) | **[Akshay Gore](https://www.linkedin.com/in/akshay-gore-512737345/)** |
| **2026-10** | [SEC-2026-04](https://usezn.com/security/) | Session termination flow hardening (logout redirects & error handling) | **Sudarshan Dhanvai** |
| **2026-12** | [SEC-2026-42](https://usezn.com/security/) | Hosted MCP server: analysis did not apply the full detection path | **[Harisaran S](https://www.linkedin.com/in/harisaran-s-a08a1b333/)** |

**Who is listed.** A report received on or after 18 December 2026 is listed here when it meets all of these conditions:

* It is valid and in scope (see [Out of scope](#out-of-scope)).
* It shows a security impact we can reproduce: on confidentiality, integrity or availability, or a security control of zn that does not work as its documentation says.
* Its severity is Medium or higher (CVSS 3.1 base score of 4.0 or more).

Informational reports and hardening suggestions without a demonstrated impact are not listed here. Entries listed before 18 December 2026 stay as they are.

---

## Security Advisories

* [GHSA-w8xr-hmx3-jwr2](https://github.com/usezn/zn/security/advisories/GHSA-w8xr-hmx3-jwr2) — *On Windows, checking a command could connect to another computer named in it, before anybody approved it (npm >= 1.5.0-beta.1, < 1.19.1; fixed in 1.19.1)*
* [GHSA-57rx-5rx2-42q2](https://github.com/usezn/zn/security/advisories/GHSA-57rx-5rx2-42q2) — *Commands that the hooks misread could change the settings of zn and of agents, or read secret files (npm >= 1.5.0-beta.1, < 1.19.1; fixed in 1.19.1)*
* [GHSA-qpvq-962x-xw28](https://github.com/usezn/zn/security/advisories/GHSA-qpvq-962x-xw28) — *Code on the command line of an interpreter could reach protected files (npm <= 1.19.0; fixed in 1.19.1)*
* [GHSA-7826-w8pm-rgxf](https://github.com/usezn/zn/security/advisories/GHSA-7826-w8pm-rgxf) — *Command check let some refused deletes, disk overwrites and piped downloads through (npm >= 1.14.0-rc.2, < 1.19.0; PyPI >= 1.14.0rc2, < 1.19.0; fixed in 1.19.0)*
* [GHSA-rg8x-jx52-c3c6](https://github.com/usezn/zn/security/advisories/GHSA-rg8x-jx52-c3c6) — *Agent hook gaps: unnamed events, unusable settings file, MCP config edits, OpenCode PATH (npm >= 1.5.0-beta.1, < 1.19.0; fixed in 1.19.0)*
* [GHSA-mxrx-r6w3-pj7c](https://github.com/usezn/zn/security/advisories/GHSA-mxrx-r6w3-pj7c) — *Hooks did not recognise protected paths in some Windows, WSL, relative, wildcard and variable forms (npm >= 1.5.0-beta.1, < 1.19.0; PyPI >= 1.14.0rc2, < 1.19.0; fixed in 1.19.0)*
* [GHSA-849w-fx6g-34cp](https://github.com/usezn/zn/security/advisories/GHSA-849w-fx6g-34cp) — *A command that is slow to check could run before the agent hooks answered (npm >= 1.5.0-beta.1, < 1.19.0; fixed in 1.19.0)*
* [GHSA-c6jh-59gm-8p5c](https://github.com/usezn/zn/security/advisories/GHSA-c6jh-59gm-8p5c) — *Agent hooks allowed a find command that deletes or changes zn's own vault, settings and audit log (npm >= 1.5.0-beta.1, < 1.19.0; fixed in 1.19.0)*
* [GHSA-2qw8-6h8m-pjp9](https://github.com/usezn/zn/security/advisories/GHSA-2qw8-6h8m-pjp9) — *Some credential uploads and secret values were not caught by the hooks and scrubber (npm >= 1.5.0-beta.1, < 1.19.0; fixed in 1.19.0)*
* [GHSA-7hcp-9hmm-xwx2](https://github.com/usezn/zn/security/advisories/GHSA-7hcp-9hmm-xwx2) — *Command check did not read piped downloads behind an unknown leading program or piped to pwsh (npm >= 1.14.0-rc.2, < 1.19.0; PyPI >= 1.14.0rc2, < 1.19.0; fixed in 1.19.0)*
* [GHSA-5267-5cf5-wwq7](https://github.com/usezn/zn/security/advisories/GHSA-5267-5cf5-wwq7) — *Unicode spaces let some refused commands pass the command check and the agent hooks (npm >= 1.5.0-beta.1, < 1.19.0; PyPI >= 1.14.0rc2, < 1.19.0; fixed in 1.19.0)*
* [GHSA-823r-7482-wghm](https://github.com/usezn/zn/security/advisories/GHSA-823r-7482-wghm) — *`ZN_LOCAL_ONLY` set to 1, yes, on or TRUE was ignored, so redacted text could still go to the cloud check (npm >= 1.2.3, <= 1.18.0; PyPI >= 1.2.4, <= 1.18.0; fixed in 1.19.0)*
* [GHSA-53h2-jjrg-7cfv](https://github.com/usezn/zn/security/advisories/GHSA-53h2-jjrg-7cfv) — *Library checks could pass input that is not plain text, or objects with their own reading code, unread (npm >= 1.14.0-rc.2, < 1.19.0; PyPI >= 1.2.2, < 1.19.0; fixed in 1.19.0)*
* [GHSA-2q4v-cgvj-96pr](https://github.com/usezn/zn/security/advisories/GHSA-2q4v-cgvj-96pr) — *Environment variables of the agent could run code in the hook launcher before the call was checked (npm >= 1.5.0-beta.1, < 1.19.0; fixed in 1.19.0)*
* [GHSA-xphx-4qr3-qpf6](https://github.com/usezn/zn/security/advisories/GHSA-xphx-4qr3-qpf6) — *`hooks install --project` followed links that a repository ships at an agent's settings path (npm >= 1.5.0-beta.1, < 1.19.0; fixed in 1.19.0)*
* [GHSA-7wh3-vjj2-mm8q](https://github.com/usezn/zn/security/advisories/GHSA-7wh3-vjj2-mm8q) — *zn-gate: a secret at the start of a line inside JSON text was not masked (npm >= 1.2.3, < 1.19.0; PyPI >= 1.2.3, < 1.19.0; fixed in 1.19.0)*
* [GHSA-fw5j-x7pj-8c5q](https://github.com/usezn/zn/security/advisories/GHSA-fw5j-x7pj-8c5q) — *zn-gate: an ANSI colour escape inside or right before a secret stopped secret redaction (npm <= 1.18.0; PyPI <= 1.18.0; fixed in 1.19.0)*
* [GHSA-w7qq-wjh4-8664](https://github.com/usezn/zn/security/advisories/GHSA-w7qq-wjh4-8664) — *zn-gate Rust gateway: a crafted line of plain text could crash the gateway process (denial of service) (Rust gateway 1.18.0; fixed in 1.19.0)*
* [GHSA-q27p-hqf7-hfw3](https://github.com/usezn/zn/security/advisories/GHSA-q27p-hqf7-hfw3) — *zn-gate agent hooks for Node.js 1.5.0-beta.1 to 1.17.0 on Linux: a loader environment variable set for the agent could stop every hook before it runs, so tool calls went unchecked (fixed in 1.18.0)*
* [GHSA-7p6c-c225-jx2r](https://github.com/usezn/zn/security/advisories/GHSA-7p6c-c225-jx2r) — *zn-gate (Python): tool arguments and results nested more than ~8 levels deep skip all checks (PyPI <= 1.13.1; fixed in 1.14.0)*
* [GHSA-q7p5-7x6r-fm4r](https://github.com/usezn/zn/security/advisories/GHSA-q7p5-7x6r-fm4r) — *zn-gate for Python 1.2.3 to 1.13.0: the LangChain callback handler did not stop blocked tool calls or hide secrets in tool output (fixed in 1.13.1)*
* [GHSA-qwh8-5vj5-mvj8](https://github.com/usezn/zn/security/advisories/GHSA-qwh8-5vj5-mvj8) — *zn-gate for Node.js 1.2.3 to 1.12.0: shield, check_tool_result and optional cloud analysis did not redact some provider token formats (fixed in 1.13.0)*
* [GHSA-rccq-h3xc-j9qj](https://github.com/usezn/zn/security/advisories/GHSA-rccq-h3xc-j9qj) — *zn-gate agent hooks for Node.js 1.5.0 to 1.11.0: a protected file reached indirectly, or a command too long or slow to check, could be read or run without being checked (fixed in 1.12.0)*
* [GHSA-9v62-q43j-crjm](https://github.com/usezn/zn/security/advisories/GHSA-9v62-q43j-crjm) — *zn-gate agent hooks for Node.js 1.5.0-beta.1 to 1.8.0: a crafted `.env`, `.npmrc` or `.znrules` file could make the secret scrubber time out and let tool output through unscrubbed (fixed in 1.8.1)*
* [GHSA-f927-55cp-x265](https://github.com/usezn/zn/security/advisories/GHSA-f927-55cp-x265) — *zn-gate agent hooks for Node.js 1.5.0-beta.1 to 1.8.0: a crafted Codex CLI patch could write to protected files without being checked (fixed in 1.8.1)*
* [GHSA-2fg6-2frm-mr92](https://github.com/usezn/zn/security/advisories/GHSA-2fg6-2frm-mr92) — *zn-gate agent hooks for Node.js 1.5.0-beta.1 to 1.7.0: a slow path check on a crafted command word could let a protected read run unchecked (fixed in 1.7.1)*
* [GHSA-q5w2-m7j6-v464](https://github.com/usezn/zn/security/advisories/GHSA-q5w2-m7j6-v464) — *`zn-gate scan` for Node.js 1.4.0 to 1.7.0 could print secret values in its output and CI logs (fixed in 1.7.1)*
* [GHSA-wvv2-f3m6-6wrq](https://github.com/usezn/zn/security/advisories/GHSA-wvv2-f3m6-6wrq) — *zn-gate for Node.js before 1.6.0: an agent could run zn admin commands through a versioned package call (`npx -y zn-gate@<version> ...`), skipping the hook that denies them (fixed in 1.6.0)*
* [GHSA-rf3f-ppm5-3xrx](https://github.com/usezn/zn/security/advisories/GHSA-rf3f-ppm5-3xrx) — *zn-gate for Node.js on Windows: `zn run` could hand secrets to a program chosen through the environment (fixed in 1.5.1)*
* [GHSA-r4h2-qcf2-8227](https://github.com/usezn/zn/security/advisories/GHSA-r4h2-qcf2-8227) — *zn-gate 1.4.0 and earlier sent tool output and tool-call arguments to api.usezn.com without redaction when `ZN_API_KEY` was set (fixed in 1.4.1)*
* [SEC-2026-01](docs/advisories/SEC-2026-01.md) — *Control-plane authorization gap in zn management API (Remediated in commit 6ebce2f)*
* [SEC-2026-02](docs/advisories/SEC-2026-02.md) — *Insufficient session and token revocation on password reset (Remediated in the usezn.com platform, which is not part of this repository)*
* [SEC-2026-03](https://usezn.com/security/) — *Incomplete session revocation on password change (Remediated in the usezn.com platform, which is not part of this repository)*
* [SEC-2026-04](https://usezn.com/security/) — *Session termination flow hardening: logout redirects and error handling (Remediated in the usezn.com platform, which is not part of this repository)*

---

## How to Cite and Contact

1. **Check the supported versions** above. Only the latest minor version of `zn-gate` (npm and PyPI) receives security fixes, so confirm the issue on it first.
2. **Report privately** through [GitHub private vulnerability reporting](https://github.com/usezn/zn/security/advisories/new), or by email to [security@usezn.com](mailto:security@usezn.com) if you cannot use GitHub. Do not open a public issue or pull request.
3. **Include** the affected version, component or commit, detailed reproduction steps, and any proof of concept. Testing against local Docker containers or isolated test accounts is strongly encouraged.
   * Do not send real secrets, live credentials, API keys, personal data or customer data. Use placeholder or revoked values in proofs of concept, and redact logs.
4. **Expect**, for a report that meets the rules under [What we accept](#what-we-accept), an initial assessment within the target above, and, once it is accepted, an update at least every 14 days (see [What to expect](#what-to-expect)). The advisory credits you unless you prefer to stay anonymous (see [Coordinated Disclosure](#coordinated-disclosure)).
5. **Cite an advisory** by its GHSA id and URL, in the form `https://github.com/usezn/zn/security/advisories/GHSA-xxxx-xxxx-xxxx`, for example `GHSA-rf3f-ppm5-3xrx`, the published advisory for `zn run` on Windows listed above. Cite the CVE id too once GitHub assigns one to the advisory.
