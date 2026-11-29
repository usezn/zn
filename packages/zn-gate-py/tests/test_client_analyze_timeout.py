"""
The analyze call waits 6 s by default, and an aborted call is reported as one the service may still have counted.
A local server that answers late stands in for the gate; nothing leaves the machine.
"""

import http.server
import inspect
import json
import threading
import time
import unittest

from zn_gate import client

KEY = "zn_test_" + "notarealkey_0000"


class _Slow(http.server.BaseHTTPRequestHandler):
    delay = 1.0

    def log_message(self, *a):
        pass

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n:
            self.rfile.read(n)
        time.sleep(self.delay)
        body = json.dumps({"verdict": "allow"}).encode()
        try:
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except OSError:
            pass


class TestAnalyzeTimeout(unittest.TestCase):
    def setUp(self):
        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Slow)
        self.httpd.daemon_threads = True
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.url = "http://127.0.0.1:%d/v30/analyze" % self.httpd.server_address[1]

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()

    def test_default_is_six_seconds(self):
        self.assertEqual(client.ANALYZE_TIMEOUT, 6.0)
        self.assertEqual(inspect.signature(client.analyze_cloud).parameters["timeout"].default, 6.0)

    def test_aborted_call_is_reported_as_possibly_counted(self):
        with self.assertRaises(client.CloudTimeoutError) as cm:
            client.analyze_cloud("The quarterly report lists the shipping dates.", KEY, self.url, timeout=0.2)
        self.assertIsInstance(cm.exception, TimeoutError)
        self.assertTrue(cm.exception.may_have_been_processed)
        self.assertIn("may still have been processed and counted", str(cm.exception))

    def test_answer_inside_the_wait_is_returned(self):
        res = client.analyze_cloud("The quarterly report lists the shipping dates.", KEY, self.url, timeout=3.0)
        self.assertEqual(res["verdict"], "allow")


if __name__ == "__main__":
    unittest.main()
