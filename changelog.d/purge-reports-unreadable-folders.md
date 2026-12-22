### Fixed
- `zn-gate vault purge` no longer says that nothing is left when it could not read a vault, backup or run folder. It names the folder, deletes nothing and asks you to fix the permissions. `zn-gate uninstall` lists such a folder too.
- `zn-gate vault purge` also deletes the temporary files that an interrupted save left in the vault folder.
