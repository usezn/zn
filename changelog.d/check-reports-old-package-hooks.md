### Fixed
- `zn check` now reports zn hooks that an older zn-gate wrote into a package folder of a monorepo (below the repository root, where `zn hooks list` and `zn hooks uninstall` no longer look and an agent started at the root does not read them), and prints the exact `zn hooks uninstall ... --project-dir` command that removes them.
