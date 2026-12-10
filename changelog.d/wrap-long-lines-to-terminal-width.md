### Fixed
- On a terminal, `zn-gate` now wraps the long lines of its help, scan, check, status and stats output to the width of the terminal (never narrower than 40 columns), in both the npm and Python packages, with continuation lines indented under the text. A file path and a command you can copy stay on one line, JSON output is never wrapped, and output sent to a pipe or a file is unchanged.
