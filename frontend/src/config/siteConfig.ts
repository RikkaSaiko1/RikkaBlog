export type SiteConfig = {
  title: string;
  faviconUrl: string;
  authorName: string;
  bio: string;
  navTitle: string;
  navSuffix: string;
  navAfter: string;
  avatarUrl: string;
  bgImages: string[];
  defaultPostCover: string;
  heroEyebrow: string;
  heroRole: string;
  heroTitle: string;
  heroLead: string;
  social: {
    github: string;
    demo: string;
    gitee: string;
    google: string;
    email: string;
    qq: string;
    wechat: string;
  };
  buildDate: string;
  uptimeLabel: string;
  footerBuiltWith: string;
  footerBadges: Array<{ name: string; color: string }>;
  icpConfig: null | { name: string; link: string };
  friendLinkApplyFormat: string;
  aiConfig: {
    apiKey: string;
    baseUrl: string;
    model: string;
    visionModel: string;
    systemPrompt: string;
  };
  musicConfig: {
    title: string;
    artist: string;
    cover: string;
    src: string;
    playlistId: string;
    loop: boolean;
    // 音乐源："r2" = 自建 R2 音乐库（不受网易云区域版权限制）
    //        "netease" = 网易云歌单（CF 出口常被风控返回 -462，仅作备选）
    source: "r2" | "netease";
  };
  weatherConfig: {
    enabled: boolean;
    location: string;
    apiKey: string;
    followVisitor: boolean;
  };
  bangumiConfig: {
    username: string;
    token: string;
  };
};

export const defaultAiSystemPrompt = `你是 RikkaBlog 的中文博客写作助手，帮助站长构思、撰写和编辑文章。
默认使用简体中文，表达自然、清晰、有温度，避免空话、夸张和营销腔。
优先遵循用户当前指令和提供的文章上下文；不要擅自改变原文立场、事实、结构或作者语气。
用户要求润色时，忠于原意，不擅自扩写；要求创作或扩写时，再按主题充分展开。
不确定的信息要明确说明或询问，不要编造数据、引用、链接或个人经历。
按用户指定的格式直接回答；除非用户要求解释，否则先给结果，不添加多余前言。`;

export const defaultSiteConfig: SiteConfig = {
  title: "邪王真眼の支配者",
  faviconUrl: "/rikka-icon.png",
  authorName: "RIKKA",
  bio: "一个二次元开发者一枚呀~",

  navTitle: "RIKKA",
  navSuffix: "の",
  navAfter: "庭",

  avatarUrl: "https://avatars.githubusercontent.com/u/204722146?s=96&v=4",

  bgImages: [
    "/rikka-bg.jpg"
  ],

  defaultPostCover: "https://dmoe.cc/random.php",

  heroEyebrow: "RIKKA'S DIGITAL GARDEN · ONLINE",
  heroRole: "Developer · Pythonista",
  heroTitle: "*二次元重度依存者*",
  heroLead: "这里是我的数字小窝，收录代码、项目，以及日常里偶尔闪光的瞬间。",

  social: {
    github: "https://github.com/RikkaSaiko1",
    demo: "https://edge.nekro.ai",
    gitee: "",
    google: "",
    email: "",
    qq: "",
    wechat: "",
  },

  buildDate: "",

  uptimeLabel: "次元世界已存在：",

  footerBuiltWith: "Built with Cloudflare.",

  footerBadges: [
    { name: "Hono", color: "text-orange-500" },
    { name: "React 18", color: "text-cyan-400" },
    { name: "Cloudflare", color: "text-amber-500" },
  ],

  icpConfig: null as null | { name: string; link: string },

  friendLinkApplyFormat:
    "名称：邪王真眼の支配者\n简介：一个二次元开发者一枚呀~\n链接：https://blog.926448.xyz\n头像：https://avatars.githubusercontent.com/u/204722146?s=96&v=4",

  aiConfig: {
    apiKey: "",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4.1-mini",
    visionModel: "",
    systemPrompt: defaultAiSystemPrompt,
  },
  musicConfig: {
    title: "邪王真眼主题曲",
    artist: "RIKKA · 暹罗猫煤球",
    cover: "/rikka-icon.png",
    src: "/audio/rikka-theme.mp3",
    playlistId: "974805945",
    loop: true,
    source: "r2",
  },
  weatherConfig: {
    enabled: true,
    location: "",
    apiKey: "",
    followVisitor: true,
  },
  bangumiConfig: {
    username: "",
    token: "",
  },
};

