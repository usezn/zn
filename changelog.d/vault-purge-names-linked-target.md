### Fixed
- When the vault folder (or one of its files) is a link, `zn-gate vault purge` and `zn-gate uninstall` no longer say the vault was purged or deleted. They say that only the link was removed, name where it pointed, and say the files there were not touched. Links to files are now described as links to a file instead of a link to another folder.
