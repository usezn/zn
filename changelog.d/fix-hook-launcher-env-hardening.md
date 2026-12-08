### Security
- The Node.js compile cache of the hooks is used only from `~/.zn/cache/compile` in the account's own home, and only when that folder is
  yours with mode 0700 and every entry in it is yours. `ZN_HOME`, `HOME` and `NODE_COMPILE_CACHE` no longer choose it, and the hook
  launchers remove `NODE_COMPILE_CACHE`: a cache planted in a folder the project controls could run code inside the hook that the
  launcher's SHA-256 check of the package never saw.
- The hook launchers remove `SHELLOPTS`, `BASHOPTS`, `PS4`, `BASH_XTRACEFD` and exported bash functions (`BASH_FUNC_*`), which run
  code in the launcher shell where `/bin/sh` is bash (Amazon Linux, the RHEL family, Arch, Git Bash). The sh launcher removes those
  functions before its first command and blocks when a shell trace was on from the start.
- On Windows, the PowerShell hook launcher checks the SHA-256 of the hook file recorded at install time and no longer falls back to a
  `zn.cmd` found on the PATH: when the recorded Node.js or hook file is gone or changed, the call is blocked until
  `zn hooks install` runs again.
- The hook and the git commands it runs no longer receive `GIT_*`, `NODE_ICU_DATA`, `NODE_REDIRECT_WARNINGS`,
  `NODE_PRESERVE_SYMLINKS` or `OPENSSL_MODULES` from the environment of the agent. The Windows PowerShell launcher removes `NODE_OPTIONS`, `NODE_PATH`, `OPENSSL_CONF`, `OPENSSL_MODULES`, `NODE_COMPILE_CACHE`,
  `NODE_ICU_DATA`, `NODE_REDIRECT_WARNINGS`, `NODE_PRESERVE_SYMLINKS` and `NODE_PRESERVE_SYMLINKS_MAIN`. It does not remove
  `NODE_REPL_EXTERNAL_MODULE`, `NODE_V8_COVERAGE` or `NODE_COMPILE_CACHE_PORTABLE`, which do not change what code the hook loads:
  the first acts only when Node.js starts a REPL, which the hook does not do; the second only makes Node.js write coverage files
  into the folder the caller names, without loading any code (it can write files there, which is a separate risk this change does
  not address); and the third does nothing without `NODE_COMPILE_CACHE`, which the launcher removes.
