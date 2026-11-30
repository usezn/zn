### Fixed
- Two hints that tell you to type a command now print it for your shell. On Windows, the Antigravity hint about a home folder with a space sets `$env:ZN_HOOK_DIR` first (a `NAME=value command` prefix does not work in PowerShell), and the npm permission advice uses PowerShell commands instead of `mkdir -p` and `echo export`.
