# Example: exit codes of check, status, test and evidence in a script

One short shell example for each exit code of four commands: `check`, `status`, `test` and `evidence --verify`. Every code here comes from the tables in [Exit codes](../exit-codes.md); this page adds no new ones. A script should branch on the exit code, not on the text a command prints, because the wording of a message is not a promise.

The examples use POSIX `sh`. The paths and the messages the scripts print are made up.

## `check`

`zn-gate check` (and its other name, `doctor`) exits with `0` or `1`:

- `0`: every agent that is set up is protected.
- `1`: an agent is not protected, none is set up, or the project rules have errors.

The scripts on this page are for `sh`. On Windows, run them in Git Bash or WSL. In PowerShell, the exit code of the last command is `$LASTEXITCODE` (`$?` is only `True` or `False`).

```sh
#!/bin/sh
zn-gate check
code=$?

case "$code" in
  0) echo "check: every agent that is set up is protected" ;;
  1) echo "check: an agent needs a fix, read the output above" >&2
     exit 1 ;;
  *) echo "check: exit code $code is not in the exit codes table" >&2
     exit "$code" ;;
esac
```

To check the hook files themselves, `zn-gate check --hooks` uses the same two codes: `0` when every hook is OK, `1` when a hook is stale or broken. See [hooks status in a CI job](zn-hooks-status-in-a-ci-job.md) for a full example.

## `status`

`zn-gate status` always exits `0`. It only reads files, so its exit code tells a script nothing about protection. Read its output, or use `check` for a pass or fail answer.

```sh
#!/bin/sh
# Keep the status lines next to a build log. The exit code is always 0.
mkdir -p ./build-logs
zn-gate status > ./build-logs/zn-status.txt
echo "status saved (exit $?)"
```

## `test`

`zn-gate test` runs the local self-test on built-in examples and does not use the network. It exits with `0` or `1`:

- `0`: all built-in examples passed.
- `1`: at least one example failed.

```sh
#!/bin/sh
if zn-gate test; then
  echo "self-test: all built-in examples passed"
else
  echo "self-test: at least one example failed, read the output above" >&2
  exit 1
fi
```

In the Python package, `test` takes a text and checks it instead of running the self-test: `0` means nothing was flagged, `1` means the text was blocked or contains a secret (see [The Python package](../exit-codes.md#the-python-package)).

## `evidence --verify`

`zn-gate evidence --verify` checks the SHA-256 chain of the local decision log. Like every command that succeeds, it exits `0` when the chain is correct, and it exits `1` when the chain was changed.

```sh
#!/bin/sh
zn-gate evidence --verify
code=$?

case "$code" in
  0) echo "evidence: the decision log chain is correct" ;;
  1) echo "evidence: the decision log chain was changed, see the output above" >&2
     exit 1 ;;
  *) echo "evidence: exit code $code is not in the exit codes table" >&2
     exit "$code" ;;
esac
```

In the Python package, `evidence` also exits `1` when an export was not saved. For what to do with a broken log, see [verify the decision log after a move](evidence-verify-after-restore.md).

## All four in one script

The same codes, checked one after the other. The script stops at the first command that reports a problem:

```sh
#!/bin/sh
set -u

mkdir -p ./build-logs
zn-gate status > ./build-logs/zn-status.txt   # always 0

zn-gate check || { echo "check failed (exit $?)" >&2; exit 1; }
zn-gate test || { echo "self-test failed (exit $?)" >&2; exit 1; }
zn-gate evidence --verify || { echo "decision log check failed (exit $?)" >&2; exit 1; }

echo "all checks passed"
```

## See also

- [Exit codes](../exit-codes.md): the exit code of every command, with the source line of each one.
- [zn-gate in a shell script and in a CI job](scripting.md): exit codes and JSON output of `scan`, `audit` and `analyze`.
- [Command line reference](../cli.md): all options of each command.
