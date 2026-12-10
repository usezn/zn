### Added
- `zn-gate check` (Node and Python) warns when zn-gate's state folder (`~/.zn`, or `ZN_HOME`) or the evidence log, stats, vault,
  run or hook-launcher files in it can be reached by other users of the machine, or belong to another user, and prints the `chmod`
  that closes them. The warning never changes the result or the exit code.

### Fixed
- On a machine shared by several users, folders and files zn-gate creates no longer depend on the umask: the folders it makes
  for agent settings and plugins (for example `~/.config/opencode/plugins`) are never writable by group or others, the
  `~/.zn` folder is created private even when the auto-allow counter is its first writer, and the gateway's audit database
  (`zn.db`, with its `-wal` and `-shm` files) and `data/vectors` folder are created `0600` and `0700`. An existing audit
  database that others could read is closed to them when the gateway opens it.
