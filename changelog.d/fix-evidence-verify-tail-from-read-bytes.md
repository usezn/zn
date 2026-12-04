### Fixed
- `zn-gate evidence --verify` (Node and Python) no longer reports "Malformed JSON" when a hook finishes writing a record
  while verify runs: whether the last line is an incomplete write is now decided from the bytes verify read, not from a
  second look at the file. A malformed line that ends with a newline is still reported as damage.
