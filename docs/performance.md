# Performance of the agent hooks

Each time a coding agent calls a tool, it starts zn's hook and waits for it: once before the call (for
example a shell command) and once after it, with the tool's output. This page says how long that takes and
how it is measured.

## Quick reference

The hook itself has no settings to tune on this page. The options below belong to the benchmark and to the
latency budget that checks it. Every one is a command-line flag of the `node bench/...` scripts.

| Setting | Default | What it changes | Details |
|---|---|---|---|
| `--runs N` (`hook_latency_matrix.js`) | `40` | How many times each case is timed, after one warm-up run. | [How it is measured](#how-it-is-measured) |
| `--json FILE` (`hook_latency_matrix.js`) | none | Also writes the results of the run to this file, which the budget check and `--update-baseline` read. | [The budget in CI](#the-budget-in-ci) |
| `--baseline FILE` (`hook_latency_matrix.js`) | none | Compares the run with a baseline file and fails if a case is too slow. Without it, the run only prints the table. | [The budget in CI](#the-budget-in-ci) |
| `--max-increase X` (`hook_latency_matrix.js`) | `0.2` (20 %) | How far above its baseline one case may be before the run fails. The Windows job uses `0.35`. | [The budget in CI](#the-budget-in-ci) |
| `--baseline FILE` (`hook_latency_gate.js`) | `bench/hook_latency_baseline.json` | The baseline file the report is compared with. | [The budget in CI](#the-budget-in-ci) |
| `--max-increase X` (`hook_latency_gate.js`) | `0.2` (20 %) | Same limit per case, when you check a saved report with the gate script. | [The budget in CI](#the-budget-in-ci) |
| `--update-baseline` (`hook_latency_gate.js`) | off | Writes the median ratio of the reports you give as the new baseline instead of comparing. | [The budget in CI](#the-budget-in-ci) |

The limit for the whole run, the median of all cases at most 10 % above the baseline, is fixed in the gate
script and has no flag. The defaults in the table are the ones in the usage comment at the top of
`bench/hook_latency_matrix.js` and `bench/hook_latency_gate.js`.

## How it is measured

`bench/hook_latency_matrix.js` starts `node lib/hooks/runner.js <agent>` with the agent's event on stdin,
exactly as the agent does, and times it until the process exits:

- Claude Code and Codex CLI: `PreToolUse` for a shell command, and `PostToolUse` with shell output.
- Cursor: `beforeShellExecution`, and `postToolUse` with MCP output (Cursor only lets zn rewrite MCP
  output; see [compat.md](compat.md)).
- Outputs of 1 KB, 100 KB (also with two secrets in it) and 1000 KB of source-like text.
- The vault is locked, so detected values are redacted for good and no background process is involved.
- Each case runs 40 times after one warm-up run; p95 is the 38th of the 40 times (nearest rank).
- Fake values are generated for the run. A case fails if one of them comes back from the hook, if the hook
  could not check the output, or if a case with secrets has no zn marker in place of them.

```bash
cd packages/zn-gate && npm ci --ignore-scripts && cd ../..
node bench/hook_latency_matrix.js --runs 40
```

Most of the time is Node.js starting: a bare `node -e ""` is measured between the samples of every case,
and each result is also given as its p95 divided by that start-up time.

## Run it yourself

Use the two commands from [How it is measured](#how-it-is-measured), from the root of a clone of the repository:

```bash
cd packages/zn-gate && npm ci --ignore-scripts && cd ../..
node bench/hook_latency_matrix.js --runs 40
```

What to expect:

- The first line installs the packages the benchmark needs. It runs once.
- The second starts the hook many times for each case in the table above, so it takes a little while.
- When it ends, you get a time for every case: the agent, the event and the output size, as in the
  [Results](#results) table.
- Your times will differ from the table, because your machine is not the CI runner. Most of each time is
  Node.js starting, so the pattern should look alike: shell commands and small outputs are the quickest, and
  the 1000 KB outputs are the slowest.
- A case fails if a fake value comes back from the hook, if the hook could not check the output, or if a case
  with secrets has no zn marker in place of them. A failed case means something is wrong, not that your
  machine is slow.

## Results

GitHub Actions `ubuntu-latest` runner (4 vCPU AMD EPYC 7763), Node.js 22.23, 2026-10-19, with the compile
cache of the hook enabled. Times in milliseconds; a bare `node -e ""` takes 24 ms (p50). Runner speed varies
from one run to the next by a few milliseconds; the budget below compares against Node's start-up in the same run.

| Agent | Event | p50 | p95 |
|---|---|---|---|
| Claude Code | PreToolUse, shell command | 54 | 56.1 |
| Codex CLI | PreToolUse, shell command | 53.1 | 55.6 |
| Cursor | beforeShellExecution | 53.7 | 55.4 |
| Claude Code | PostToolUse, 1 KB | 57.3 | 61.6 |
| Codex CLI | PostToolUse, 1 KB | 57.2 | 60.7 |
| Cursor | postToolUse (MCP), 1 KB | 57.1 | 58.8 |
| Claude Code | PostToolUse, 100 KB | 61.9 | 65.4 |
| Codex CLI | PostToolUse, 100 KB | 62 | 63.7 |
| Cursor | postToolUse (MCP), 100 KB | 62.3 | 64.2 |
| Claude Code | PostToolUse, 100 KB with 2 secrets | 69.5 | 72.3 |
| Codex CLI | PostToolUse, 100 KB with 2 secrets | 68.8 | 72.3 |
| Cursor | postToolUse (MCP), 100 KB with 2 secrets | 69.1 | 71.4 |
| Claude Code | PostToolUse, 1000 KB | 79.7 | 81.4 |
| Codex CLI | PostToolUse, 1000 KB | 79.2 | 82.6 |
| Cursor | postToolUse (MCP), 1000 KB | 82.5 | 86.7 |

On another machine the times change with it: dividing by Node's own start-up, as the budget does, removes
most of that difference, not all of it.
[`bench/HOOK_LATENCY.md`](../bench/HOOK_LATENCY.md) has earlier measurements with the vault unlocked and a
breakdown of where the time goes.

OpenCode is not in the table: its zn plugin runs inside the OpenCode process, so no hook process is started.

## How to read these numbers

- **Agent** is the coding agent that starts the hook: Claude Code, Codex CLI or Cursor.
- **Event** is the moment the hook runs. `PreToolUse` and `beforeShellExecution` run before a shell command;
  `PostToolUse` and `postToolUse` run after a tool, with its output. A size such as 1 KB, 100 KB or
  1000 KB is the size of that output, and "with 2 secrets" means two fake secrets are in it.
- **p50** is the median: half of the 40 runs of the case were faster than this, half were slower. It is the
  usual wait.
- **p95** is the 38th of the 40 sorted times, so only 2 runs were slower. It is the wait on a slow run.
- All times are in milliseconds (ms); 1000 ms is one second.

For example, a p50 of 54 and a p95 of 56.1 mean the hook usually takes about 54 ms, and nearly always under
57 ms. Compare a row with the 24 ms that a bare `node -e ""` takes in the same run: that is the part of the
wait that is Node.js starting, not zn. See [How it is measured](#how-it-is-measured) above for the full method.

## The budget in CI

The `Hook latency` workflow runs this benchmark on every pull request that changes the hook code. A pull request
is compared with its base commit, measured in the same job on the same runner (`bench/hook_latency_ab.js`): four
rounds, each timing the base and the change one after the other, with the order flipped every round so a runner
that speeds up or slows down treats both alike. A case fails when its p50 is more than 15 % and more than 5 ms
slower than the base, or when its p95 is more than 40 % and more than 25 ms slower, or when the whole run is
slower (the median over all cases of head p50 divided by base p50 is above 1.07, checked with 5 cases or more). Runner CPUs differ so much (the same code takes 48 ms on one model and 78 ms on another)
that a stored baseline cannot decide a pull request, so on those runs it is only printed, as information. The
report keeps both commits and the runner CPU.

The limits come from running the same commit against itself (four interleaved rounds of 10 runs, the setup of
the pull request job), where nothing should differ. The p50 of a case moved between -4 % and +4 %, so 15 % and
5 ms are far outside that noise. The p95 is the 38th of 40 samples, so it moves much more: between -20 % and
+15 %, up to 15 ms, and a shorter two-round run had one case far off. A p95 limit of 40 % and 25 ms is well
above the largest noise seen, and it still fails a change that keeps the p50 at 60 ms but takes the p95 from
70 ms to 500 ms. The median over all cases of head p50 divided by base p50 was 1.006 (cases between 0.96 and
1.04); the limit of 1.07 is well above that, and under the 1.10 of the stored baseline's whole-run check because
head and base share the runner. A change that makes every case about 8 % slower fails it, even when no case is
over its own limit. The tests in `bench/hook_latency_gate.test.js` pin these numbers: a slower p95, a small
slowdown everywhere and noise-like input. The nightly and manual runs have no base commit, so the stored
baseline decides them, as described next.

Without a base commit, each case
is compared with `bench/hook_latency_baseline.json` (the median of many runs) as its p95 divided by Node's start-up
in the same run. The run fails in two ways: one case more than 20 % above its baseline, or the whole run
slower, with the median of all cases more than 10 % above the baseline. The second check catches a change that
makes every case a little slower, which no single case would show. A case over the limit is measured again with twice the samples first,
so one slow sample does not fail it. The run fails too when the baseline file is missing. A deliberate change of the baseline is a commit of its own:
`node bench/hook_latency_gate.js report1.json report2.json ... --update-baseline`, which writes the median ratio of
every case over the reports given (use reports of several runs on `next`, from the workflow's artifacts).

The same benchmark also runs on a Windows runner, where starting a process is slower. That job has its own
baseline, `bench/hook_latency_baseline_windows.json`, and is not a required check: it reports but does not
block a merge. Its per-case margin is 35 % instead of 20 %: Windows runners come with several CPU models and
their timings vary about twice as much as on Linux, and with 20 % runs failed often with no code change.
The whole-run check (10 %) is the same on both. The summary of each run has one table with the Linux and Windows numbers side by side.

## The compile cache

Each agent call starts the hook as a new process, so most of the hook's own time goes to compiling the same
JavaScript again. The compile cache of Node.js keeps the compiled code on disk and reuses it, so the second
and later calls start faster.

- **Where it lives:** `~/.zn/cache/compile/` in your own home folder (a folder named by `ZN_HOME` is not
  used for it), a folder that only your user owns and can write. It is used with Node.js 22.8 or later (older versions run without it). If the
  folder belongs to someone else, is a link, or other users can write to it, zn skips the cache and the hook
  runs as before, only without the speed-up. On Windows the owner and mode are not checked; your profile's
  access rules apply.
- **It is never required:** if the cache cannot be used, the hook works the same. The folder is safe to
  delete; it is filled again on the next hook call. See [files-and-folders.md](files-and-folders.md).
- **Turn it off:** set `ZN_NO_COMPILE_CACHE=1` (any non-empty value works). Each call then compiles zn's code again and starts more slowly.

## Which settings change what

Most of the time goes to starting Node.js, so few settings change speed. This
table lists the ones that do, with their real names and defaults.

| Setting | Default | What it changes |
|---|---|---|
| `ZN_NO_COMPILE_CACHE=1` (environment variable) | Cache on | Turns off the compile cache of the agent hooks. Each call then compiles zn's code again, so it starts more slowly. Set it only when you debug. |
| Cloud check: `ZN_CLOUD=1` with an API key, or `zn-gate connect` | Off | Off, every check runs on this computer and nothing is sent. On, the `analyze` command and the `analyze_prompt` tool also ask the zn cloud, with a 4-second limit (12 seconds for long text). If the cloud does not answer in time, the local result is used. The agent hooks never use the cloud. |
| `ZN_LOCAL_ONLY=true` or `--local-only` | Not set | Never uses the cloud, even when `ZN_CLOUD=1` is set. `ZN_LOCAL_ONLY` also accepts `1`, `yes` and `on`. Use it when you do not want to wait for the network. |
| `ZN_LONG_INPUT=off` or `--long-input off` | `windows` | For text over 1000 characters, the cloud check looks at windows of 512 tokens (up to 20). `off` looks only at the first 512 tokens: faster, but the rest of a long text is not judged. |

Some limits are in the code and cannot be changed:

- A shell command is refused if it is over 100 KB, chains too many commands, or
  has too many paths for zn to check within 3 seconds.
- After a tool runs, zn checks the first 8 million characters of its output for
  secrets. The rest is withheld with a notice.
- `zn audit` stops after 120 seconds and lists the files it did not check.
  `zn reach` runs its audit with a 2.5-second budget.
- Each agent sets the time limit for its hooks when the hooks are installed:
  15 seconds for Claude Code, Gemini, Copilot and Antigravity, 20 seconds for
  OpenCode, and 30 seconds for Codex CLI and Cursor. ZCode is different: its
  hooks get a 300-second limit, zn's check has 30 seconds to answer once it
  starts, and if a hook has not started after 120 seconds, the launcher blocks
  it by itself.

## Python benchmarks (offline)

Two Python scripts in `bench/` run on your own machine with no network:

```
python bench/bench_a2a.py [SCALE] [--seed N] [--out FILE]
python bench/bench_latency_vs_cloud.py [--n PER_CLASS] [--seed N] [--out FILE]
```

- `bench_a2a.py` runs the local rules (`zn_gate.evaluate`) on cross-tool and agent-to-agent injection samples and on benign tool outputs, and reports recall, false positive rate and decision latency. Recall is given for the default policy and for strict mode (which also blocks the heuristic rules that only warn by default), with the ids of the fixtures the default policy does not block.
- `bench_latency_vs_cloud.py` times a local regex fast path (latency percentiles, throughput, recall, false positive rate).

The corpus is built in code from a fixed seed (change it with `--seed`) and contains only fictitious values: `example.com`, `.test` and `.invalid` hosts and documentation IP ranges. Each run prints the method and the machine it ran on (CPU model, cores, OS, Python version, UTC time), without host name, user name or paths. Both write a JSON file next to the script unless you pass `--out`.

`bench_latency_vs_cloud.py` skips the cloud comparison by default. To time an endpoint of your own, pass `--cloud` and set `ZN_BENCH_CLOUD_URL` (and `ZN_BENCH_CLOUD_KEY` if it needs one); only fictitious benign texts are sent. The vendor rows in its table are reference figures, not measured by the script.

## Next steps

- [Agent compatibility](compat.md): which agents were tested in the last release and the limits of each one.
- [FAQ](faq.md): short answers on updating, running and removing zn-gate, including whether it slows your agent down.
