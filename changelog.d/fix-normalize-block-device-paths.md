### Security
- The command check now reads block-device targets after resolving repeated slashes and `.` or `..` segments, so `/dev/./sda`, `//dev/sda` and `/dev/../dev/sda` are refused like `/dev/sda` in redirects, `dd of=`, `tee`, `mkfs`, `wipefs`, `shred`, `parted`, `sgdisk`, `curl -o` and `wget -O`.
