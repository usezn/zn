### Changed
- `ZN_LOCAL_ONLY` now covers every call to zn cloud, not only `analyze`: the shared usage counts are not uploaded, and `zn-gate team join`, `sync`, `leave` and `status-report` refuse to run (non-zero exit) while it is set. `zn-gate scan --package`, which reads the public npm registry, is not blocked and is now listed as the one exception in the README and the offline guide.
