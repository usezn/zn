### Fixed
- `zn-gate scan --package` ends with its error when the npm registry cannot be reached through a proxy that never answers. It used to print the message and then keep running.
