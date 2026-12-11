### Security
- On Windows, a WSL Linux home reached through the WSL file share (`\\wsl$\<distro>\home\<name>`,
  `\\wsl.localhost\...`, and `\root`) now counts as a home folder: its zn folder, registry tokens (`.npmrc`, `.pypirc`)
  and agent plugins are protected in file tools, shell commands and PowerShell, as in the Windows home.
