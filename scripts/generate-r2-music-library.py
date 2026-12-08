#!/usr/bin/env python3
"""从 Cloudflare R2 的 music 桶生成 frontend/src/config/r2MusicLibrary.ts。

用法：
    CF_ACCOUNT_ID=xxx CF_API_TOKEN=yyy python scripts/generate-r2-music-library.py

也可以把 token 放进环境变量再从 .dev.vars 读取，避免出现在命令历史里。
依赖：pip install mutagen
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from urllib.parse import quote
from urllib.request import Request, urlopen

from mutagen.id3 import ID3

BUCKET = "music"
PUBLIC_BASE = "https://pub-8faf35b9429a44f3b4dfbccff6094058.r2.dev/"
OUTPUT = "frontend/src/config/r2MusicLibrary.ts"

BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0]
SAMPLE_RATES = [44100, 48000, 32000, 0]


def load_credentials() -> tuple[str, str]:
    account = os.environ.get("CF_ACCOUNT_ID", "").strip()
    token = os.environ.get("CF_API_TOKEN", "").strip()
    if account and token:
        return account, token

    # 退回到 .dev.vars，省得每次导出环境变量
    try:
        with open(".dev.vars", encoding="utf-8") as fh:
            values = dict(
                line.strip().split("=", 1)
                for line in fh
                if "=" in line and not line.strip().startswith("#")
            )
    except OSError:
        values = {}

    account = account or values.get("CF_ACCOUNT_ID", "").strip()
    token = token or values.get("CF_API_TOKEN", "").strip()
    if not account or not token:
        sys.exit("缺少 CF_ACCOUNT_ID / CF_API_TOKEN（环境变量或 .dev.vars）")
    return account, token


def list_objects(account: str, token: str) -> list[dict]:
    objects: list[dict] = []
    cursor = None
    while True:
        url = f"https://api.cloudflare.com/client/v4/accounts/{account}/r2/buckets/{BUCKET}/objects?per_page=1000"
        if cursor:
            url += "&cursor=" + quote(cursor)
        req = Request(url, headers={"Authorization": f"Bearer {token}"})
        payload = None
        for attempt in range(3):
            try:
                payload = json.loads(urlopen(req, timeout=60).read())
                break
            except Exception as exc:  # noqa: BLE001 - 网络抖动一律重试
                if attempt == 2:
                    sys.exit(f"列出对象失败：{exc}")
        objects += payload["result"]
        info = payload.get("result_info") or {}
        if not info.get("is_truncated"):
            return objects
        cursor = info.get("cursor")


def fetch_range(url: str, byte_range: str) -> bytes:
    """用 curl 取 Range：R2 对 Python urllib 的 Range 请求会 403，curl 正常。"""
    out = subprocess.run(
        ["curl.exe" if os.name == "nt" else "curl", "-s", "-r", byte_range, "--max-time", "90", url],
        capture_output=True,
    )
    return out.stdout


def id3_tag_size(head: bytes) -> int:
    version = head[3]
    if version == 4:
        # ID3v2.4 用 syncsafe integer
        return (head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9]
    return int.from_bytes(head[6:10], "big")


def read_metadata(obj: dict) -> dict:
    key = obj["key"]
    url = PUBLIC_BASE + quote(key, safe="")
    entry = {
        "id": key,
        # 兜底：标题/艺术家解析失败时至少用文件名，不能让列表出现空白行
        "name": key[:-4],
        "artist": "",
        "album": "",
        "cover": "",
        "duration": 0,
        "url": url,
        "size": round(obj["size"] / 1048576, 1),
    }

    head = fetch_range(url, "0-9")
    if head[:3] != b"ID3":
        entry["duration"] = estimate_duration(url, int(entry["size"] * 1048576))
        return entry

    total = 10 + id3_tag_size(head)
    blob = fetch_range(url, f"0-{total - 1}")
    # Range 偶发返回不完整（CDN 抖动），重试一次再放弃
    if len(blob) < total:
        blob = fetch_range(url, f"0-{total - 1}")

    try:
        tags = ID3(BytesIO(blob))
    except Exception:
        tags = None

    if tags is not None:
        for frame in tags.values():
            frame_id = frame.FrameID
            if frame_id == "TIT2" and str(frame).strip():
                entry["name"] = str(frame)
            elif frame_id == "TPE1":
                entry["artist"] = str(frame)
            elif frame_id == "TALB":
                entry["album"] = str(frame)
            elif frame_id == "TLEN":
                try:
                    entry["duration"] = round(int(str(frame)) / 1000)
                except ValueError:
                    pass

    if not entry["duration"]:
        entry["duration"] = estimate_duration(url, int(entry["size"] * 1048576))
    return entry


def estimate_duration(url: str, size: int) -> int:
    """没有 TLEN 时按比特率估算；VBR 则用 Xing 头里的总帧数（更准）。

    注意有些文件带 2MB 级别的内嵌封面，音频起点远在 400KB 之后，
    所以先从标签头算出真实起点，再从该偏移往后读。
    """
    head = fetch_range(url, "0-9")
    audio_start = 10 + id3_tag_size(head) if head[:3] == b"ID3" else 0

    blob = fetch_range(url, f"{audio_start}-{audio_start + 300000}")
    if not blob:
        return 0

    offset = 0
    limit = len(blob) - 4
    while offset < limit:
        if blob[offset] == 0xFF and (blob[offset + 1] & 0xE0) == 0xE0:
            layer = (blob[offset + 1] >> 1) & 3
            bitrate_index = (blob[offset + 2] >> 4) & 0xF
            sample_index = (blob[offset + 2] >> 2) & 3
            if layer == 1 and bitrate_index not in (0, 15) and sample_index != 3:
                # VBR：Xing/Info 头里有总帧数，比按比特率估算准
                for marker in (b"Xing", b"Info"):
                    pos = blob.find(marker, offset, min(len(blob), offset + 200))
                    if pos != -1 and int.from_bytes(blob[pos + 4 : pos + 8], "big") & 1:
                        frames = int.from_bytes(blob[pos + 8 : pos + 12], "big")
                        if frames > 0:
                            samples_per_frame = 1152 if ((blob[offset + 1] >> 3) & 3) == 3 else 576
                            return round(frames * samples_per_frame / SAMPLE_RATES[sample_index])

                bitrate = BITRATES[bitrate_index] * 1000
                if ((blob[offset + 1] >> 3) & 3) != 3:
                    bitrate //= 2
                return round((size - audio_start) * 8 / bitrate) if bitrate else 0
        offset += 1
    return 0


NETEASE_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
# 播放器封面只有 64px，列表缩略图 28px；让 CDN 服务端缩放，
# 原图单张可达 5MB，直接引用会拖慢首屏好几百兆。
COVER_PARAM = "?param=96y96"


def http_get(url: str, timeout: int = 25) -> bytes:
    out = subprocess.run(
        ["curl.exe" if os.name == "nt" else "curl", "-s", "--max-time", str(timeout),
         "-H", f"User-Agent: {NETEASE_UA}", "-H", "Referer: https://music.163.com/", url],
        capture_output=True,
    )
    return out.stdout


def normalize_name(value: str) -> str:
    return re.sub(r"[\s\-_·・．.,、。!！?？'\"“”‘’()（）\[\]【】<>《》~～|/\\\\]", "", (value or "").lower())


def resolve_cover(name: str, artist: str) -> str:
    """按「歌名 + 首位歌手」在网易云搜到 song id，再查详情取封面。

    注意不能「用歌名直拼 CDN URL」：路径里的 hash 段是网易云内部的加密 id，
    与歌名无关，拼出来的地址一律 404。
    """
    first_artist = re.split(r"[/、&]", artist)[0].strip() if artist else ""
    queries = [f"{name} {first_artist}".strip()] if first_artist else []
    queries.append(name)

    for keyword in queries:
        if not keyword:
            continue
        try:
            payload = json.loads(
                http_get(
                    "https://music.163.com/api/search/get?s=%s&type=1&limit=8&offset=0"
                    % quote(keyword)
                )
                or b"{}"
            )
        except Exception:
            continue

        songs = (payload.get("result") or {}).get("songs") or []
        if not songs:
            continue

        # 优先同名，否则退回第一条（搜索接口已按相关度排序）
        best = next(
            (song for song in songs if normalize_name(song.get("name", "")) == normalize_name(name)),
            songs[0],
        )
        cover = fetch_cover_url(best.get("id"))
        if cover:
            return cover + COVER_PARAM
    return ""


def fetch_cover_url(song_id: object) -> str:
    if not song_id:
        return ""
    try:
        payload = json.loads(
            http_get(
                "https://interface.music.163.com/api/v3/song/detail?c=%s"
                % quote(json.dumps([{"id": str(song_id)}], separators=(",", ":")))
            )
            or b"{}"
        )
    except Exception:
        return ""
    for song in payload.get("songs") or []:
        cover = (song.get("al") or {}).get("picUrl")
        if cover:
            return cover
    return ""


def escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace('"', '\\"')

def render(tracks: list[dict]) -> str:
    lines = [
        'import type { NeteaseTrack } from "../services/content";',
        "",
        "// R2 音乐库（storage bucket: music）的静态清单，由 scripts/generate-r2-music-library.py",
        "// 读取桶内对象的 ID3 标签生成，请勿手工编辑。",
        "//",
        "// 为什么不运行时列桶：列桶需要 R2 管理 token，绝不能下发到浏览器。",
        "// 公开域名只提供只读直链，所以清单随前端一起发布；新增歌曲后重跑生成脚本即可。",
        "//",
        "// 封面按「歌名 + 歌手」从网易云 CDN 匹配，URL 带 ?param=96y96 让服务端缩放（原图可达 5MB）。",
        "//",
        "// `id` 是稳定序号（播放器只把它当列表 key 用），不是网易云的数字 id，",
        "// 但字段形状与 NeteaseTrack 一致，所以播放器不需要区分数据来源。",
        f'export const R2_MUSIC_BASE = "{PUBLIC_BASE}";',
        "",
        "export const r2Tracks: NeteaseTrack[] = [",
    ]
    for index, track in enumerate(tracks, 1):
        lines.extend(
            [
                "  {",
                f"    id: {index},",
                f'    name: "{escape(track["name"])}",',
                f'    artist: "{escape(track["artist"])}",',
                f'    album: "{escape(track["album"])}",',
                f'    cover: "{escape(track["cover"])}",',
                f'    duration: {track["duration"]},',
                f'    url: "{track["url"]}",',
                "  },",
            ]
        )
    lines.append("];")
    return "\n".join(lines) + "\n"


def main() -> None:
    account, token = load_credentials()
    objects = list_objects(account, token)
    print(f"发现 {len(objects)} 个对象，正在解析 ID3…")

    with ThreadPoolExecutor(max_workers=8) as pool:
        tracks = list(pool.map(read_metadata, objects))

    tracks.sort(key=lambda item: (item["artist"] or "~", item["name"]))

    print(f"解析完成，正在为 {len(tracks)} 首抓取封面…")
    with ThreadPoolExecutor(max_workers=6) as pool:
        covers = list(pool.map(lambda item: resolve_cover(item["name"], item["artist"]), tracks))
    for track, cover in zip(tracks, covers):
        track["cover"] = cover

    with open(OUTPUT, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(render(tracks))

    missing_duration = sum(1 for t in tracks if not t["duration"])
    missing_cover = sum(1 for t in tracks if not t["cover"])
    print(
        f"已写入 {OUTPUT}：{len(tracks)} 首，"
        f"{missing_duration} 首缺时长（播放时由浏览器补），"
        f"{missing_cover} 首未匹配到封面"
    )


if __name__ == "__main__":
    main()
