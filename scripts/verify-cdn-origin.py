"""#16 只检查已公开的 onsyuri.js 前 16 字节。默认不联网。"""
import argparse
import hashlib
import json
import re
import secrets
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener

URL = "https://cdn.galgame.ing/f344e30c2d8bc02bf9aff072fab4ace79aa592c7d609c03e92b6ed6a47ffcee0.bin"
EXPOSE = {"content-range", "accept-ranges", "etag", "content-length"}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def verify(opener, wait=time.sleep, clock=time.monotonic):
    previous = None
    for origin in (None, "https://wg.saop.cc", f"https://{secrets.token_hex(8)}.example.org"):
        if previous:
            wait(8)
        headers = {"User-Agent": "WVN-CDN-Check/1.0", "Range": "bytes=0-15", "Accept-Encoding": "identity"}
        if origin:
            headers["Origin"] = origin
        request = Request(URL, headers=headers)
        try:
            response = opener.open(request, timeout=15)
        except HTTPError as err:
            response = err
        with response:
            h = response.headers
            now = clock()
            ray = h.get("CF-Ray", "")
            status = h.get("CF-Cache-Status", "")
            print(json.dumps(dict(origin=origin, code=response.status, ray=ray, cache=status,
                                  age=h.get("Age"), vary=h.get("Vary"), range=h.get("Content-Range"))), flush=True)
            if response.status != 206:
                raise ValueError(f"HTTP {response.status}，停止，不重试")
            if h.get("Content-Range") != "bytes 0-15/198445" or h.get("Content-Length") != "16":
                raise ValueError("Range 不符")
            if h.get("Access-Control-Allow-Origin") != "*" or h.get("Access-Control-Allow-Credentials") or h.get("Set-Cookie"):
                raise ValueError("公开 CORS 或凭据头不符")
            exposed = {v.strip().lower() for v in h.get("Access-Control-Expose-Headers", "").split(",")}
            if not EXPOSE.issubset(exposed):
                raise ValueError("跨域可见响应头不完整")
            data = response.read(17)
            if len(data) != 16 or not re.fullmatch(r"[0-9a-fA-F]+-[A-Z0-9]{3}", ray):
                raise ValueError("正文长度或 CF-Ray 不符")
            pop = ray.rsplit("-", 1)[1]
            cold = previous is None and status == "MISS"
            if not cold and (status != "HIT" or not h.get("Age", "").isdigit()):
                raise ValueError("未命中或缺失 Age，停止并核对缓存规则")
            age = 0 if cold else int(h["Age"])
            if previous:
                last_pop, last_data, last_age, last_time = previous
                if pop != last_pop or data != last_data:
                    raise ValueError("机房变化或响应片段不一致")
                if abs(age - last_age - (now - last_time)) > 3:
                    raise ValueError("Age 不连续，请核对缓存键")
            previous = (pop, data, age, now)
    print("同机房三个 Range 样本通过，片段 SHA-256", hashlib.sha256(data).hexdigest())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="域名方确认后才执行真实请求")
    if not parser.parse_args().live:
        parser.print_help()
    else:
        try:
            verify(build_opener(NoRedirect()))
        except (ValueError, URLError, OSError) as error:
            sys.exit(str(error) if isinstance(error, ValueError) else type(error).__name__)
