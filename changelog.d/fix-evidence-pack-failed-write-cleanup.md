### Fixed
- Writing an evidence pack no longer leaves a half-written file behind when a write fails (for example a full disk). In particular a partial `manifest.json` can no longer pass for a finished pack. Only the file the pack just created is removed; an existing file is never touched. The Python package has the same fix.
