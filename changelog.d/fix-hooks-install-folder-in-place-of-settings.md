### Fixed
- `zn hooks install <agent>` now stops with one plain sentence when a folder is where that agent's settings file should be, for all eight agents. It names the path, says a folder is there instead of the settings file, and says to rename or remove it. Before, seven agents printed a raw "EISDIR" error. Nothing is written in either case.
