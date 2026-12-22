### Fixed
- A temporary read error on the vault audit log (a failing disk, too many open files, a busy file) no longer stores a permanent tamper mark in the vault. The write is refused with a plain read error, nothing is appended past a log that could not be checked (its last record or the whole chain), and the vault works again once the log can be read. If the error happens when the vault starts, the vault stays locked until the log can be read. A last record that was changed (even if it is still a valid record), a last line that was removed or cut off, a log replaced by a directory or a pipe, a permission change on the log, and any other error while the whole log is checked are still reported as tampering: the tamper mark is stored and the write is refused, with nothing appended to the log.
- A change to the vault whose audit record is refused is no longer kept in memory: the secret, its policy, its approvals and the organization membership stay as they were, so a later change cannot save it without its own audit record. The same now holds for the last-used time of a resolved secret, for masking (a refused record is asked for again on the next call, not a minute later), for leaving an organization, and for the records a start takes over after an unclean shutdown. The records of one change are written together: if the disk fills up part way, none of them stays in the log.

### Security
- Once the vault has stored a tamper mark for its audit log, nothing more is written past that log: every change and
  every audited read of a secret is refused, a retry included, until you look into the change and accept the log with
  `zn vault verify --acknowledge` in your own terminal (or start a new log with `zn vault reset`). Before, later
  writes went on adding records to a log that had already failed a check. The vault still starts with a marked log, so
  that you can accept it, but it writes no start record to it.
