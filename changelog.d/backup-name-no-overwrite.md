### Fixed
- `zn-gate init` and `zn-gate uninstall` never overwrite an existing settings backup. Two runs in the same second used to share one backup name, so the first copy, possibly the only one of the file as it was, was lost. The later copy now gets `-1`, `-2` after the timestamp.
