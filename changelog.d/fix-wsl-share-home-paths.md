### Security
- On Windows, a WSL Linux home reached through the WSL file share (`\\wsl$\<distro>\home\<name>`,
  `\\wsl.localhost\...`, and `\root`) now counts as a home folder: its zn folder, registry tokens (`.npmrc`, `.pypirc`)
  and agent plugins are protected in file tools, shell commands and PowerShell, as in the Windows home.
- On Windows, a path written with the object-manager prefix (`\??\C:\...`, `\??\UNC\...`) is read like the
  extended-length form (`\\?\C:\...`): it keeps the verdict of the path it names in file tools, shell commands and
  PowerShell, in the Node and Python checks.
- On Windows, after a command changes to the home folder through a share of the same machine or the WSL file share,
  a registry token file read by a relative name is refused as it is after a change to the home folder itself. A
  registry token file read by a relative name after a change to a folder zn cannot follow is refused too.
- On Windows, the administrative share of a drive is read as the drive itself for every name of this machine: its
  own name, any loopback address and the IPv6 loopback in the form Windows uses in share paths, not only the two
  names it already knew. The zn folder, registry tokens and agent plugins of the Windows home stay protected
  through them, in the Node and Python checks. A share on another machine keeps its verdict.
