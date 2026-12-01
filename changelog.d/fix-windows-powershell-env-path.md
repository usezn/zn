### Fixed
- On Windows, `Remove-Item -Recurse $env:USERPROFILE` is blocked again as a delete of the home folder: the colon of a PowerShell variable was read as a file-stream separator.
