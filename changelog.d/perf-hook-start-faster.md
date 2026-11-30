### Changed
- The hook starts faster. A call of `zn hook <agent>` (the form a project install uses) loads only the hook runner and no longer the modules of the other commands, and it enables the compile cache. The hook's decisions are unchanged.
