### Fixed
- `zn-gate vault log export --help` now prints its usage on stdout and exits 0, like every other command. In the Python package, `--help` and `-h` on a command that lives only in the npm package now print the pointer to the npm package on stdout and exit 0 instead of exiting 2.
