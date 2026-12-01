### Fixed
- The restricted-command rule of the gateway no longer blocks the common false positives `npm run format`, `yarn format`,
  `echo reboot required`, `printf 'shutdown in 5'`, `git commit -m "fix reboot loop"` and `rm -rf ./build`.
  A restricted word (`shutdown`, `reboot`, `halt`, `poweroff`, `format`, `dd`, `chmod`, `chown`, `unlink`, `shred`, `rmdir`)
  still counts as a whole word anywhere in a command, except in the text of `echo` and `printf`, the message of
  `git commit -m` and the title or body of `gh --title/--body`, and as the script name after `npm run`, `pnpm run`,
  `yarn` or `bun run`. Those exceptions are switched off when the line also runs something with its words (a shell,
  `eval`, `xargs`, `$SHELL`, `sudo`, `env`, and similar), so `echo x; reboot`, `echo $(reboot)`, `$SHELL -c reboot`,
  `xargs -p reboot` and `env -S 'shutdown now'` stay blocked. A prose sentence that contains one of the words is blocked too.
- `rm` as a whole word anywhere in a command (after `chrt 10`, `fakeroot`, `firejail`, inside a sentence) is judged by all
  the words that follow it: every target must be a relative path inside the project, so `rm -v -rf ./build` is allowed
  and `rm -v -rf /`, `rm /etc/passwd`, `rm -- /etc/shadow`, the home folder, a variable, a parent folder, `.git`, a top-level
  glob, any target after a folder change (`cd`, `env -C`, `git -C`) or next to a redirection with a path in front
  (`build />/dev/null`) are blocked. `rm` with no target is blocked too. The text of `echo` and `printf` and commit
  messages are not looked at (`echo "rm -rf /"` is allowed).
  A tool call that names a working folder (`cwd`, `workdir`, `dir`, ...) other than empty or `.` is not treated as the project.
- Inline code of `perl -e`, `ruby -e`, `node -e`, `python -c`, `php -r` and similar interpreters is blocked when it mentions
  a restricted word.