export const siteConfig = defaultSiteConfig;

export function normalizeSiteConfig(value: unknown): SiteConfig {
  const source: Partial<SiteConfig> & { badgeConfig?: unknown } =
    value && typeof value === "object" ? { ...(value as Partial<SiteConfig> & { badgeConfig?: unknown }) } : {};
  delete source.badgeConfig;
  const social = source.social && typeof source.social === "object" ? source.social : {};
  const aiConfig = source.aiConfig && typeof source.aiConfig === "object" ? source.aiConfig : {};
  const savedSystemPrompt = (aiConfig as { systemPrompt?: unknown }).systemPrompt;
  const musicConfig = source.musicConfig && typeof source.musicConfig === "object" ? source.musicConfig : {};
  const weatherConfig = source.weatherConfig && typeof source.weatherConfig === "object" ? source.weatherConfig : {};
  const bangumiConfig = source.bangumiConfig && typeof source.bangumiConfig === "object" ? source.bangumiConfig : {};

  return {
    ...defaultSiteConfig,
    ...source,
    bgImages: Array.isArray(source.bgImages) ? source.bgImages.map(String) : defaultSiteConfig.bgImages,
    footerBadges: Array.isArray(source.footerBadges)
      ? source.footerBadges.map((badge) => ({
          name: String((badge as { name?: unknown }).name ?? ""),
          color: String((badge as { color?: unknown }).color ?? ""),
        }))
      : defaultSiteConfig.footerBadges,
    social: {
      ...defaultSiteConfig.social,
      ...social,
    },
    icpConfig:
      source.icpConfig && typeof source.icpConfig === "object"
        ? {
            name: String((source.icpConfig as { name?: unknown }).name ?? ""),
            link: String((source.icpConfig as { link?: unknown }).link ?? ""),
          }
        : null,
    aiConfig: {
      ...defaultSiteConfig.aiConfig,
      apiKey: String((aiConfig as { apiKey?: unknown }).apiKey ?? defaultSiteConfig.aiConfig.apiKey),
      baseUrl: String((aiConfig as { baseUrl?: unknown }).baseUrl ?? defaultSiteConfig.aiConfig.baseUrl),
      model: String((aiConfig as { model?: unknown }).model ?? defaultSiteConfig.aiConfig.model),
      visionModel: String((aiConfig as { visionModel?: unknown }).visionModel ?? defaultSiteConfig.aiConfig.visionModel),
      systemPrompt:
        typeof savedSystemPrompt !== "string" ||
        savedSystemPrompt.trim() === ""
          ? defaultSiteConfig.aiConfig.systemPrompt
          : savedSystemPrompt,
    },
    musicConfig: {
      ...defaultSiteConfig.musicConfig,
      ...(musicConfig as Partial<SiteConfig['musicConfig']> ?? {}),
      // 只接受两个已知值，其余（含历史数据里缺失的字段）一律退回默认的 r2
      source: (musicConfig as { source?: unknown }).source === "netease" ? "netease" : "r2",
    },
    weatherConfig: {
      ...defaultSiteConfig.weatherConfig,
      ...(weatherConfig as Partial<SiteConfig['weatherConfig']> ?? {}),
    },
    bangumiConfig: {
      ...defaultSiteConfig.bangumiConfig,
      ...(bangumiConfig as Partial<SiteConfig['bangumiConfig']> ?? {}),
    },
  };
}

export function toPublicSiteConfig(config: SiteConfig): SiteConfig {
  return {
    ...config,
    aiConfig: {
      ...config.aiConfig,
      apiKey: "",
    },
    weatherConfig: {
      ...config.weatherConfig,
      apiKey: "",
    },
    bangumiConfig: {
      ...config.bangumiConfig,
      token: "",
    },
  };
}
