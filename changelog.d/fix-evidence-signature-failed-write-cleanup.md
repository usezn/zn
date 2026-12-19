### Fixed
- Signing an evidence pack no longer leaves an empty `checkpoint.sig.json` behind when writing it fails (for example a full disk). The half-written file is removed, so the pack stays unsigned instead of failing verification and a retry can sign it. A file that already existed is never touched. The Python package has the same fix.
