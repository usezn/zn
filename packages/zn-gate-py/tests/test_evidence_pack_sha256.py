"""Direct checks for evidence_pack._sha256_file, which hashes a file in 256 KiB reads."""
import hashlib

from zn_gate.evidence_pack import _sha256_file

READ_SIZE = 256 * 1024


def _write(tmp_path, name, content):
    path = tmp_path / name
    path.write_bytes(content)
    return str(path)


def test_sha256_file_empty_file(tmp_path):
    path = _write(tmp_path, "empty.txt", b"")
    expected = hashlib.sha256(b"").hexdigest()
    assert expected == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    assert _sha256_file(path) == expected


def test_sha256_file_short_text(tmp_path):
    path = _write(tmp_path, "abc.txt", b"abc")
    expected = hashlib.sha256(b"abc").hexdigest()
    assert expected == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    assert _sha256_file(path) == expected


def test_sha256_file_needs_three_reads(tmp_path):
    content = b"example.com " * 50000
    assert len(content) == 600000
    assert 2 * READ_SIZE < len(content) <= 3 * READ_SIZE
    path = _write(tmp_path, "large.bin", content)
    assert _sha256_file(path) == hashlib.sha256(content).hexdigest()
