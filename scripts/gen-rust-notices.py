#!/usr/bin/env python3
"""Generate THIRD_PARTY_NOTICES-rust.md from Cargo.lock.

Lists the Rust crates that are linked into the zn binary (normal dependencies only:
no dev, build or proc-macro crates) for the platforms zn supports, with the licence
and the licence texts the crates ship. Uses `cargo metadata --locked`, so it never
changes Cargo.lock. Only the standard library of Python is needed.

Usage:
  python3 scripts/gen-rust-notices.py            write THIRD_PARTY_NOTICES-rust.md
  python3 scripts/gen-rust-notices.py --check    fail when the file is out of date
"""
import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "THIRD_PARTY_NOTICES-rust.md"
TARGETS = [
    "x86_64-unknown-linux-gnu",
    "aarch64-unknown-linux-gnu",
    "x86_64-unknown-linux-musl",
    "aarch64-unknown-linux-musl",
    "x86_64-apple-darwin",
    "aarch64-apple-darwin",
    "x86_64-pc-windows-msvc",
    "aarch64-pc-windows-msvc",
]
LICENSE_FILE = re.compile(r"^(licen[sc]e|copying|unlicense|notice|copyright)([-_. ].*)?$", re.I)
# Documentation of the licence and unrelated files that match the pattern above.
SKIP_SUFFIX = (".rs", ".toml", ".json", ".yml", ".yaml", ".sh", ".py")


def allowed_ids():
    """Licence ids from deny.toml: the allow list and the per-crate exceptions."""
    text = (ROOT / "deny.toml").read_text(encoding="utf-8")
    ids = set()
    for block in re.findall(r"allow\s*=\s*\[(.*?)\]", text, re.S):
        ids.update(re.findall(r'"([^"]+)"', block))
    return ids


def expr_ok(expr, ok):
    """True when the SPDX expression is satisfied by the allowed ids (OR: any, AND: all)."""
    expr = expr.replace("/", " OR ")
    tokens = re.findall(r"\(|\)|[^\s()]+", expr)
    pos = 0

    def parse_or():
        nonlocal pos
        res = parse_and()
        while pos < len(tokens) and tokens[pos].upper() == "OR":
            pos += 1
            res = parse_and() or res
        return res

    def parse_and():
        nonlocal pos
        res = parse_atom()
        while pos < len(tokens) and tokens[pos].upper() == "AND":
            pos += 1
            res = parse_atom() and res
        return res

    def parse_atom():
        nonlocal pos
        tok = tokens[pos]
        pos += 1
        if tok == "(":
            res = parse_or()
            pos += 1
            return res
        if pos < len(tokens) and tokens[pos].upper() == "WITH":
            tok = tok + " WITH " + tokens[pos + 1]
            pos += 2
        return tok in ok

    return parse_or()


def metadata(target):
    out = subprocess.run(
        ["cargo", "metadata", "--locked", "--format-version", "1", "--filter-platform", target],
        cwd=ROOT, check=True, capture_output=True, text=True,
    ).stdout
    return json.loads(out)


def linked(meta):
    """Ids of the registry packages reachable from the root through normal dependencies."""
    pk = {p["id"]: p for p in meta["packages"]}
    nodes = {n["id"]: n for n in meta["resolve"]["nodes"]}
    seen, todo = set(), [meta["resolve"]["root"]]
    while todo:
        cur = todo.pop()
        if cur in seen:
            continue
        seen.add(cur)
        for dep in nodes[cur]["deps"]:
            if not any(k["kind"] is None for k in dep["dep_kinds"]):
                continue
            tgt = pk[dep["pkg"]]
            if any("proc-macro" in t["kind"] for t in tgt["targets"]):
                continue
            todo.append(dep["pkg"])
    root = meta["resolve"]["root"]
    return {pk[i]["id"]: pk[i] for i in seen if i != root and pk[i]["source"]}


