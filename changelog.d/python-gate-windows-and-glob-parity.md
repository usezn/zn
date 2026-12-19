### Security
- The Python gate now refuses the zn folder (`~/.zn`) when a command names the home folder with a Windows variable:
  `"$env:USERPROFILE"\.zn`, `$($env:USERPROFILE)\.zn`, `${env:USERPROFILE}`, `%USERPROFILE:~0%`, `%HOMEDRIVE%%HOMEPATH%`,
  `%HOMEPATH%`, `$env:HOMEPATH`, `%SystemDrive%\Users\<user>`, or the parents of the application data folder
  (`%APPDATA%\..\..\.zn`), as the Node gate already did. The roaming folder itself and other folders that only look like the
  zn folder (`%APPDATA%\.zn`, `%USERPROFILE%\.znrc`) stay allowed.
- The Python gate now refuses a credential file named by a shell pattern (`cat ~/.ssh/id_*`, `~/.ss?/id_ed25519`,
  `~/.aws/cre*`, `~/.ssh/id_{rsa,ed25519}`), and on Windows by a short name (`.aws\CREDEN~1`, `SSH~1\id_ed25519`), a stream
  suffix (`.aws::$INDEX_ALLOCATION\credentials`) or a trailing space in a folder name (`".ssh \id_ed25519"`), as the Node gate
  already did. A bare wildcard (`*`, `*.md`) is not read as a protected name, and neither is a pattern that cannot match one
  (`~/.ssh/id_*.pub`, `docs/*.md`).
