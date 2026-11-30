### Fixed
- Changes in the policy folder are now coalesced: a burst of writes to one policy file causes one reload after the folder has been quiet for 200 ms, and a deletion is applied at once instead of waiting behind queued reloads.
