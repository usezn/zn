### Fixed
- `zn hooks install`, `uninstall` and `check --hooks` with `--project` now use the repository root (the nearest folder with `.git`) instead of the folder you run them in. Run from a package folder of a monorepo, the hooks used to go to a settings file that an agent started at the repository root does not read. When the folder used differs from the current one, zn prints a `Project folder:` line. Outside a git repository nothing changes. A git work tree and a submodule are their own project.

### Added
- `zn hooks install` and `uninstall` take `--project-dir DIR` to name the project folder yourself.
