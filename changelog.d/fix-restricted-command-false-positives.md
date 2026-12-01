### Fixed
- The restricted-command rule of the gateway no longer blocks `npm run format`, `echo reboot required`, `rm -rf ./build`
  or text that only mentions `halt`, `unlink`, `reboot`, `shutdown` or `format`. Destructive commands are now matched where
  a command starts: the start of a value, after `;`, `&&`, `||`, `|` or a line break, after wrappers such as `sudo`,
  `env`, `timeout`, `xargs`, `find -exec`, `sh -c` and `ssh host`. `rm` of a relative path inside the project is allowed;
  `rm` of the root, the home folder, a variable, a parent folder, `.git`, a glob at the top, or after a `cd`, stays blocked.

### Changed
- What the narrowing no longer matches: a restricted word that is only an argument or part of a sentence (`npm run format`,
  `echo reboot required`, the word `halt` in text), and `rm` of a relative path inside the project (`rm -rf ./build`), also in
  prose such as `please run rm -rf ./build`. What it still matches: those words at the start of a value, after `;`, `&&`,
  `||`, `|`, `$(` or a line break and after wrappers; `rm` with options on any path outside the project (`/`, the home
  folder, a variable, a parent folder, `.git`, a top-level glob), also inside a sentence; and any restricted word inside the
  inline code of `perl -e`, `ruby -e`, `node -e`, `python -c` and similar interpreters (this blocks harmless code that
  only mentions such a word, on purpose). A relative `rm` is not allowed when the tool call names a working folder
  (`cwd`, `workdir`) that is the root, a drive root, a home folder, a variable or reaches a parent folder.
