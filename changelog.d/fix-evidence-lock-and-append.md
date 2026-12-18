### Fixed
- Evidence checkpoints: when the lock left by a crashed process is broken, only one waiting process takes it over. Before, several waiters could each break the lock and then write the checkpoint file at the same time.
- Evidence log: the last hash is now read and the new record appended through one open file, so a log file replaced between the two steps can no longer receive a record that was chained to the other file.
