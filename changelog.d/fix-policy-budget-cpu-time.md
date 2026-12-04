### Fixed
- The time limit for checking a shell command now counts the CPU time the check uses (3 seconds), not the time on the
  clock, so a legitimate long command is no longer blocked as "too many paths to check in time" just because the
  computer is busy. A check that is expensive is still blocked, and a check that waits without using the CPU (for
  example on a slow disk) is still blocked after 10 seconds, before the agent's own hook timeout. The hook policy rules
  version is now `2026-12-04.11`.
