### Changed
- Hook calls start about 2 to 3 milliseconds faster (about 3 percent of a typical call): the main hook file is now served from the compile cache like the rest of the code, and the agent adapters no longer load the installer code on every call. Verdicts are unchanged
