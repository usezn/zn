### Security
- On Linux, including WSL, a recursive delete of a Windows drive mounted as `/mnt/<letter>`, of its `Windows`, `Windows/System32`,
  `Users`, `Program Files`, `Program Files (x86)` or `ProgramData` folder, or of a Windows user folder under `/mnt/<letter>/Users`, is now
  refused, as the same command with a `C:/` path already was. Deleting a folder inside the drive or inside a project is still allowed.
