### Security
- The command check now refuses deleting the current folder or another user's home folder by name (`$PWD`, `~+`, `$OLDPWD`, `~-`, `~root`, `~user`), and treats a download piped to `pwsh` (also `pwsh-preview`) as a download piped to a shell. `pwsh-preview` is read as PowerShell like `pwsh`.
