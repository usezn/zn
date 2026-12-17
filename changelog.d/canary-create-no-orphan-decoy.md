### Fixed
- zn-gate canary create no longer leaves a fake credentials file behind when it cannot write its record: it deletes the file (and any empty folders it made), prints a clear error and exits 1.
