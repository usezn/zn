### Fixed
- Python: `rd`, `rmdir`, `del` and `erase` switches written in upper case (`/S`, `/Q`, `/F`, `/A`) are read as switches, as in Node, so a cleanup such as `rd /S /Q build` is no longer blocked as if `/Q` were a folder to delete.
- Node: a recursive switch written with a letter that only looks like an s (the long s, U+017F) counts as recursive, as in Python, so `rd` or `Remove-Item` on a protected folder is refused in both packages.
