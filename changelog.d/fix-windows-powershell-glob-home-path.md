### Fixed
- On Windows, `Remove-Item -Recurse -Force $env:USERPROFILE\*` is blocked as a delete of the home folder. The shell word arrives as `$env:USERPROFILE*` after tokenizing, and the trailing `*` stopped the variable from being recognised, so its colon was read as a file-stream separator.
