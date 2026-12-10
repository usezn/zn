# Example: scan before each commit with husky or lefthook

Two ways to run `zn-gate scan` before every commit and share the check with your team: [husky](https://typicode.github.io/husky/) (a Node.js project) and [lefthook](https://lefthook.dev/) (any project). Both call one small script that lives in the repository, so the check is the same in either. For a hook that only you use, see [scan before each commit](pre-commit-scan.md), which has the same script saved as a plain `.git/hooks/pre-commit`.

All values here are made up. Run every command in your own terminal, not through your agent.

## What you need

- Git, and Node.js 18 or later.
- `zn-gate` installed once on each computer that commits: `npm install -g zn-gate`. The script uses the installed command, not `npx`, so it never downloads anything while you commit. If `zn-gate` is missing, the script stops the commit and says so.
- What `scan` reads, and why the script scans each staged file by name, is explained in [scan before each commit](pre-commit-scan.md#what-scan-looks-at).

## The shared script

Save this as `.githooks/zn-scan-staged.sh` in the repository and make it executable (`chmod +x .githooks/zn-scan-staged.sh`):

```bash
#!/usr/bin/env bash
# Scan the files you are about to commit with zn-gate.
# It scans the staged content (what the commit will record), not the files on disk.
# It runs on your computer and needs no network.

# Files to leave out, for a finding you have looked at and accepted (one pattern per line).
# Example: a documented fake key in a test fixture.
ignore_patterns=(
  # "tests/fixtures/fake-key.txt"
)

if ! command -v zn-gate >/dev/null 2>&1; then
  echo "zn-scan: zn-gate is not installed, so nothing was scanned." >&2
  echo "Install it once with: npm install -g zn-gate" >&2
  exit 1
fi

work=$(mktemp -d) || { echo "zn-scan: could not create a temporary folder. The commit was stopped." >&2; exit 1; }
trap 'rm -rf "$work"' EXIT
list="$work/list"
tree="$work/tree"
mkdir "$tree" || exit 1

# The files in this commit (added, copied, modified, renamed), NUL-separated.
if ! git diff --cached --name-only --diff-filter=ACMR -z > "$list"; then
  echo "zn-scan: could not list the staged files. The commit was stopped." >&2
  exit 1
fi

failed=0
while IFS= read -r -d '' file; do
  skip=0
  for pattern in "${ignore_patterns[@]}"; do
    [ "$file" = "$pattern" ] && skip=1
  done
  [ "$skip" -eq 1 ] && continue
  # Write the staged blob under the same relative path, then scan that copy.
  if ! mkdir -p -- "$tree/$(dirname -- "$file")" || ! git cat-file blob ":$file" > "$tree/$file"; then
    echo "zn-scan: could not read the staged content of $file. The commit was stopped." >&2
    failed=1
    continue
  fi
  if ! (cd "$tree" && zn-gate scan "./$file"); then
    failed=1
  fi
done < "$list"

if [ "$failed" -ne 0 ]; then
  echo "zn-scan: zn-gate found something, or could not read a file. The commit was stopped." >&2
  exit 1
fi
exit 0
```

It scans the staged content, the version of each file that `git add` recorded. A file you changed after `git add` is checked as the commit will record it.

## With husky

1. In your project, install husky and let it set up its folder:

   ```bash
   npm install --save-dev husky
   npx husky init
   ```

   `husky init` adds a `prepare` script to `package.json` and creates `.husky/pre-commit` with a sample command in it. The `prepare` script makes husky set up the hooks again for each person who runs `npm install`.

2. Replace the whole content of `.husky/pre-commit` with one line:

   ```bash
   .githooks/zn-scan-staged.sh
   ```

3. Commit `.githooks/`, `.husky/` and `package.json`.

## With lefthook

1. Install lefthook in your project and create `lefthook.yml` at its root:

   ```bash
   npm install --save-dev lefthook
   ```

   ```yaml
   pre-commit:
     commands:
       zn-scan:
         run: .githooks/zn-scan-staged.sh
   ```

   lefthook is also available as a single program from Homebrew, pip, Go and other sources; any of them works with the same `lefthook.yml`.

2. Install the git hook (npm runs this for you after `npm install`; other install methods need it once per clone):

   ```bash
   npx lefthook install
   ```

3. Commit `.githooks/` and `lefthook.yml`.

## What happens

Both recipes were run in a throwaway repository with husky 9 and lefthook 2. A commit of a clean file (`notes.md`) went through. A commit of `settings.txt` with a made-up credential in it:

```text
aws_access_key_id = AKIAIOSFODNN7EXAMPLE
```

was stopped, with this report (shortened):

```text
Findings (1):
  [x] settings.txt:1 Secret found
    Rule: secret:aws_access_key (Exposed credential detected by DLP filter)
    Line: aws_access_key_id = [REDACTED_AWS_KEY]
...
Audit Result : FAILED - 1 SECRET(S) FOUND
...
zn-scan: zn-gate found something, or could not read a file. The commit was stopped.
```

husky then prints `pre-commit script failed (code 1)`, and lefthook prints `1 failed` with `zn-scan` marked. No commit was created. Take the value out of the file, use the marker the `Next` line describes, and commit again.

`scan` exits `0` when it found nothing, `1` when it found something and `3` when it could not read a file. The script stops the commit on any code other than `0`. See [the four exit codes](scan-walkthrough.md#the-four-exit-codes).

## Skip a known false positive

- **One file, for good:** after you have looked at the finding and decided it is safe (for example a documented fake key in a test fixture), add the file's path, relative to the repository root, to `ignore_patterns` in the script and commit that change. Reviewers then see the exception in the diff. It skips the whole file, so keep such files small and keep real values out of them.
- **One commit, husky:** `HUSKY=0 git commit -m "message"` skips all husky hooks for that command.
- **One commit, lefthook:** `LEFTHOOK_EXCLUDE=zn-scan git commit -m "message"` skips only this check.
- **One commit, either:** `git commit --no-verify` skips every pre-commit hook.

Use a skip only when you have looked at the finding yourself. A value that was ever committed or shared should still be rotated.

## Uninstall

- **husky:** delete `.husky/pre-commit`, remove the `prepare` script from `package.json`, run `npm uninstall husky`, and run `git config --unset core.hooksPath` (husky sets it to `.husky/_`). Check that `git config core.hooksPath` prints nothing.
- **lefthook:** run `npx lefthook uninstall`, delete `lefthook.yml`, and run `npm uninstall lefthook`. The uninstall removes lefthook's files from `.git/hooks`.
- **Both:** delete `.githooks/zn-scan-staged.sh`. To remove zn-gate itself, run `npm uninstall -g zn-gate`; see [uninstall](../uninstall.md).

After either uninstall, a commit of the `settings.txt` file above goes through with no scan.

## More

- [Scan before each commit](pre-commit-scan.md)
- [`scan` in the command reference](../cli.md#scan)
- [Exit codes](../exit-codes.md)
- [Secrets: keep values out of your files](../secrets.md)
