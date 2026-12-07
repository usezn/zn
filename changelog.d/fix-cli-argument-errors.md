### Fixed
- `zn-gate evidence` and `zn-gate check` now refuse an extra argument (for example `evidence verify`) with exit 2 and one line, as the Python package does, instead of ignoring it. An unknown option of `evidence`, `check` and `stats` gets the same one-line message in both packages.
