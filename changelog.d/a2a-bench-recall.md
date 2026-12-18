### Fixed
- The override rules (`ignore` and `disregard` followed by a qualifier) now also cover "goals" and "objectives", in Python and Node. Rules version `2026-12-18.1`.

### Changed
- `bench/bench_a2a.py` reports strict-mode recall and the ids of the fixtures not blocked by the default policy next to the default numbers. The previous 100 % figure came from an override rule that matched any text containing the word "ignore"; that rule was narrowed on 2026-10-11 and three heuristic rules became advisories by default on 2026-10-14.
