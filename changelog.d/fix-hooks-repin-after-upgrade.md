### Fixed
- After an update that cannot refresh your hook launchers (installed as root or another user, or into a read-only folder), the install step now writes nothing and prints the exact `zn hooks install <agent>` command to run, and the "zn-gate changed since the hooks were installed" block message names `--ignore-scripts`, bun, pnpm, `sudo` and another user as the usual causes.
