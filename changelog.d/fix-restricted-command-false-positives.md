### Fixed
- The restricted-command rule of the gateway no longer blocks the common false positives `npm run format`, `yarn run format`,
  `echo reboot required`, `printf 'shutdown in 5'`, `git commit -m "fix reboot loop"` and `rm -rf ./build`.
  A restricted word (`shutdown`, `reboot`, `halt`, `poweroff`, `format`, `dd`, `chmod`, `chown`, `unlink`, `shred`, `rmdir`)
  still counts as a whole word anywhere in a command, except in these exact places: the script name after
  `npm run <script>`, `npm run-script <script>`, `pnpm run <script>`, `pnpm run-script <script>`, `yarn run <script>` and
  `bun run <script>`, only in exactly that form (a plain script name and nothing else in the segment: any option such
  as `--script-shell=...`, `--prefix`, `-w` or `--`, or any extra word, removes the exemption); the text of `echo` and `printf`; the one value (a word or one quoted string)
  after `git commit -m`, `--message` or `-am` and after `git tag -m` (only `-m` for tags) (other git commands, such as `git log -m`, are
  judged normally); and the one value after `gh --title`, `-t`, `--body` or `-b`.
  Bare `pnpm <word>` is not exempt, because pnpm can run a command from PATH that way (`pnpm shutdown`).
  Every exception is switched off for the whole line when the text of `echo` or `printf` has a redirection, pipe or
  `tee`, when any part of the line runs something with its words or a script (a shell, `eval`, `xargs`, `$SHELL`, `sudo`,
  `env`, `./x.sh`, `. x.sh`, `source x.sh`, and similar), or when cmd variables are expanded. So `echo x; reboot`,
  `echo reboot > x.sh && ./x.sh`, `echo $(reboot)`, `git commit -m "fix" && reboot`, `$SHELL -c reboot`,
  `xargs -p reboot` and `env -S 'shutdown now'` stay blocked. A prose sentence that contains one of the words is blocked too.
- `rm` is allowed only as the plain command: the first word of its segment (a leading `command`, `\rm` or `time` is fine),
  not fed by a pipe, with no folder change before, and every target a relative path inside the project, so
  `rm -v -rf ./build` and `npm run clean && rm -rf dist` are allowed. `rm` in any other position (after another word,
  `sudo`, `chroot`, `docker exec`, `kubectl exec`, `ssh host`, `xargs`, `find -exec`, `chrt`, `fakeroot`, a shell string,
  a sentence) is blocked whatever its targets. For the plain command, `/`, the home folder, a variable, a parent folder
  (`..`), a glob (`*`, `?`, `[`, `{`) at the top or below a directory (`build/*` can reach through a symlink), any target after a folder change (`cd`, `env -C`, `git -C`) or next to a redirection with a
  path in front (`build />/dev/null`) are blocked. Hidden targets are blocked too: any leading dot-name except the build
  caches `.cache`, `.next`, `.nuxt`, `.turbo`, `.parcel-cache`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `.gradle`
  and `.svelte-kit`, and `.ssh`, `.aws`, `.gnupg`, `.zn`, `.git`, `.config`, `.kube`, `.docker`, `.env*`, `.npmrc`,
  `.pypirc` and `.netrc` at any depth. `rm` with no target is blocked. The text of `echo` and `printf` and commit messages
  are not looked at (`echo "rm -rf /"` is allowed).
  Relative targets must not end in `/` (a trailing slash can follow a symlink out of the project), and a redirection
  target after `rm` must be `/dev/null`, a file descriptor or a project-relative path (`rm -rf build > /etc/x` is blocked,
  `rm -rf build > log.txt` is allowed). The allowance applies only to a minimal tool call: plain text, or JSON with one
  command string (`command`, `cmd` or `script`) and nothing else but `description`, `timeout`, `run_in_background`,
  `restart` or boolean flags. Any other key or extra value (`cwd`, `workdir`, `args`, `basedir`, `root`, ...) turns the
  allowance off, so `rm` is blocked there.
- Inline code of `perl -e`, `ruby -e`, `node -e`, `python -c`, `php -r` and similar interpreters is blocked when it mentions
  a restricted word.
