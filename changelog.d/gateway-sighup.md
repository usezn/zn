### Fixed
- A hangup signal (SIGHUP, sent by a closed terminal, a supervisor reload or a log rotation script) no longer ends `zn start`. The gateway logs a line and keeps running; it does not reload its settings, so restart it to apply a change.
