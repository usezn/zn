### Changed
- `zn-gate scan` shows its progress on a terminal, in the npm and the Python package: a line on standard error that counts the files scanned and the findings so far, and a final count of files, findings and time. Nothing changes when the output is piped, redirected or in a CI log, and the report, the JSON and the exit codes are the same.