def read_text(path):
    data = path.read_bytes().decode("utf-8", errors="replace")
    lines = [ln.rstrip() for ln in data.replace("\r\n", "\n").replace("\r", "\n").split("\n")]
    return "\n".join(lines).strip("\n") + "\n"


def license_files(pkg):
    base = Path(pkg["manifest_path"]).parent
    found = []
    for path in sorted(base.rglob("*")):
        if not path.is_file() or path.name.lower().endswith(SKIP_SUFFIX):
            continue
        rel = path.relative_to(base)
        if len(rel.parts) > 2 or not LICENSE_FILE.match(path.name):
            continue
        found.append(rel.as_posix())
    return base, found


def build():
    pkgs = {}
    for target in TARGETS:
        for pid, pkg in linked(metadata(target)).items():
            pkgs[(pkg["name"], pkg["version"])] = pkg
    ok = allowed_ids()
    rows, texts, outside, nofile = [], {}, [], []
    for key in sorted(pkgs):
        pkg = pkgs[key]
        lic = pkg["license"] or "(none declared)"
        if not pkg["license"] or not expr_ok(lic, ok):
            outside.append("%s %s: %s" % (key[0], key[1], lic))
        base, files = license_files(pkg)
        if not files:
            nofile.append("%s %s" % key)
        digests = []
        for rel in files:
            text = read_text(base / rel)
            digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
            texts.setdefault(digest, [text, []])[1].append("%s %s" % key)
            digests.append(digest)
        rows.append((key, lic, pkg.get("repository") or "", digests))
    order = {d: i + 1 for i, d in enumerate(sorted(texts, key=lambda d: (texts[d][1][0], d)))}
    lines = [
        "# Third-party notices: Rust crates",
        "",
        "Generated by `scripts/gen-rust-notices.py` from `Cargo.lock`. Do not edit by hand: change `Cargo.lock` or the script and run it again.",
        "",
        "The Rust crate `zn` (`src/`) links the crates below (normal dependencies, no dev, build or proc-macro crates) on Linux (glibc and musl), macOS and Windows, x86_64 and aarch64. Each crate stays under its own licence, shown in the table; where a crate offers a choice (`OR`), you may use it under either. The licence texts the crates ship follow the table. The `zn` code itself is under the MIT License (see `LICENSE`).",
        "",
        "The npm package and the PyPI package ship the JavaScript code and the static `zn-hook-launcher` program, which uses the Rust standard library only; the crates below are not part of them.",
        "",
        "%d crates." % len(rows),
        "",
        "| Crate | Version | License | Source | Texts |",
        "|---|---|---|---|---|",
    ]
    for (name, ver), lic, repo, digests in rows:
        nums = ", ".join("T%d" % order[d] for d in digests) if digests else "none shipped"
        lines.append("| %s | %s | %s | %s | %s |" % (name, ver, lic.replace("|", "/"), repo, nums))
    if nofile:
        lines += ["", "Crates that ship no licence file (the licence above is the one declared in their `Cargo.toml`): " + ", ".join(nofile) + ".", ""]
    lines += ["", "## Licence texts", ""]
    for digest in sorted(texts, key=lambda d: order[d]):
        text, users = texts[digest]
        lines += ["### T%d" % order[digest], "", "Shipped by: " + ", ".join(users), "", "```text", text.rstrip("\n"), "```", ""]
    return "\n".join(lines), outside, nofile


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    body, outside, nofile = build()
    for o in outside:
        print("licence not covered by deny.toml: " + o, file=sys.stderr)
    if args.check:
        have = OUT.read_text(encoding="utf-8") if OUT.exists() else ""
        if have != body:
            print(
                "THIRD_PARTY_NOTICES-rust.md is out of date: Cargo.lock (or the generator) changed.\n"
                "Run `python3 scripts/gen-rust-notices.py` and commit the result.",
                file=sys.stderr,
            )
            return 1
        print("THIRD_PARTY_NOTICES-rust.md is up to date.")
        return 0
    with open(OUT, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(body)
    print("wrote %s (%d bytes); %d crates without licence file" % (OUT.name, len(body), len(nofile)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
