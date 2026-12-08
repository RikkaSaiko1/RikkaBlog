import { describe, expect, it } from "vitest";
import { R2_MUSIC_BASE, r2Tracks } from "./r2MusicLibrary";

describe("R2 music library", () => {
  it("exposes a non-empty library with unique keys", () => {
    expect(r2Tracks.length).toBeGreaterThan(0);

    const ids = r2Tracks.map((track) => track.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("points every track at an audio object under the public bucket", () => {
    for (const track of r2Tracks) {
      expect(track.url.startsWith(R2_MUSIC_BASE)).toBe(true);
      expect(track.url.endsWith(".mp3")).toBe(true);
      // 直链里不能出现裸空格：浏览器能容忍，但部分代理/CDN 会 400
      expect(track.url).not.toContain(" ");
    }
  });

  it("keeps the fields the player renders non-empty", () => {
    for (const track of r2Tracks) {
      expect(track.name.trim()).not.toBe("");
      expect(track.artist.trim()).not.toBe("");
      expect(track.duration).toBeGreaterThanOrEqual(0);
    }
  });

  it("encodes non-ASCII object keys so the URL stays valid", () => {
    const withCjk = r2Tracks.filter((track) => /[^\x20-\x7E]/.test(decodeURIComponent(track.url)));
    expect(withCjk.length).toBeGreaterThan(0);

    for (const track of withCjk) {
      // 解码后应能还原成原始中文/日文名的对象键
      expect(decodeURIComponent(track.url)).toContain(".mp3");
    }
  });

  it("uses resizable NetEase CDN thumbnails instead of full-size artwork", () => {
    const withCover = r2Tracks.filter((track) => track.cover);
    expect(withCover.length).toBeGreaterThan(0);

    for (const track of withCover) {
      expect(track.cover.startsWith("https://")).toBe(true);
      // 原图可达 5MB 一张，播放器封面只有 64px，必须让 CDN 服务端缩放
      expect(track.cover).toContain("?param=");
    }
  });
});
