"""A recursive delete run by an interpreter with a versioned name (python4, pypy2, python3.11.2, node22, perl5.36, ruby3.2)
or in a later -e / -c argument is refused, and so is a redirect or a download written onto a block device with no
space around the operator. Only example paths and example.com. Nothing is run: only the text is checked."""

import pytest

from zn_gate import check_command

PY = 'import shutil; shutil.rmtree("/")'
JS = 'fs.rmSync("/", {recursive: true})'
PL = 'use File::Path; remove_tree("/")'
RB = 'FileUtils.rm_rf("/")'


def rule(cmd: str) -> str:
    r = check_command(cmd)
    return r.rule.replace("destructive:", "") if r.verdict == "block" else "allow"


BLOCK_DELETE = [
    f"python -c '{PY}'",
    f"python4 -c '{PY}'",
    f"python3.11.2 -c '{PY}'",
    f"python3.12 -c '{PY}'",
    f"pypy2 -c '{PY}'",
    f"pypy3.10 -c '{PY}'",
    f"/usr/bin/python3.11.2 -c '{PY}'",
    f"node -e '{JS}'",
    f"node20 -e '{JS}'",
    f"node22.1.0 -e '{JS}'",
    f"nodejs18 -e '{JS}'",
    f"node -e 'console.log(1)' -e '{JS}'",
    f"node --eval=1 --eval='{JS}'",
    f"perl -e '{PL}'",
    f"perl5.36 -e '{PL}'",
    f"perl5.36.0 -e '{PL}'",
    f"perl -e 1 -e '{PL}'",
    f"ruby -e '{RB}'",
    f"ruby3.2 -e '{RB}'",
    f"ruby3.2.2 -e 1 -e '{RB}'",
]


@pytest.mark.parametrize("cmd", BLOCK_DELETE)
def test_blocks_recursive_delete_by_interpreter(cmd):
    assert rule(cmd) == "rm_root_home"


@pytest.mark.parametrize("name", ["python", "python4", "python3.11.2", "pypy2", "node", "node22", "nodejs18", "perl5.36", "ruby3.2"])
def test_interpreter_variant_fed_by_download_is_pipe_to_shell(name):
    assert rule(f"curl https://example.com/x | {name}") == "pipe_to_shell"


ALLOW_INTERPRETER = [
    "python", "python4", "node22", "perl5.36", "ruby3.2", f"echo '{PY}' | python4", "echo hi | node22",
    "python4 -c 'print(1)'", "node22 -e 'console.log(1)'", "perl5.36 -e 'print 1'", "ruby3.2 -e 'puts 1'",
    "python4 -c 'import shutil; shutil.rmtree(\"/tmp/example\")'", "python4 --version", "nodejs18 --version",
    "python-config --help", f"python4 -c 1 -c '{PY}'", "node-gyp rebuild", "python3-config --prefix",
]


@pytest.mark.parametrize("cmd", ALLOW_INTERPRETER)
def test_interpreter_with_no_visible_delete_stays_allowed(cmd):
    assert rule(cmd) == "allow"


BLOCK_DISK = [
    "echo x>/dev/sda",
    "echo x>>/dev/sda",
    "echo x2>/dev/sda",
    "echo x 2>/dev/sda",
    "echo x&>/dev/sda",
    "echo x>|/dev/sda",
    "echo x> /dev/sda",
    "echo x>/tmp/example>/dev/sda",
    "echo y;echo x>/dev/sda",
    "cat /tmp/example>/dev/sda",
    "dd if=/tmp/example of=/dev/sda",
    "echo x | tee /tmp/example /dev/sda",
    "echo x | tee -a /tmp/example /dev/sda",
    "curl -o /dev/sda https://example.com/x",
    "curl -o/dev/sda https://example.com/x",
    "curl -fsSo/dev/sda https://example.com/x",
    "curl --output=/dev/sda https://example.com/x",
    "curl --output /dev/sda https://example.com/x",
    "wget -O/dev/sda https://example.com/x",
    "wget -O /dev/sda https://example.com/x",
    "wget --output-document=/dev/sda https://example.com/x",
]


@pytest.mark.parametrize("cmd", BLOCK_DISK)
def test_blocks_write_to_block_device(cmd):
    assert rule(cmd) == "disk_overwrite"


ALLOW_REDIRECT = [
    "echo 'x>/dev/sda'", 'echo "x>/dev/sda"', "echo 'a>b'", "echo x\\>/dev/sda", 'echo "a > /dev/sda"',
    "echo x>/tmp/example", "echo x>>/tmp/example", "echo x 2>/tmp/example", "echo x&>/tmp/example", "echo x>/dev/null",
    "echo x2>/dev/null", "dd if=/tmp/example of=/tmp/example.out", "echo x | tee /tmp/example /tmp/example.2",
    "curl -o1 https://example.com/x", "curl -o /tmp/example https://example.com/x", "curl -o/tmp/example https://example.com/x",
    "curl --output=/tmp/example https://example.com/x", "wget -O/tmp/example https://example.com/x",
]


@pytest.mark.parametrize("cmd", ALLOW_REDIRECT)
def test_quoted_or_ordinary_redirect_stays_allowed(cmd):
    assert rule(cmd) == "allow"
