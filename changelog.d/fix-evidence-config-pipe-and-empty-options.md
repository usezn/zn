### Fixed
- A named pipe at the zn folder's `config.json` no longer holds a hook while it records an event, so its answer is sent (npm).
- `--anchor`, `--expect-key` and `--key-dir` with an empty or missing value now stop with exit code 2. The npm package
  ignored them and `evidence --verify` could report success without that check, for example when a script used an unset
  variable. The PyPI package refuses an empty `--key-dir` on every evidence command too.
- `evidence pack` without `--include-preview` leaves out a line of the log that is not a JSON object, such as a cut-off
  last record, so its preview text does not end up in the pack (both packages).
- `evidence --verify` and `evidence checkpoint` read the log as the chain check does: a blank line with CRLF, or a log
  that is a link to another file, no longer makes them fail (both packages). Events are still never written through a link.
- PyPI package: `-h` or `--help` after `--` belongs to the command you pass, so `zn-gate run -- cmd -h` no longer exits
  0 as if the command had run. It exits 2 and says the command is in the npm package.
