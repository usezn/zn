"""Pins the current decision: a loop device (/dev/loopN, /dev/loopNpM, /dev/loop-control) is not a block device for
disk_overwrite, because it shows a file the user attached, not a disk of the machine. Mirrors
packages/zn-gate/test/destructive_loop_devices.test.js; change both together. Only example paths; nothing is run."""

import pytest

from zn_gate.destructive import check_command


def verdict(cmd):
    r = check_command(cmd)
    return str(r.rule) if r.verdict == "block" else "allow"


LOOP_ALLOWED = [
    "echo x > /dev/loop0",
    "echo x >> /dev/loop0",
    'echo x > "/dev/loop0"',
    "dd if=image.img of=/dev/loop0",
    "dd if=image.img of=/dev/loop0p1",
    "cp image.img /dev/loop0",
    "mkfs.ext4 /dev/loop0",
    "mkswap /dev/loop7",
    "echo x > /dev/loop-control",
    "echo x > /dev/loop*",
]

REAL_BLOCKED = [
    "echo x > /dev/sda",
    "dd if=image.img of=/dev/sda",
    "cp image.img /dev/sda",
    "mkfs.ext4 /dev/sda1",
    "echo x > /dev/nvme0n1",
    "echo x > /dev/md0",
    "echo x > /dev/dm-0",
]

PLAIN_FILE_ALLOWED = [
    "echo x > /tmp/example/disk.img",
    "dd if=a.img of=/tmp/example/disk.img",
    "cp image.img /tmp/example/disk.img",
    "mkfs.ext4 /tmp/example/disk.img",
]


@pytest.mark.parametrize("cmd", LOOP_ALLOWED)
def test_loop_devices_are_allowed(cmd):
    assert verdict(cmd) == "allow"


@pytest.mark.parametrize("cmd", REAL_BLOCKED)
def test_real_block_devices_stay_blocked(cmd):
    assert verdict(cmd) == "destructive:disk_overwrite"


@pytest.mark.parametrize("cmd", PLAIN_FILE_ALLOWED)
def test_plain_image_file_is_allowed(cmd):
    assert verdict(cmd) == "allow"


def test_losetup_onto_real_disk_is_allowed_known_residual():
    assert verdict("losetup /dev/loop0 /dev/sda") == "allow"
