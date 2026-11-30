### Fixed
- A blocked call now raises its `GuardBlockError` across processes: it can be pickled and copied, so `ProcessPoolExecutor` and `multiprocessing.Pool` no longer fail with a broken pool or hang when a guarded function blocks.
- A guarded generator or async generator function is still a generator function for `inspect` (and so for frameworks that check it); a call blocked in its arguments now raises when the stream is first read. A fork in the middle of a check no longer leaves the child thinking a check is still running.
