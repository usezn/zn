### Fixed
- `zn-gate hooks uninstall zcode --project` no longer prints "Removed zn hooks" when it removes nothing: it explains that ZCode has no project hooks, exits with an error like `hooks install zcode --project`, and leaves your ZCode hooks as they are.
