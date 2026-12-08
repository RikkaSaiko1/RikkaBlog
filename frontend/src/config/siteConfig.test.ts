import { describe, expect, it } from "vitest";
import { defaultSiteConfig, normalizeSiteConfig } from "./siteConfig";

describe("site config normalization", () => {
  it("ignores legacy AI generation settings", () => {
    const config = normalizeSiteConfig({
      aiConfig: {
        ...defaultSiteConfig.aiConfig,
        apiKey: "key",
        maxTokens: 8000,
        temperature: 0.5,
      },
      badgeConfig: { owner: "站长", admin: "管理员", user: "用户" },
    });

    expect(config.aiConfig).toEqual({ ...defaultSiteConfig.aiConfig, apiKey: "key" });
    expect(config).not.toHaveProperty("badgeConfig");
  });

  it("uses the default for empty prompts but preserves custom prompts", () => {
    expect(normalizeSiteConfig({ aiConfig: { systemPrompt: "" } }).aiConfig.systemPrompt).toBe(
      defaultSiteConfig.aiConfig.systemPrompt,
    );
    expect(normalizeSiteConfig({ aiConfig: { systemPrompt: "自定义提示词" } }).aiConfig.systemPrompt).toBe("自定义提示词");
  });

  it("defaults the music source to r2 and accepts a legacy netease config", () => {
    // 老配置里没有 source 字段，必须落到 r2（自建音乐库），而不是继续走被风控的网易云
    expect(normalizeSiteConfig({ musicConfig: { playlistId: "974805945" } }).musicConfig.source).toBe("r2");
    expect(normalizeSiteConfig({ musicConfig: { source: "netease" } }).musicConfig.source).toBe("netease");
    // 未知值不能原样透传，否则上游脏数据会让播放器不知道该读哪个音源
    expect(normalizeSiteConfig({ musicConfig: { source: "unknown" } }).musicConfig.source).toBe("r2");
  });

  it("keeps the rest of musicConfig intact when normalizing", () => {
    const config = normalizeSiteConfig({ musicConfig: { title: "标题", playlistId: "123", loop: false } });

    expect(config.musicConfig.title).toBe("标题");
    expect(config.musicConfig.playlistId).toBe("123");
    expect(config.musicConfig.loop).toBe(false);
  });
});
