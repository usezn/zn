### Fixed
- A settings backup made by `hooks install` or `hooks uninstall` never replaces an earlier backup. Before, two runs in the same second overwrote the copy of your original file; now the second copy gets a `-2` suffix.
