### Changed
- A guarded generator or async generator function is now a generator function for `inspect`, so frameworks that check for one keep working. The behaviour of a blocked one changes: when the arguments are blocked, the call no longer raises `GuardBlockError` at call time; it raises on the first read of the stream. With `on_block="return"`, the stream now ends empty instead of the call returning the fallback object.

### Fixed
- A blocked call now raises its `GuardBlockError` across processes: it can be pickled and copied, so `ProcessPoolExecutor` and `multiprocessing.Pool` no longer fail with a broken pool or hang when a guarded function blocks.
- A fork in the middle of a check no longer leaves the child thinking a check is still running.
