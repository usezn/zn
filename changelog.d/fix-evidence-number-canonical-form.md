### Fixed
- Evidence records now limit `confidence` and `latency_us` to +/- 9007199254740991 (2^53 - 1) before hashing, so a log written with a huge number by the Node or the Python package no longer verifies as tampered in the other. Existing logs are unchanged and still verify.
