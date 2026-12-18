### Fixed
- The Python `zn-gate` verifier now reports damaged checkpoint files the same way the Node runtime does. A checkpoint sidecar or `--anchor` file with bytes that are not valid UTF-8 fails closed with `Checkpoint line N: Invalid checkpoint JSON: ...` (or `Invalid anchor file: Invalid checkpoint JSON: ...`) instead of a raw decoding error.
