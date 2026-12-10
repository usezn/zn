### Fixed
- On a terminal whose locale is not UTF-8 (`LANG`, `LC_ALL` or `LC_CTYPE` set to `C` or `POSIX`, or to a charset other than UTF-8), `zn-gate` now prints the same plain markers it prints to a pipe, such as `[ok]` and `[!]`, instead of emoji and box-drawing lines, in both the npm and Python packages. Terminals with a UTF-8 locale, and piped output, are unchanged.
