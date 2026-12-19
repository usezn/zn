### Fixed
- Python: `rd`, `rmdir`, `del` and `erase` switches written in upper case (`/S`, `/Q`, `/F`, `/A`) are read as switches, as in Node, so a cleanup such as `rd /S /Q build` is no longer blocked as if `/Q` were a folder to delete.
