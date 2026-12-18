### Fixed
- `zn-gate shield --shadow` now passes on a server answer longer than 64 MiB (and a client request longer than 32 MiB), byte for byte and in order, instead of dropping it. Shadow mode only reports, so the agent no longer loses the answer. Normal mode is unchanged.
