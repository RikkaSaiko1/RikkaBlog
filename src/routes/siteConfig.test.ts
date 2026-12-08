import { describe, expect, it } from "vitest";
import { defaultSiteConfig } from "../../frontend/src/config/siteConfig";
import { keepExistingSecrets } from "./siteConfig";

// PUT /site-config 是整体覆盖写入，而密钥输入框是 type="password"：
// 留空保存必须被理解为「不修改」，否则一次无关的保存就会把 Bangumi token 清空。
// 这个回归曾在生产上真实发生过，导致「上传到 Bangumi」全部 400。
function config(overrides: Partial<typeof defaultSiteConfig> = {}) {
  return {
    ...defaultSiteConfig,
    aiConfig: { ...defaultSiteConfig.aiConfig, apiKey: "" },
    weatherConfig: { ...defaultSiteConfig.weatherConfig, apiKey: "" },
    bangumiConfig: { ...defaultSiteConfig.bangumiConfig, token: "" },
    ...overrides,
  };
}

describe("keepExistingSecrets", () => {
  it("keeps stored secrets when the submitted form leaves them empty", () => {
    const stored = config({
      aiConfig: { ...defaultSiteConfig.aiConfig, apiKey: "ai-key" },
      weatherConfig: { ...defaultSiteConfig.weatherConfig, apiKey: "weather-key" },
      bangumiConfig: { ...defaultSiteConfig.bangumiConfig, token: "bgm-token" },
    });

    const result = keepExistingSecrets(config({ title: "新标题" }), stored);

    expect(result.title).toBe("新标题");
    expect(result.bangumiConfig.token).toBe("bgm-token");
    expect(result.aiConfig.apiKey).toBe("ai-key");
    expect(result.weatherConfig.apiKey).toBe("weather-key");
  });

  it("applies newly submitted secrets instead of the stored ones", () => {
    const stored = config({
      bangumiConfig: { ...defaultSiteConfig.bangumiConfig, token: "old-token" },
    });

    const result = keepExistingSecrets(
      config({ bangumiConfig: { ...defaultSiteConfig.bangumiConfig, token: "new-token" } }),
      stored,
    );

    expect(result.bangumiConfig.token).toBe("new-token");
  });

  it("leaves the secrets empty when nothing is stored yet", () => {
    const result = keepExistingSecrets(config(), config());

    expect(result.bangumiConfig.token).toBe("");
    expect(result.aiConfig.apiKey).toBe("");
    expect(result.weatherConfig.apiKey).toBe("");
  });

  it("does not mutate the submitted config", () => {
    const stored = config({ bangumiConfig: { ...defaultSiteConfig.bangumiConfig, token: "bgm-token" } });
    const submitted = config();

    keepExistingSecrets(submitted, stored);

    expect(submitted.bangumiConfig.token).toBe("");
  });
});
