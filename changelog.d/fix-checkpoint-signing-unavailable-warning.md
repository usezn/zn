### Fixed
- Automatic evidence checkpoints no longer stop silently when the checkpoint keys exist but Node.js cannot sign ML-DSA-65: zn-gate prints why, at most every 5 minutes. The test switches that turn ML-DSA-65 off or force the `openssl` program now work only together with `ZN_TEST_HOOK_FAULTS=1`, so one left in an agent's environment cannot turn signing off.
