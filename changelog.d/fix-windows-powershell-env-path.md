### Fixed
- On Windows, `Remove-Item -Recurse $env:USERPROFILE` is blocked again as a delete of the home folder: the colon of a PowerShell variable was read as a file-stream separator.
- On Windows, the console and null devices (`\\.\NUL`, `\\.\CON`) are no longer refused as device paths that cannot be resolved; other device and volume paths still are.
