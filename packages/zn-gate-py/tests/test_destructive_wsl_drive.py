"""On Linux and WSL, /mnt/<letter> is a Windows drive: a recursive delete of the drive, its system folders or a Windows
user folder is refused as the C:/ spelling is. Made-up commands, never run."""

import pytest

from zn_gate import destructive

BLOCK = ["rm -rf /mnt/c", "rm -rf /mnt/c/", "rm -rf /mnt/c/Windows", "rm -rf /mnt/c/windows/system32", 'rm -rf "/mnt/d/Program Files"',
         'rm -rf "/mnt/c/Program Files (x86)"', "rm -rf /mnt/c/ProgramData", "rm -rf /mnt/c/Users", "rm -rf /mnt/c/Users/w", "rm -rf /mnt/c/Users/w/*"]
ALLOW = ["rm -rf /mnt/c/Users/w/proj/build", "rm -rf /mnt/c/tmp/x", "rm -rf /mnt/c/Windows/Temp/x", "rm -rf /mnt/cdrom", "rm -rf /mnt/data/old"]


@pytest.mark.parametrize("command", BLOCK)
def test_recursive_delete_of_the_windows_drive_through_mnt_is_refused(command):
    assert destructive.check_command(command).verdict == "block", command


@pytest.mark.parametrize("command", ALLOW)
def test_delete_inside_the_drive_or_a_project_is_allowed(command):
    assert destructive.check_command(command).verdict == "allow", command
