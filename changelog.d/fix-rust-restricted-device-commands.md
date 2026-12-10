### Fixed
- The restricted-commands rule of the Rust gateway now also blocks `mke2fs`, `mkswap`, `blkdiscard`, `init 0` and `init 6`, a write to a raw disk device such as `> /dev/sda`, the classic fork bomb, and a Unicode line separator in front of `reboot`.
