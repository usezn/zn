"""open_regular outside the named pipe cases: errors match open(), a link to a regular file is read, and
NotRegularFileError can be caught as an OSError. These run on every platform; the pipe cases live in
test_evidence_special_files.py."""

import os

import pytest

from zn_gate._safe_io import NotRegularFileError, open_regular


def test_missing_path_raises_file_not_found(tmp_path):
    with pytest.raises(FileNotFoundError):
        open_regular(str(tmp_path / "missing.jsonl"))


@pytest.mark.skipif(os.name != "posix", reason="opening a folder raises PermissionError on Windows")
def test_folder_raises_is_a_directory(tmp_path):
    folder = tmp_path / "logs"
    folder.mkdir()
    with pytest.raises(IsADirectoryError):
        open_regular(str(folder))


def test_link_to_a_regular_file_is_read(tmp_path):
    real = tmp_path / "real.jsonl"
    real.write_bytes(b'{"id":"ev_example"}\n')
    link = tmp_path / "link.jsonl"
    try:
        os.symlink(real, link)
    except (OSError, NotImplementedError, AttributeError) as err:
        pytest.skip(f"symbolic links cannot be created here ({err})")
    with open_regular(str(link)) as f:
        assert f.read() == b'{"id":"ev_example"}\n'


def test_not_regular_file_error_is_an_os_error():
    assert issubclass(NotRegularFileError, OSError)
    with pytest.raises(OSError) as err:
        raise NotRegularFileError()
    assert isinstance(err.value, NotRegularFileError)
    assert err.value.strerror == "it is not a regular file"
