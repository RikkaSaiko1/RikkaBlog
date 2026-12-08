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
});
