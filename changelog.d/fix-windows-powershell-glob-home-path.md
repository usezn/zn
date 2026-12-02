### Fixed
- On Windows, `Remove-Item -Recurse -Force $env:USERPROFILE\*` (a wildcard after a PowerShell variable) is blocked as a delete of the home folder, like the form without the wildcard.
