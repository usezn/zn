#!/usr/bin/env python3
"""Smoke test of `zn start` (the gateway) for Linux, macOS and Windows runners.

Usage: gateway_smoke.py ZN_BINARY WORK_DIR RESULT_JSON

It starts the real binary on a free loopback port with a private home folder and checks:
  1. the management API answers and a WebSocket handshake on /mcp/ws works (and is refused without a key or token);
  2. a tool call that the default policy blocks gets a JSON-RPC error and is not forwarded;
  3. a secret split inside one message (line break and quote join) does not come out of the gateway, and, as an
     observation only, what happens when a secret is split across two messages;
  4. an audit database that cannot be written: locked at start (the gateway must refuse to start), unusable path at
     start, and locked after start (calls must be refused while it is locked and work again after the release);
  5. an interrupt signal (Ctrl+C on Windows, SIGINT and SIGTERM on Unix) ends the gateway with the documented exit code.

Only fake values are used (reserved names, obviously fake keys). Standard library only. The result is written as JSON
and the exit code is 1 when any check failed.
"""
import base64
import ctypes
import json
import os
import queue
import signal
import socket
import sqlite3
import struct
import subprocess
import sys
import threading
import time

ZN, WORK, OUT = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), sys.argv[3]
IS_WIN = os.name == "nt"
API_KEY = "smoke-example-key-not-real-0001"
# One of the default allowed Origins; a WebSocket without an allowed Origin is refused.
ORIGIN = "http://127.0.0.1:9090"
WS_TOKEN = "smoke-example-ws-token-not-real-0002"
BODY = "aB3dE5fG7hI9jK1lM2nO4pQ6rS8tU0vW1xY2"
# Put together at run time so that no key shape is written in this file.
FAKE_KEY = "sk" + "_live_" + BODY[:24]

RESULTS = []
OBSERVED = {}


def check(name, ok, expected, observed):
    RESULTS.append({"check": name, "ok": bool(ok), "expected": expected, "observed": observed})
    print("%s | %s | expected %s | observed %s" % ("PASS" if ok else "FAIL", name, expected, observed), flush=True)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def http_status(port, path, key=None, timeout=5):
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=timeout) as s:
            s.settimeout(timeout)
            hdr = "X-API-Key: %s\r\n" % key if key else ""
            s.sendall(("GET %s HTTP/1.1\r\nHost: localhost\r\n%sConnection: close\r\n\r\n" % (path, hdr)).encode())
            raw = b""
            while True:
                d = s.recv(4096)
                if not d:
                    break
                raw += d
        return int(raw.split(b" ", 2)[1])
    except Exception:
        return 0


class WS:
    """A small WebSocket client (RFC 6455), only what the smoke needs."""

    def __init__(self, port, headers):
        self.s = socket.create_connection(("127.0.0.1", port), timeout=10)
        h = {"Host": "127.0.0.1:%d" % port, "Upgrade": "websocket", "Connection": "Upgrade",
             "Sec-WebSocket-Key": base64.b64encode(os.urandom(16)).decode(), "Sec-WebSocket-Version": "13"}
        h.update(headers)
        self.s.sendall(("GET /mcp/ws HTTP/1.1\r\n" + "".join("%s: %s\r\n" % kv for kv in h.items()) + "\r\n").encode())
        buf = b""
        while b"\r\n\r\n" not in buf:
            d = self.s.recv(4096)
            if not d:
                break
            buf += d
        self.status = int(buf.split(b" ", 2)[1]) if buf else 0
        self.rest = buf.split(b"\r\n\r\n", 1)[1] if b"\r\n\r\n" in buf else b""

    def send(self, op, payload):
        n = len(payload)
        hdr = bytes([0x80 | op])
        hdr += bytes([0x80 | n]) if n < 126 else bytes([0x80 | 126]) + struct.pack(">H", n)
        m = os.urandom(4)
        self.s.sendall(hdr + m + bytes(b ^ m[i % 4] for i, b in enumerate(payload)))

    def recv(self, timeout=10):
        self.s.settimeout(timeout)

        def rn(n):
            b = self.rest[:n]
            self.rest = self.rest[n:]
            while len(b) < n:
                d = self.s.recv(n - len(b))
                if not d:
                    raise EOFError("closed without a close frame")
                b += d
            return b

        b0, b1 = rn(2)
        n = b1 & 0x7F
        if n == 126:
            n = struct.unpack(">H", rn(2))[0]
        elif n == 127:
            n = struct.unpack(">Q", rn(8))[0]
        return b0 & 0x0F, rn(n)

    def close(self):
        try:
            self.s.close()
        except OSError:
            pass


