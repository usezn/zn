### Security
- The destructive-command rules now refuse, on Linux, a recursive delete of a Windows drive mounted as `/mnt/<letter>`, of
  its `Windows`, `Windows/System32`, `Users`, `Program Files`, `Program Files (x86)` or `ProgramData` folder, or of a
  folder directly under its `Users` folder, as the same command with a `C:/` path already was. Deleting a folder deeper
  inside the drive or inside a project is still allowed. This change covers recursive deletes only.
