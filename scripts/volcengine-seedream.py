#!/usr/bin/env python3
"""Server-side bridge for Volcengine Ark Seedream image generation."""

import json
import http.client
import os
import socket
import sys
import urllib.error
import urllib.request


def fail(message: str, code: int = 1) -> None:
    print(json.dumps({"error": message}, ensure_ascii=False), file=sys.stderr)
    raise SystemExit(code)


try:
    from volcenginesdkarkruntime import Ark
except ImportError:
    Ark = None


def rest_generate(payload: dict, api_key: str) -> dict:
    """SDK 不存在时使用 Python 标准库直连，避免桌面 Node fetch 的代理波动。"""
    base_url = os.environ.get(
        "ARK_BASE_URL", "https://ark.cn-beijing.volces.com/api/v3"
    ).rstrip("/")
    request = urllib.request.Request(
        f"{base_url}/images/generations",
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=300) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        body = error.read().decode("utf-8", errors="replace")
        try:
            detail = json.loads(body).get("error", {}).get("message", body)
        except (json.JSONDecodeError, AttributeError):
            detail = body
        fail(f"Seedream 调用失败（HTTP {error.code}）：{detail}")
    except urllib.error.URLError as error:
        fail(f"无法连接火山方舟：{error.reason}")
    except (http.client.RemoteDisconnected, ConnectionResetError, socket.timeout, TimeoutError) as error:
        fail(
            "火山方舟在图片生成完成前关闭了连接；本次没有取得结果，请稍后手动重试。"
            f"底层原因：{error}"
        )


def main() -> None:
    if "--check" in sys.argv:
        print(json.dumps({"ok": True, "sdk": "volcengine-python-sdk[ark]"}))
        return

    api_key = os.environ.get("ARK_API_KEY")
    if not api_key:
        fail("ARK_API_KEY 未配置")

    try:
        payload = json.load(sys.stdin)
    except (json.JSONDecodeError, UnicodeDecodeError) as error:
        fail(f"Seedream SDK 输入不是有效 JSON：{error}")

    model = str(payload.get("model") or "").strip()
    prompt = str(payload.get("prompt") or "").strip()
    if not model:
        fail("Seedream 模型 ID 不能为空")
    if not prompt:
        fail("Seedream Prompt 不能为空")

    images = payload.get("image")
    kwargs = {
        "model": model,
        "prompt": prompt,
        # 与 REST 通道保持一致，直接取得图片数据，不依赖临时 CDN 下载。
        "response_format": str(payload.get("response_format") or "b64_json"),
        "size": "2K",
        "stream": False,
        "watermark": bool(payload.get("watermark", False)),
    }
    # Seedream 5.0 Pro / Flash only support a single output image and reject
    # this field. Keep the SDK request identical to the validated REST payload
    # instead of silently adding an incompatible parameter back in the bridge.
    if "sequential_image_generation" in payload:
        kwargs["sequential_image_generation"] = payload[
            "sequential_image_generation"
        ]
    if isinstance(images, str) and images:
        kwargs["image"] = images
    elif isinstance(images, list) and images:
        kwargs["image"] = images
    if isinstance(payload.get("seed"), int):
        kwargs["seed"] = payload["seed"]

    # 官方 images/generations REST 接口是桌面工作台的默认通道。图片生成是
    # 长请求，Python SDK 在部分网络/代理环境会提前出现 RemoteDisconnected；
    # 不在一次任务中自动重放请求，避免服务端已受理时重复生成和重复计费。
    use_sdk = os.environ.get("VOLCENGINE_USE_PYTHON_SDK") == "1"
    try:
        if not use_sdk or Ark is None:
            print(json.dumps(rest_generate(payload, api_key), ensure_ascii=False))
            return
        client = Ark(
            base_url=os.environ.get(
                "ARK_BASE_URL", "https://ark.cn-beijing.volces.com/api/v3"
            ),
            api_key=api_key,
        )
        response = client.images.generate(**kwargs)
        item = response.data[0] if response.data else None
        if item is None or (not getattr(item, "url", None) and not getattr(item, "b64_json", None)):
            fail("Seedream SDK 响应中没有图片")
        print(
            json.dumps(
                {
                    "data": [
                        {
                            "url": getattr(item, "url", None),
                            "b64_json": getattr(item, "b64_json", None),
                        }
                    ]
                },
                ensure_ascii=False,
            )
        )
    except SystemExit:
        raise
    except Exception as error:
        fail(f"Seedream SDK 调用失败：{error}")


if __name__ == "__main__":
    main()