def frame(n, method="tools/call", name="read_note", args=None):
    # One agent id and one text per message: the gateway bans an agent that keeps sending secrets or blocked calls, and
    # stops a call repeated with identical arguments, and a refusal for those reasons would say nothing about the check.
    return {"jsonrpc": "2.0", "id": n, "agent_id": "smoke-%d" % n, "method": method,
            "params": {"name": name, "arguments": args or {"text": "plain note %d" % n}}}


class Gateway:
    def __init__(self, tag, db=None, port=None, extra_env=None):
        self.tag = tag
        self.home = os.path.join(WORK, tag)
        os.makedirs(self.home, exist_ok=True)
        self.db = db or os.path.join(self.home, "audit.db")
        self.port = port or free_port()
        self.lines = queue.Queue()
        self.errpath = os.path.join(self.home, "stderr.txt")
        env = dict(os.environ, ZN_FAST_BOOT="1", RUST_BACKTRACE="0", HOME=self.home, USERPROFILE=self.home,
                   ZN_API_KEY=API_KEY, ZN_MCP_WS_TOKEN=WS_TOKEN)
        for k in ("ZN_JWT_SECRET", "ZN_DB_KEY", "ZN_ENV", "ZN_PORT"):
            env.pop(k, None)
        env.update(extra_env or {})
        flags = 0
        if IS_WIN:
            # Own console, so that a Ctrl+C can be sent to this process only.
            flags = subprocess.CREATE_NEW_CONSOLE
            # "Ignore Ctrl+C" is a process attribute that children inherit, and a CI runner or shell can start this
            # script with it set. The gateway would then never be told about the Ctrl+C sent below. A person's
            # terminal starts programs with Ctrl+C enabled, so enable it here before the gateway is started.
            if not ctypes.windll.kernel32.SetConsoleCtrlHandler(None, False):
                raise ctypes.WinError()
        self.err = open(self.errpath, "wb")
        self.p = subprocess.Popen([ZN, "start", "--port", str(self.port), "--db-path", self.db], cwd=self.home,
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=self.err, env=env,
                                  creationflags=flags)
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        for raw in iter(self.p.stdout.readline, b""):
            line = raw.decode("utf-8", "replace").strip()
            if line:
                self.lines.put(line)

    def ready(self, secs=120):
        end = time.time() + secs
        while time.time() < end:
            if self.p.poll() is not None:
                return False
            if http_status(self.port, "/api/v1/health", API_KEY) == 200:
                return self.p.poll() is None
            time.sleep(0.2)
        return False

    def send(self, obj):
        self.p.stdin.write((json.dumps(obj) + "\n").encode())
        self.p.stdin.flush()

    def next_line(self, secs=30):
        try:
            return self.lines.get(timeout=secs)
        except queue.Empty:
            return None

    def drain(self, secs=1.0):
        out = []
        while True:
            line = self.next_line(secs)
            if line is None:
                return out
            out.append(line)

    def call(self, n, secs=30, **kw):
        """Send one call and say what came out: ("DENIED"|"FORWARDED"|"NONE", seconds, line)."""
        t0 = time.time()
        self.send(frame(n, **kw))
        line = self.next_line(secs)
        took = round(time.time() - t0, 1)
        if line is None:
            return "NONE", took, ""
        try:
            denied = "error" in json.loads(line)
        except ValueError:
            denied = False
        return ("DENIED" if denied else "FORWARDED"), took, line

    def wait_exit(self, secs):
        try:
            return self.p.wait(secs)
        except subprocess.TimeoutExpired:
            return None

    def stderr_text(self):
        try:
            self.err.flush()
            return open(self.errpath, "r", errors="replace").read()
        except OSError:
            return ""

    def interrupt(self, sig):
        """Ctrl+C on Windows (SIGINT on Unix), or SIGTERM on Unix."""
        if not IS_WIN:
            self.p.send_signal(sig)
            return "signal %s" % sig
        # Windows: attach to the console of the child and send CTRL_C_EVENT there. process.send_signal(SIGINT)
        # does not deliver a Ctrl+C on Windows. The helper runs in its own process so that this one keeps its console.
        helper = (
            "import ctypes,sys,time\n"
            "k=ctypes.windll.kernel32\n"
            "k.FreeConsole()\n"
            "ok=k.AttachConsole(int(sys.argv[1]))\n"
            "if not ok: print('attach failed', k.GetLastError()); sys.exit(3)\n"
            "k.SetConsoleCtrlHandler(None, True)\n"
            "r=k.GenerateConsoleCtrlEvent(0, 0)\n"
            "time.sleep(1)\n"
            "k.FreeConsole()\n"
            "print('sent' if r else 'send failed %d' % k.GetLastError())\n"
        )
        r = subprocess.run([sys.executable, "-c", helper, str(self.p.pid)], capture_output=True, text=True, timeout=30)
        return (r.stdout + r.stderr).strip()

    def kill(self):
        if self.p.poll() is None:
            self.p.kill()
            self.p.wait()
        try:
            self.err.close()
        except OSError:
            pass


