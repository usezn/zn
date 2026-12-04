### Fixed
- `zn-gate scan --package` gives up on an unreachable npm registry after 4 seconds instead of about 10, and names the reason in plain words (for example "the connection did not open within 4 seconds"). It still exits with code 2 and scans nothing. A registry that is slow but answers is still scanned, within the same 20-second limit for the whole download.
