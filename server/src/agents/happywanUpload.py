"""Studio-only HappyWan transport adapter. The project owns the CLI and all inputs."""
import base64
import binascii
import importlib.util
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import time

LIMIT = 64 * 1024 * 1024
FILTER = Path(__file__).with_name("losslessPng.mjs")
PNG = "data:image/png;base64,"


def body_size(payload):
    # Same separators and UTF-8 as the client's http_json. Avoid a second large bytes object.
    return sum(len(s) if s.isascii() else len(s.encode("utf-8"))
               for s in json.JSONEncoder(ensure_ascii=False).iterencode(payload))


def optimize(payload, node, cache):
    initial = body_size(payload)
    if initial <= LIMIT:
        return
    deadline = time.monotonic() + 30
    images = [item["image_url"] for item in payload.get("content", [])
              if item.get("type") == "image_url" and
              item.get("image_url", {}).get("url", "").startswith(PNG)]
    current, changed, hits = initial, 0, 0
    for image in sorted(images, key=lambda image: len(image["url"]), reverse=True):
        remaining = deadline - time.monotonic()
        if current <= LIMIT or remaining <= 0:
            break
        url = image["url"]
        if len(url) > 32 * 1024 * 1024:
            continue
        try:
            source = base64.b64decode(url[len(PNG):], validate=True)
            result = subprocess.run([node, str(FILTER), cache], input=source,
                                    capture_output=True, timeout=min(remaining, 10),
                                    env={k: os.environ[k] for k in ("SystemRoot", "TEMP", "TMP") if k in os.environ})
        except (binascii.Error, OSError, subprocess.TimeoutExpired):
            continue
        if result.returncode or not result.stdout:
            continue
        replacement = PNG + base64.b64encode(result.stdout).decode("ascii")
        if len(replacement) < len(url):
            image["url"] = replacement
            current -= len(url) - len(replacement)
            changed += 1
            hits += int(result.stderr == b"hit")
    final = body_size(payload) if changed else initial
    print(f"[Studio PNG] before={initial} after={final} changed={changed} hits={hits}", flush=True)
    if final > LIMIT:
        raise SystemExit("预检失败，自动无损压缩后请求体超过 64 MiB，已阻止提交。请检查大体积参考素材。")


def main():
    script = Path(os.environ.pop("STUDIO_HW_CLIENT"))
    node = os.environ.pop("STUDIO_HW_NODE")
    cache = os.environ.pop("STUDIO_HW_CACHE")
    sys.dont_write_bytecode = True
    sys.argv[0] = str(script)
    sys.path[0] = str(script.parent)
    if "--dry-run" in sys.argv:
        def offline(event, _args):
            if event in ("socket.connect", "socket.getaddrinfo", "urllib.Request"):
                raise SystemExit("离线预检禁止联网")
        sys.addaudithook(offline)

    # Older, standalone CLIs have no payload hook. Preserve their normal entry point.
    if "def build_happywan_payload(" not in script.read_text(encoding="utf-8-sig"):
        runpy.run_path(str(script), run_name="__main__")
        return
    spec = importlib.util.spec_from_file_location("studio_happywan_client", script)
    client = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = client
    spec.loader.exec_module(client)
    build = client.build_happywan_payload

    def build_for_upload(*args, **kwargs):
        payload, missing = build(*args, **kwargs)
        if not missing:
            optimize(payload, node, cache)
        return payload, missing

    if "--dry-run" in sys.argv:
        client.load_api_key = lambda *args, **kwargs: ""
    client.build_happywan_payload = build_for_upload
    client.main()


if __name__ == "__main__":
    main()
