### Fixed
- The restricted-command rule of the gateway no longer blocks three kinds of harmless text: the words of a bare
  `echo`/`printf` (`echo reboot required`), the message of a `git commit`/`git tag` or `gh` command
  (`git commit -m "fix reboot loop"`), and a package script name in the exact form `npm run <name>`, `npm run-script <name>`,
  `pnpm run <name>` or `pnpm run-script <name>` (`npm run format`).
  A restricted word (`shutdown`, `reboot`, `halt`, `poweroff`, `format`, `dd`, `chmod`, `chown`, `unlink`, `shred`, `rmdir`,
  `rm`) still counts as a whole word anywhere in a command. The exceptions are only these exact places: the text of `echo`
  and `printf`; the one value (a word or one quoted string) after `git commit -m`, `--message` or `-am` and after `git tag -m`
  (other git commands, such as `git log -m`, are judged normally); the one value after `--title`/`-t` or `--body`/`-b` (and `--notes`/`-n` for releases) of
  `gh pr create|edit|comment|review`, `gh issue create|edit|comment` and `gh release create|edit` (any other `gh`
  command, `gh api` or an extension is judged normally);
  and the script name in the exact `npm`/`pnpm` run forms above, with nothing else in the segment (any option such as
  `--script-shell=...`, `--prefix`, `-w` or `--`, or any extra word, removes the exemption). Bare `pnpm <word>`, `yarn`
  and `bun` (including `yarn run` and `bun run`) are not exempt, because they can run a command from PATH, a dependency bin
  or a file.
  Every exception is switched off for the whole line when it has a redirection, pipe or `tee`, a `$`, a backtick or
  `$(`, a blank other than a space or a newline, cmd variable expansion, or an option on `echo`/`printf` (`-e`, `-n`, `-v`), or when any part of the line runs something with its words or a script (a shell, `eval`, `trap`,
  `xargs`, `$SHELL`, `sudo`, `env`, `./x.sh`, `. x.sh`, `source x.sh`, and similar). So `echo x; reboot`,
  `echo reboot > x.sh && ./x.sh`, `echo $(reboot)`, `git commit -m "fix" && reboot`, `$SHELL -c reboot`, `xargs -p reboot`
  and `env -S 'shutdown now'` stay blocked. A prose sentence that contains one of the words is blocked too.
  A script named like a restricted word (`npm run reboot`, `pnpm run halt`) is allowed on purpose: `npm run` and
  `pnpm run` only execute the project's own `package.json` scripts, never a command from `PATH`, and a script named `format`
  is exactly as powerful as one named `reboot`.
- `rm` is unchanged: it is blocked everywhere, also in text, after a wrapper, glued to an option or a quote
  (`env -S'rm -rf /'`) and in interpreter code (`perl -e`, `ruby -e`, `node -e`, `python -c`, `php -r`).
- Tab, vertical tab, form feed, NEL and other blanks are word separators and no longer command separators, so a path after
  a blank stays an argument of the same command; a control character that is not a blank is blocked.
