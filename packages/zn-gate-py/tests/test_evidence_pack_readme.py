"""evidence_pack.readme_text: the README names the records file that the pack writes, for each output format,
in the Files list and in the checksum commands, with no template placeholder left over. No files are written."""
import pytest

from zn_gate.evidence_pack import PACK_RECORDS_FILE, README_TEMPLATE, readme_text

RECORDS_FILES = ("records.jsonl", "records.ocsf.jsonl")


def _files_line(text):
    lines = [line for line in text.splitlines() if line.startswith("- records")]
    assert len(lines) == 1
    return lines[0]


def test_template_has_both_placeholders():
    assert "{records_file}" in README_TEMPLATE
    assert "{records_line}" in README_TEMPLATE


def test_each_format_maps_to_a_tested_file():
    assert sorted(PACK_RECORDS_FILE.values()) == sorted(RECORDS_FILES)


@pytest.mark.parametrize("records_file", RECORDS_FILES)
def test_no_placeholder_left(records_file):
    text = readme_text(records_file)
    assert "{records_file}" not in text
    assert "{records_line}" not in text


@pytest.mark.parametrize("records_file", RECORDS_FILES)
def test_files_list_names_the_records_file(records_file):
    assert _files_line(readme_text(records_file)).startswith(f"- {records_file}   ")


@pytest.mark.parametrize("records_file", RECORDS_FILES)
def test_checksum_commands_name_the_records_file(records_file):
    lines = readme_text(records_file).splitlines()
    unix = [line for line in lines if "sha256sum" in line]
    windows = [line for line in lines if "Get-FileHash" in line]
    assert len(unix) == 1 and len(windows) == 1
    assert f"sha256sum {records_file} chain.json summary.json controls.md README.txt" in unix[0]
    assert windows[0].rstrip().endswith(f"Get-FileHash -Algorithm SHA256 {records_file}")


def test_jsonl_line_does_not_mention_ocsf():
    line = _files_line(readme_text("records.jsonl"))
    assert line.endswith("the records in the period, one per line, in log order")
    assert "OCSF" not in line
    assert "records.ocsf.jsonl" not in _checksum_block(readme_text("records.jsonl"))


def test_ocsf_line_says_as_ocsf_events():
    line = _files_line(readme_text("records.ocsf.jsonl"))
    assert "as OCSF events" in line
    assert line.endswith("the records in the period as OCSF events, one per line, in log order")


def test_ocsf_checksum_commands_do_not_name_plain_records_file():
    block = _checksum_block(readme_text("records.ocsf.jsonl"))
    assert "records.jsonl" not in block.replace("records.ocsf.jsonl", "")


def _checksum_block(text):
    return "\n".join(line for line in text.splitlines() if "sha256sum" in line or "Get-FileHash" in line)
