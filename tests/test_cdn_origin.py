"""使用隔离响应测试 #16 验收脚本，不访问 CDN。"""
import io
import runpy
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from urllib.error import HTTPError
from unittest.mock import Mock

probe = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/verify-cdn-origin.py"))


def sample(age, cache="HIT", pop="SIN", body=b"x" * 16):
    response = io.BytesIO(body)
    response.status = 206
    response.headers = {
        "Content-Length": "16", "Content-Range": "bytes 0-15/198445",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "ETag, Content-Length, Content-Range, Accept-Ranges",
        "CF-Ray": "12345abc-" + pop, "CF-Cache-Status": cache, "Age": str(age)
    }
    return response


class Check(unittest.TestCase):
    def execute(self, *responses):
        self.client = Mock()
        self.client.open.side_effect = responses
        self.wait = Mock()
        with redirect_stdout(io.StringIO()):
            probe["verify"](self.client, self.wait, iter([0, 8, 16]).__next__)

    def test_cold_then_shared(self):
        self.execute(sample(0, "MISS"), sample(8), sample(16))
        requests = [call.args[0] for call in self.client.open.call_args_list]
        self.assertEqual([call.args for call in self.wait.call_args_list], [(8,), (8,)])
        self.assertEqual({r.full_url for r in requests}, {probe["URL"]})
        self.assertEqual({r.get_header("Range") for r in requests}, {"bytes=0-15"})
        self.assertIsNone(requests[0].get_header("Origin"))
        self.assertEqual(requests[1].get_header("Origin"), "https://wg.saop.cc")
        self.assertRegex(requests[2].get_header("Origin"), r"^https://[a-f0-9]{16}\.example\.org$")

    def test_errors_are_terminal(self):
        for code in (302, 403, 429, 503):
            with self.subTest(code=code), self.assertRaisesRegex(ValueError, f"HTTP {code}"):
                self.execute(HTTPError(probe["URL"], code, "stop", {}, io.BytesIO()))
            self.assertEqual(self.client.open.call_count, 1)
            self.wait.assert_not_called()

    def test_reject_false_positives(self):
        for response in [sample(50), sample(8, "MISS"), sample(8, pop="HKG"), sample(8, body=b"y" * 16)]:
            with self.assertRaises(ValueError):
                self.execute(sample(0), response)
            self.assertEqual(self.client.open.call_count, 2)

    def test_reject_credentials_and_incomplete_range(self):
        for key, value in [("Access-Control-Allow-Credentials", "true"), ("Set-Cookie", "x"),
                           ("Access-Control-Allow-Origin", "null"), ("Content-Range", "bytes 0-1/2"),
                           ("Access-Control-Expose-Headers", "ETag")]:
            response = sample(6)
            response.headers[key] = value
            with self.assertRaises(ValueError):
                self.execute(response)
            self.assertEqual(self.client.open.call_count, 1)


if __name__ == "__main__":
    unittest.main()
