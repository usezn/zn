### Fixed
- The restricted-command rule of the gateway no longer blocks `npm run format`, `echo reboot required`, `rm -rf ./build`
  or text that only mentions `halt`, `unlink`, `reboot`, `shutdown` or `format`. Destructive commands are now matched where
  a command starts: the start of a value, after `;`, `&&`, `||`, `|` or a line break, after wrappers such as `sudo`,
  `env`, `timeout`, `xargs`, `find -exec`, `sh -c` and `ssh host`. `rm` of a relative path inside the project is allowed;
  `rm` of the root, the home folder, a variable, a parent folder, `.git`, a glob at the top, or after a `cd`, stays blocked.
