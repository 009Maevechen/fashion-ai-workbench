#!/usr/bin/env python3
"""把 Claude Code 会话记录(.jsonl)完整导出为 Markdown。

用法:
    python3 -I scripts/export-transcripts.py <源目录> <输出目录>

- 完整保留:用户消息、助手回复、thinking、每次工具调用及其原始结果
- base64 图片解码落盘为单独文件,正文用链接引用,避免 Markdown 被塞爆
- 跳过:api-request-blob / api-request(原始请求体,与消息重复且体积巨大)
"""

import base64
import json
import os
import re
import sys
from collections import defaultdict
from datetime import datetime


def safe_name(s, limit=60):
    s = re.sub(r"[^\w一-鿿-]+", "-", s).strip("-")
    return (s[:limit] or "untitled")


def read_jsonl(path):
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                yield json.loads(line)
            except json.JSONDecodeError:
                continue


def fmt_ts(raw):
    if not raw:
        return ""
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return dt.astimezone().strftime("%Y-%m-%d %H:%M:%S")
    except (ValueError, TypeError):
        return str(raw)


def dump_payload(obj, limit=None):
    text = json.dumps(obj, ensure_ascii=False, indent=2)
    if limit and len(text) > limit:
        text = text[:limit] + f"\n... [已截断,原始长度 {len(text)} 字符]"
    return text


def fence(text, lang=""):
    """选一个比正文里最长反引号串更长的围栏。"""
    longest = 0
    for m in re.finditer(r"`+", text):
        longest = max(longest, len(m.group()))
    ticks = "`" * max(3, longest + 1)
    return f"{ticks}{lang}\n{text}\n{ticks}"


class Exporter:
    def __init__(self, out_dir):
        self.out_dir = out_dir
        self.image_count = 0
        self.img_dir = None

    def handle_image(self, block, session_dir):
        src = block.get("source") or {}
        if src.get("type") != "base64":
            return f"[图片:非 base64 来源 {src.get('type')}]"
        media = src.get("media_type", "image/png")
        ext = media.split("/")[-1].replace("jpeg", "jpg")
        self.image_count += 1
        name = f"img-{self.image_count:04d}.{ext}"
        os.makedirs(self.img_dir, exist_ok=True)
        try:
            data = base64.b64decode(src.get("data", ""))
        except Exception as exc:  # noqa: BLE001
            return f"[图片解码失败: {exc}]"
        with open(os.path.join(self.img_dir, name), "wb") as fh:
            fh.write(data)
        return f"![图片]({os.path.relpath(os.path.join(self.img_dir, name), session_dir)})  \n*({media}, {len(data) // 1024} KB)*"

    def render_block(self, block, session_dir):
        if isinstance(block, str):
            return block
        kind = block.get("type")
        if kind == "text":
            return block.get("text", "")
        if kind == "thinking":
            body = block.get("thinking") or "(该轮无可见思考内容)"
            return "**思考过程**\n\n" + fence(body)
        if kind == "image":
            return self.handle_image(block, session_dir)
        if kind == "tool_use":
            name = block.get("name", "unknown")
            return (f"**工具调用 · `{name}`**\n\n"
                    + fence(dump_payload(block.get("input", {})), "json"))
        if kind == "tool_result":
            is_err = block.get("is_error")
            label = "工具结果(错误)" if is_err else "工具结果"
            content = block.get("content")
            if isinstance(content, list):
                parts = [self.render_block(b, session_dir) for b in content]
                body = "\n\n".join(p for p in parts if p)
            else:
                body = str(content or "")
            return f"**{label}**\n\n" + fence(body)
        return fence(dump_payload(block), "json")

    def export_session(self, path, session_id, title):
        rows = [r for r in read_jsonl(path)
                if r.get("type") in ("user", "assistant")
                and isinstance(r.get("message"), dict)]
        if not rows:
            return None

        day_dir = os.path.join(self.out_dir, "sessions")
        os.makedirs(day_dir, exist_ok=True)
        slug = safe_name(title or session_id[:8])
        fname = f"{session_id[:8]}-{slug}.md"
        md_path = os.path.join(day_dir, fname)
        self.img_dir = os.path.join(day_dir, "images", session_id[:8])

        stamps = [fmt_ts(r.get("timestamp")) for r in rows if r.get("timestamp")]
        lines = [
            f"# {title or session_id}",
            "",
            f"- 会话 ID:`{session_id}`",
            f"- 开始:{stamps[0] if stamps else '未知'}",
            f"- 结束:{stamps[-1] if stamps else '未知'}",
            f"- 消息条数:{len(rows)}",
            f"- 原始文件:`{os.path.basename(path)}`({os.path.getsize(path) // 1024} KB)",
            "",
            "---",
            "",
        ]

        self.image_count = 0
        for row in rows:
            msg = row["message"]
            role = msg.get("role") or row.get("type")
            who = {"user": "👤 用户", "assistant": "🤖 Claude"}.get(role, role)
            content = msg.get("content")
            blocks = content if isinstance(content, list) else [content]
            rendered = [self.render_block(b, day_dir) for b in blocks if b is not None]
            body = "\n\n".join(r for r in rendered if r and r.strip())
            if not body.strip():
                continue
            ts = fmt_ts(row.get("timestamp"))
            lines.append(f"## {who} · {ts}")
            lines.append("")
            lines.append(body)
            lines.append("")

        with open(md_path, "w", encoding="utf-8") as fh:
            fh.write("\n".join(lines))
        return md_path, len(rows), self.image_count


def main():
    src, out = sys.argv[1], sys.argv[2]
    os.makedirs(os.path.join(out, "sessions"), exist_ok=True)

    titles = {}
    for path in sorted(os.listdir(src)):
        if path.endswith(".jsonl"):
            for rec in read_jsonl(os.path.join(src, path)):
                if rec.get("type") == "custom-title" and rec.get("customTitle"):
                    titles[rec.get("sessionId")] = rec["customTitle"]
        elif os.path.isdir(os.path.join(src, path)):
            ct = os.path.join(src, path, "custom-title.json")
            if os.path.exists(ct):
                try:
                    with open(ct, encoding="utf-8") as fh:
                        data = json.load(fh)
                    if isinstance(data, dict) and data.get("customTitle"):
                        titles[path] = data["customTitle"]
                except (OSError, json.JSONDecodeError):
                    pass

    results = []
    for path in sorted(os.listdir(src)):
        if not path.endswith(".jsonl"):
            continue
        session_id = path[:-6]
        exporter = Exporter(out)
        done = exporter.export_session(
            os.path.join(src, path), session_id, titles.get(session_id))
        if done:
            results.append((session_id, titles.get(session_id) or session_id[:8], *done[1:]))

    results.sort(key=lambda r: -r[2])
    index = ["# fashion-ai-workbench · Claude 完整对话导出", "",
             f"- 导出时间:{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}",
             f"- 会话数:{len(results)}",
             f"- 消息总数:{sum(r[2] for r in results)}",
             f"- 图片总数:{sum(r[3] for r in results)}", "",
             "| 会话 | 消息数 | 图片数 |", "|---|---|---|"]
    for session_id, title, count, images in results:
        slug = safe_name(title)
        index.append(f"| [{title}](sessions/{session_id[:8]}-{slug}.md) | {count} | {images} |")
    with open(os.path.join(out, "README.md"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(index) + "\n")

    print(f"会话 {len(results)} 个,消息 {sum(r[2] for r in results)} 条,"
          f"图片 {sum(r[3] for r in results)} 张")


if __name__ == "__main__":
    main()
