"""A block device is found whatever the spelling of its path: repeated slashes, "." and ".." segments.
Mirrors packages/zn-gate/test/destructive_block_device_paths.test.js. Example device names only; nothing is run."""

import pytest

from zn_gate.destructive import check_command

SPELLINGS = ["/dev/./sda", "//dev/sda", "/dev//sda", "/dev/../dev/sda", "/dev/./././sda", "///dev///sda", "/./dev/sda", "/dev/null/../sda", "/../dev/sda"]
# Backport to v1.18.0: only the forms 1.18.0 already reads as disk writers; tee, parted, sgdisk, curl -o and wget -O
# onto a device are separate shapes that came later.
FORMS = [
    "dd if=/dev/zero of={d}",
    "echo x > {d}",
    "echo x >> {d}",
    "mkfs.ext4 {d}",
    "wipefs -a {d}",
    "shred -n1 {d}",
]
ALLOW = ["/dev/null", "/dev/stdout", "/dev/./null", "//dev/null", "/dev/../dev/stdout", "/dev/fd/1", "/dev/./zero"]
ALLOW_FORMS = ["echo x > {d}", "dd if=/dev/zero of={d} count=1"]


@pytest.mark.parametrize("d", SPELLINGS + ["/dev/sda"])
@pytest.mark.parametrize("f", FORMS)
def test_block_device_spellings_refused(d, f):
    cmd = f.format(d=d)
    assert check_command(cmd).verdict == "block", cmd


@pytest.mark.parametrize("d", ALLOW)
@pytest.mark.parametrize("f", ALLOW_FORMS)
def test_non_device_targets_allowed(d, f):
    cmd = f.format(d=d)
    assert check_command(cmd).verdict != "block", cmd
