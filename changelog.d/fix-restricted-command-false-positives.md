### Fixed
- The restricted-command rule of the gateway no longer blocks the common false positives `npm run format`, `yarn format`,
  `echo reboot required`, `printf 'shutdown in 5'`, `git commit -m "fix reboot loop"` and `rm -rf ./build`.
  A restricted word (`shutdown`, `reboot`, `halt`, `poweroff`, `format`, `dd`, `chmod`, `chown`, `unlink`, `shred`, `rmdir`)
  still counts as a whole word anywhere in a command, except in four narrow text contexts: the text of `echo` and
  `printf` (only when the line has no redirection, pipe or `tee`), the one value after `git commit -m`/`--message` and
  `gh --title/--body` (a single word or one quoted string), the script name after `npm run`, `pnpm run` or `yarn`, and
  exactly `bun run <script>` with nothing else. All exceptions are switched off for the whole line when it also runs
  something with its words or a script (a shell, `eval`, `xargs`, `$SHELL`, `sudo`, `env`, `./x.sh`, `. x.sh`, `source x.sh`,
  and similar) or expands cmd variables, so `echo x; reboot`, `echo reboot > x.sh && ./x.sh`, `echo $(reboot)`,
  `git commit -m "fix" && reboot`, `$SHELL -c reboot`, `xargs -p reboot` and `env -S 'shutdown now'` stay blocked.
  A prose sentence that contains one of the words is blocked too.
- `rm` as a whole word anywhere in a command (after `chrt 10`, `fakeroot`, `firejail`, inside a sentence) is judged by all
  the words that follow it: every target must be a relative path inside the project, so `rm -v -rf ./build` is allowed
  and `rm -v -rf /`, `rm /etc/passwd`, `rm -- /etc/shadow`, the home folder, a variable, a parent folder, `.git`, a top-level
  glob, any target after a folder change (`cd`, `env -C`, `git -C`) or next to a redirection with a path in front
  (`build />/dev/null`) are blocked. `rm` with no target is blocked too. The text of `echo` and `printf` and commit
  messages are not looked at (`echo "rm -rf /"` is allowed).
  A tool call that names a working folder (`cwd`, `workdir`, `dir`, ...) other than empty or `.` is not treated as the project.
- Inline code of `perl -e`, `ruby -e`, `node -e`, `python -c`, `php -r` and similar interpreters is blocked when it mentions
  a restricted word.