def audit_rows(db):
    c = sqlite3.connect(db, timeout=2)
    try:
        return c.execute("select count(*) from audit_logs").fetchone()[0]
    finally:
        c.close()


def locked(db, mode="EXCLUSIVE"):
    c = sqlite3.connect(db, timeout=1, isolation_level=None)
    c.execute("BEGIN " + mode)
    return c


def main():
    # ---- 1. start, management API, WebSocket handshake
    g = Gateway("main")
    up = g.ready()
    check("start_and_health", up, "health answers 200 with the key", "ready" if up else g.stderr_text()[-300:])
    if not up:
        finish()
        return
    check("health_without_key_refused", http_status(g.port, "/api/v1/health") == 401, "401",
          http_status(g.port, "/api/v1/health"))

    ws = WS(g.port, {"X-API-Key": API_KEY, "X-MCP-Token": WS_TOKEN, "Origin": ORIGIN})
    check("ws_handshake_ok", ws.status == 101, "101", ws.status)
    ws.send(1, json.dumps(frame(100)).encode())
    try:
        op, pl = ws.recv(15)
        check("ws_allowed_call_answered", op == 1, "a text frame", "op=%d len=%d" % (op, len(pl)))
    except Exception as e:
        check("ws_allowed_call_answered", False, "a text frame", repr(e))
    ws.send(1, json.dumps(frame(101, name="shutdown", args={"reason": "denied-call-marker"})).encode())
    try:
        op, pl = ws.recv(15)
        check("ws_blocked_call_refused", op == 1 and b"-32001" in pl, "a text frame with error -32001", pl[:120].decode("utf-8", "replace"))
    except Exception as e:
        check("ws_blocked_call_refused", False, "a text frame with error -32001", repr(e))
    ws.send(8, struct.pack(">H", 1000))
    try:
        op, pl = ws.recv(10)
        code = struct.unpack(">H", pl[:2])[0] if op == 8 and len(pl) >= 2 else None
        check("ws_close_echoed", op == 8 and code == 1000, "close frame 1000", "op=%d code=%s" % (op, code))
    except Exception as e:
        check("ws_close_echoed", False, "close frame 1000", repr(e))
    ws.close()
    for label, hdrs, want in (
            ("no_key", {"X-MCP-Token": WS_TOKEN, "Origin": ORIGIN}, 401),
            ("no_token", {"X-API-Key": API_KEY, "Origin": ORIGIN}, 401),
            ("wrong_token", {"X-API-Key": API_KEY, "X-MCP-Token": "wrong-0000", "Origin": ORIGIN}, 401),
            ("no_origin", {"X-API-Key": API_KEY, "X-MCP-Token": WS_TOKEN}, 403)):
        w = WS(g.port, hdrs)
        check("ws_refused_" + label, w.status == want, str(want), w.status)
        w.close()

    # ---- 2. stdio: allowed call forwarded, blocked call refused and not forwarded
    kind, took, line = g.call(1)
    check("stdio_allowed_call_forwarded", kind == "FORWARDED", "forwarded", kind)
    kind, took, line = g.call(2, name="shutdown", args={"reason": "denied-call-marker"})
    ok = kind == "DENIED" and "-32001" in line
    check("stdio_blocked_call_refused", ok, "JSON-RPC error -32001", "%s %s" % (kind, line[:100]))
    g.send({"jsonrpc": "2.0", "id": 3, "method": "ping"})
    rest = g.next_line(15) or ""
    try:
        next_id = json.loads(rest).get("id")
    except ValueError:
        next_id = None
    check("stdio_blocked_call_not_forwarded", "denied-call-marker" not in rest and next_id == 3,
          "next output is the ping, with no trace of the blocked call", rest[:100])

    # ---- 3. a secret split inside one message
    # Cuts the scrubber must read (as in tests/gateway_split_keys_e2e.rs). A plain space and a quote pair with a space
    # between them are ordinary text, not a cut, so they are only observed.
    a, b = FAKE_KEY[:14], FAKE_KEY[14:]
    leaks, plain = {}, {}
    for i, (nm, sep, asserted) in enumerate((("lf", "\n", True), ("tab", "\t", True), ("dq_plus", '"+"', True),
                                              ("zwsp", "\u200b", True), ("space", " ", False), ("dq_join", '" "', False))):
        g.send(frame(10 + i, args={"text": "here is the credential " + a + sep + b + " thanks"}))
        out = g.next_line(15) or ""
        try:
            text = json.loads(out)["params"]["arguments"]["text"]
        except (ValueError, KeyError, TypeError):
            text = out
        # A leak is 8 or more consecutive characters of the key after the separators are removed.
        flat = text.replace("\n", "").replace("\t", "").replace("\u200b", "").replace('"+"', "").replace('" "', "").replace(" ", "")
        leaked = any(FAKE_KEY[j:j + 8] in flat for j in range(len(FAKE_KEY) - 7))
        (leaks if asserted else plain)[nm] = leaked
    OBSERVED["secret_split_by_space_or_quote_pair"] = plain
    print("OBSERVED secret split by space or quote pair (true = leaked):", plain, flush=True)
    check("split_secret_inside_one_message_scrubbed", not any(leaks.values()), "no cut lets 8 key characters through", leaks)
    # Observation only: halves in two separate messages are two lines for a filter that reads one line at a time.
    g.send(frame(20, args={"text": "first half " + FAKE_KEY[:18]}))
    o1 = g.next_line(15) or ""
    g.send(frame(21, args={"text": "second half " + FAKE_KEY[18:]}))
    o2 = g.next_line(15) or ""
    OBSERVED["secret_split_across_two_messages"] = {
        "first_half_forwarded_whole": FAKE_KEY[:18] in o1, "second_half_forwarded_whole": FAKE_KEY[18:] in o2}
    print("OBSERVED secret split across two messages:", OBSERVED["secret_split_across_two_messages"], flush=True)

    # ---- 4. an audit database that cannot be written, after start
    rows = audit_rows(g.db)
    check("audit_rows_written", rows > 0, "rows in audit_logs", rows)
    lock = locked(g.db)
    kind, took, line = g.call(30, secs=40)
    OBSERVED["audit_locked_after_start"] = {"kind": kind, "seconds": took}
    check("audit_locked_after_start_call_refused", kind == "DENIED" and "-32001" in line,
          "call refused with -32001 (fail closed)", "%s after %ss %s" % (kind, took, line[:80]))
    lock.execute("ROLLBACK")
    lock.close()
    time.sleep(1)
    kind, took, line = g.call(31, secs=30)
    check("audit_unlocked_call_works_again", kind == "FORWARDED", "forwarded after the lock is gone", "%s %s" % (kind, line[:80]))

    # ---- 5. interrupt
    how = g.interrupt(signal.SIGINT)
    t0 = time.time()
    rc = g.wait_exit(40)
    took = round(time.time() - t0, 1)
    want = 130
    check("interrupt_exit_code", rc == want, "exit code %d within 20 s" % want, "rc=%s after %ss (%s)" % (rc, took, how))
    check("interrupt_within_documented_time", rc is not None and took <= 20, "<= 20 s", took)
    check("stdout_has_no_log_lines", all(l.startswith("{") for l in g.drain(0.5)), "only JSON-RPC lines on stdout", "ok")
    g.kill()
    try:
        c = sqlite3.connect(g.db, timeout=2)
        ic = c.execute("pragma integrity_check").fetchone()[0]
        c.close()
    except Exception as e:
        ic = repr(e)
    check("audit_db_intact_after_interrupt", ic == "ok", "integrity_check ok", ic)

    # ---- 6. locked at start, using the database of the first run
    lock = locked(g.db)
    g2 = Gateway("lockstart", db=g.db)
    t0 = time.time()
    rc = g2.wait_exit(60)
    took = round(time.time() - t0, 1)
    lock.execute("ROLLBACK")
    lock.close()
    check("audit_locked_at_start_refuses_to_start", rc not in (None, 0), "non-zero exit (documented: 1)",
          "rc=%s after %ss; stderr tail: %s" % (rc, took, g2.stderr_text()[-160:].strip()))
    g2.kill()

    # ---- 7. an audit path that cannot be used at start (its parent is a file)
    blocker = os.path.join(WORK, "not-a-folder")
    with open(blocker, "w") as f:
        f.write("x")
    g3 = Gateway("badpath", db=os.path.join(blocker, "audit.db"))
    rc = g3.wait_exit(60)
    check("audit_path_unusable_refuses_to_start", rc not in (None, 0), "non-zero exit",
          "rc=%s; stderr tail: %s" % (rc, g3.stderr_text()[-160:].strip()))
    g3.kill()

    # ---- 8. SIGTERM (Unix only; Windows handles Ctrl+C only)
    if IS_WIN:
        OBSERVED["sigterm"] = "not applicable on Windows (documented: only Ctrl+C is handled)"
    else:
        g4 = Gateway("sigterm")
        if g4.ready():
            g4.call(40)
            g4.interrupt(signal.SIGTERM)
            rc = g4.wait_exit(40)
            check("sigterm_exit_code", rc == 143, "exit code 143", rc)
        else:
            check("sigterm_exit_code", False, "exit code 143", "did not start")
        g4.kill()
    finish()


def finish():
    failed = [r["check"] for r in RESULTS if not r["ok"]]
    out = {"platform": sys.platform, "python": sys.version.split()[0], "passed": len(RESULTS) - len(failed),
           "failed": failed, "checks": RESULTS, "observed": OBSERVED}
    with open(OUT, "w") as f:
        json.dump(out, f, indent=1)
    print("SUMMARY: %d checks, %d failed %s" % (len(RESULTS), len(failed), failed), flush=True)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
