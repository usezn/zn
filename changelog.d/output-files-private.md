### Fixed
- `zn audit --output` and `zn-gate evidence --export --manifest` create their files readable only by you (mode 0600), like the
  export itself, instead of following the umask. An existing report file keeps its mode.
