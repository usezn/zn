### Fixed
- Signed instruction files: when a public key or signer identity is set, a file with no signature is reported the first
  time zn sees it, and a file that verified before and has no signature now is reported once, also when its content did
  not change. On Windows a `cosign.exe` anywhere on `PATH` is used before a `cosign.cmd` or `cosign.bat`, and when only a
  script is found, the message says so instead of "its signature does not verify". The docs now list that a signature
  is not bound to the file name and that an older signed version still verifies.
