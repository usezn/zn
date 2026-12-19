#!/usr/bin/env bash
# Tests scripts/check-docs-https.sh on temporary trees. Usage: bash scripts/test-check-docs-https.sh
set -euo pipefail

script="$(cd "$(dirname "$0")" && pwd)/check-docs-https.sh"
work="$(mktemp -d "${TMPDIR:-/tmp}/docs-https-test.XXXXXX")"
trap 'rm -rf "$work"' EXIT
fail=0

# page <tree> [file name]: writes the Markdown read from stdin to <tree>/docs/<file name> (default page.md)
page() {
  mkdir -p "$work/$1/docs"
  cat > "$work/$1/docs/${2:-page.md}"
}

# expect <tree> <exit code>: the check must exit with that code on the tree
expect() {
  local got=0
  bash "$script" "$work/$1" > /dev/null 2>&1 || got=$?
  if [ "$got" != "$2" ]; then
    echo "FAIL $1: exit $got, want $2"
    fail=1
  fi
}

# todo <tree> <exit code> <reason>: a known bug in the script. Prints TODO while the check still
# disagrees with the wanted exit code and never fails the run; prints FIXED once it agrees.
todo() {
  local got=0
  bash "$script" "$work/$1" > /dev/null 2>&1 || got=$?
  if [ "$got" = "$2" ]; then
    echo "FIXED $1: $3 (turn this todo into a plain expect)"
  else
    echo "TODO $1: exit $got, want $2: $3"
  fi
}

page ok <<'EOF'
Use [the guide](https://example.com/guide), http://localhost:8080 or http://127.0.0.1:9090/api.
Inline `curl http://example.org` is not checked.

```sh
curl http://example.org
```

~~~
http://example.org
~~~
EOF
expect ok 0

page plain <<'EOF'
See http://example.org for details.
EOF
expect plain 1

page link <<'EOF'
[the spec](http://example.org/spec)
EOF
expect link 1

page autolink <<'EOF'
<http://example.org>
EOF
expect autolink 1

page after-fence <<'EOF'
```
code
```
http://example.org
EOF
expect after-fence 1

mkdir -p "$work/readme"
echo 'Visit http://example.org' > "$work/readme/README.md"
expect readme 1

# License notice files quote third-party text verbatim: they are skipped, by name only.
page notice NOTICE.md <<'EOF'
This license is also available at:
http://scripts.sil.org/OFL
EOF
expect notice 0

page license LICENSE.md <<'EOF'
See http://example.org/license
EOF
expect license 0

# A notice file does not hide a normal page with a bare link in the same tree.
page notice-and-page NOTICE.md <<'EOF'
http://scripts.sil.org/OFL
EOF
page notice-and-page guide.md <<'EOF'
See http://example.org for details.
EOF
expect notice-and-page 1

# A file that only contains NOTICE in its name is not a license notice.
page notice-like NOTICE-guide.md <<'EOF'
See http://example.org for details.
EOF
expect notice-like 1

# Scheme and host variants: the scheme is case-insensitive, and only the exact loopback hosts are allowed.
page upper-scheme <<'EOF'
See HTTP://example.org for details.
EOF
expect upper-scheme 1

page localhost-suffix <<'EOF'
Use http://localhost.example.com for dev.
EOF
expect localhost-suffix 1

page loopback-suffix <<'EOF'
Use http://127.0.0.1.example.com for dev.
EOF
expect loopback-suffix 1

page ipv6-loopback <<'EOF'
Use http://[::1]:8080 for dev.
EOF
expect ipv6-loopback 1

# A bad link and a good link on the same line: the bad one still fails the page.
page mixed-line <<'EOF'
Try http://localhost:1 and http://example.org too.
EOF
expect mixed-line 1

# Other Markdown forms that carry a link: table cell, image, reference definition, HTML attribute.
page table-cell <<'EOF'
| name | url |
| --- | --- |
| example | http://example.org |
EOF
expect table-cell 1

page image-ref <<'EOF'
![logo](http://example.org/logo.png)
EOF
expect image-ref 1

page ref-def <<'EOF'
[ref]: http://example.org/x
EOF
expect ref-def 1

page html-attr <<'EOF'
<a href="http://example.org">x</a>
EOF
expect html-attr 1

# Fences: a tilde fence is closed only by a tilde fence, and a shorter fence does not close a longer one.
page tilde-fence <<'EOF'
~~~
http://example.org
```
~~~
EOF
expect tilde-fence 0

page longer-fence <<'EOF'
````
```
http://example.org
````
EOF
expect longer-fence 0

# A local host may be followed by ")", ",", "." at the end of a sentence, or a space.
page localhost-paren <<'EOF'
[dev server](http://localhost), then http://127.0.0.1. Or open http://localhost now.
EOF
expect localhost-paren 0

# A host that only starts with "localhost." is remote.
page localhost-dot-domain <<'EOF'
See http://localhost.example.com/page for details.
EOF
expect localhost-dot-domain 1

# Double-backtick code spans are code, not links, including ones that hold a backtick.
page double-backtick <<'EOF'
Run ``curl http://example.org`` once, or ``echo `x` http://example.net``.
EOF
expect double-backtick 0

# Text after a double-backtick span is still checked.
page double-backtick-after <<'EOF'
Run ``make`` then read http://example.org/notes.
EOF
expect double-backtick-after 1

[ "$fail" = 0 ] && echo "docs https link check: tests pass"
exit "$fail"
