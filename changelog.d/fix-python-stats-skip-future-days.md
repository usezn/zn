### Fixed
- The Python package's `zn-gate stats` now skips days dated more than one day in the future, as the npm package already did. Such days come from a wrong system clock, and before this fix the Python summary counted them while the npm summary did not, so the same stats file showed different totals in the two packages.
