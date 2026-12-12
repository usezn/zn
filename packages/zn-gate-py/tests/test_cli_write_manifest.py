"""
cli._write_manifest: the file name it writes, the refusal when the manifest already exists (exit 2)
and the message when the manifest cannot be written (exit 1). Only temporary folders and invented values.
"""
import builtins
import json

from zn_gate import cli

CHECK = {
    "total": 2,
    "valid": True,
    "broken_index": None,
    "first_timestamp": "2026-01-01T00:00:00.000Z",
    "last_timestamp": "2026-01-01T00:00:01.000Z",
    "tip_record_hash": "a" * 64,
}


def _export(tmp_path):
    out = tmp_path / "export.jsonl"
    out.write_text('{"example":1}\n', encoding="utf-8")
    return str(out)


def test_writes_output_manifest_json_next_to_the_export(tmp_path, capsys):
    out = _export(tmp_path)
    assert cli._write_manifest(out, "jsonl", CHECK) == 0
    manifest = tmp_path / "export.jsonl.manifest.json"
    assert manifest.is_file()
    data = json.loads(manifest.read_text(encoding="utf-8"))
    assert data["format"] == "jsonl"
    assert data["records"] == 2
    assert data["chain_verified"] is True
    assert capsys.readouterr().err == ""


def test_existing_manifest_is_not_overwritten_and_returns_2(tmp_path, capsys):
    out = _export(tmp_path)
    assert cli._write_manifest(out, "jsonl", CHECK) == 0
    manifest = tmp_path / "export.jsonl.manifest.json"
    before = manifest.read_bytes()
    capsys.readouterr()
    assert cli._write_manifest(out, "jsonl", CHECK) == 2
    err = capsys.readouterr().err
    assert f"{out}.manifest.json already exists or is a link" in err
    assert "does not overwrite it" in err
    assert manifest.read_bytes() == before


def test_write_error_returns_1_with_plain_message(tmp_path, capsys, monkeypatch):
    # _write_manifest creates the file with open(path, "x", ...) (cli.py), so that is the call to fail.
    out = _export(tmp_path)
    real_open = builtins.open
    manifest_opens = []

    def failing_open(path, *args, **kwargs):
        if str(path).endswith(".manifest.json"):
            mode = args[0] if args else kwargs.get("mode")
            manifest_opens.append(mode)
            raise OSError("simulated write failure")
        return real_open(path, *args, **kwargs)

    monkeypatch.setattr(builtins, "open", failing_open)
    assert cli._write_manifest(out, "jsonl", CHECK) == 1
    monkeypatch.undo()
    # The simulated failure really fired, on the exclusive-create open of the manifest.
    assert manifest_opens == ["x"]
    err = capsys.readouterr().err
    assert "zn-gate: the manifest was not written." in err
    assert "simulated write failure" in err
    assert "already exists" not in err
    assert not (tmp_path / "export.jsonl.manifest.json").exists()
