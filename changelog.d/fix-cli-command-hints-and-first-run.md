### Fixed
- Commands named in `check`, hook, `unlock` and `uninstall` messages print `npx -y zn-gate ...` when zn is not installed globally (no version suffix), and `zn ...` when it is. `check` no longer says `zn env shadow .env` without a global install, and `uninstall` names the right `lock` command.
- `init` says Git is needed when adding the plugin marketplace fails because Git is not installed, and stops there instead of running the plugin install, which only reported that the plugin was not found in the marketplace.
- `check` reads the version of an agent installed with npm on Windows (a `.cmd` file) instead of printing `version: not found`. When the program is found but prints no version, it says `version: could not be read`.
- The note `unlock` prints on a computer with no desktop session now says in plain words what is refused and how to be asked in a terminal.
