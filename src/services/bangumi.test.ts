import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchAllBangumiCollections,
  fetchBangumiCollections,
  fetchBangumiEpisodes,
  mapAnimeToCollectionPayload,
  mapCollectionToAnime,
  mapCollectionsToAnime,
  mapSubjectToAnime,
  pushAnimeToBangumi,
  deleteBangumiCollection,
  searchBangumiSubjects,
  syncBangumiEpisodes,
  updateBangumiCollection,
  type BangumiCollection,
  type BangumiCollectionType,
} from "./bangumi";

afterEach(() => {
  vi.unstubAllGlobals();
});

function collection(overrides: Partial<BangumiCollection> = {}): BangumiCollection {
  return {
    subject_id: 1,
    subject_type: 2,
    ep_status: 0,
    type: 3,
    rate: 0,
    comment: null,
    subject: {
      id: 1,
      name: "Sousou no Frieren",
      name_cn: "葬送的芙莉莲",
      date: "2023-09-29",
      eps: 28,
      images: { common: "https://lain.bgm.tv/pic/cover/c/1.jpg" },
    },
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => body,
  } as unknown as Response;
}

// 写接口成功时 Bangumi 返回 204 且没有响应体
function emptyResponse(status = 204) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => "0" },
    json: async () => {
      throw new Error("204 不应该调用 json()");
    },
    text: async () => "",
  } as unknown as Response;
}

function errorResponse(body: string, status: number) {
  return {
    ok: false,
    status,
    headers: { get: () => null },
    text: async () => body,
    json: async () => JSON.parse(body),
  } as unknown as Response;
}

describe("mapCollectionToAnime", () => {
  it("maps every Bangumi collection type to a local status", () => {
    const expected: Record<BangumiCollectionType, string> = {
      1: "planned",
      2: "completed",
      3: "watching",
      4: "paused",
      5: "dropped",
    };
    for (const [type, status] of Object.entries(expected)) {
      const draft = mapCollectionToAnime(collection({ type: Number(type) as BangumiCollectionType }));
      expect(draft?.status).toBe(status);
    }
  });

  it("reads progress, rating and note off the collection", () => {
    const draft = mapCollectionToAnime(
      collection({ ep_status: 12, rate: 9, comment: "  很稳  " }),
    );
    expect(draft).toMatchObject({
      bangumiId: 1,
      title: "葬送的芙莉莲",
      season: "2023 夏",
      airDate: "2023-09-29",
      watched: 12,
      total: 28,
      ratingX10: 90,
      // 收藏列表内嵌的 subject 没带 score，全站均分应为 null
      scoreX10: null,
      note: "很稳",
      cover: "https://lain.bgm.tv/pic/cover/c/1.jpg",
    });
  });

  it("stores the site-wide average score separately from my rating", () => {
    const draft = mapCollectionToAnime(
      collection({ rate: 0, subject: { id: 1, name: "A", name_cn: "A", date: "2021", score: 6.2 } }),
    );
    expect(draft?.ratingX10).toBeNull();
    expect(draft?.scoreX10).toBe(62);
    // 只有年份时补全成 1 月 1 日
    expect(draft?.airDate).toBe("2021-01-01");
  });

  it("treats an unrated, unstarted entry as null instead of 0", () => {
    const draft = mapCollectionToAnime(collection({ ep_status: 0, rate: 0, comment: "" }));
    expect(draft?.watched).toBeNull();
    expect(draft?.ratingX10).toBeNull();
    expect(draft?.note).toBeNull();
  });

  it("returns null when the subject has no usable title", () => {
    expect(mapCollectionToAnime(collection({ subject: { id: 2, name: "  " } }))).toBeNull();
  });
});

describe("mapCollectionsToAnime", () => {
  it("keeps only the first entry per subject", () => {
    const drafts = mapCollectionsToAnime([
      collection({ type: 1, subject: { id: 7, name: "A" } }),
      collection({ type: 3, subject: { id: 7, name: "A" } }),
      collection({ type: 2, subject: { id: 8, name: "B" } }),
    ]);
    expect(drafts.map((draft) => draft.bangumiId)).toEqual([7, 8]);
  });
});

describe("mapSubjectToAnime", () => {
  it("only fills metadata, leaving progress to the user", () => {
    const draft = mapSubjectToAnime({
      id: 42,
      name: "Original",
      name_cn: "中文名",
      date: "2024-04-01",
      eps: 12,
      images: { large: "https://lain.bgm.tv/pic/cover/l/42.jpg" },
      rating: { score: 8.6 },
    });
    expect(draft).toMatchObject({
      bangumiId: 42,
      title: "中文名",
      season: "2024 春",
      airDate: "2024-04-01",
      status: "planned",
      watched: null,
      total: 12,
      // ratingX10 是「我给的分」，条目详情里的 rating.score 是全站均分
      ratingX10: null,
      scoreX10: 86,
      cover: "https://lain.bgm.tv/pic/cover/l/42.jpg",
    });
  });
});

describe("searchBangumiSubjects", () => {
  it("posts the keyword to the v0 search endpoint with the required User-Agent", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ total: 1, data: [{ id: 3, name: "Frieren", name_cn: "芙莉莲", eps: 28, date: "2023-09-29" }] }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const items = await searchBangumiSubjects("  芙莉莲  ", 30);

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: 3, eps: 28, date: "2023-09-29" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/v0/search/subjects");
    // limit 走查询串（body 里会被忽略），并且夹在 20
    expect(url).toContain("limit=20");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["User-Agent"]).toContain("RikkaBlog");
    expect(JSON.parse(String(init.body))).toEqual({ keyword: "芙莉莲", filter: { type: [2] } });
  });

  it("returns an empty list for a blank keyword without calling the API", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await searchBangumiSubjects("   ")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("fetchBangumiCollections", () => {
  it("passes the token as a Bearer header and clamps the page size", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ data: [], total: 0 }));
    vi.stubGlobal("fetch", fetchMock);

    await fetchBangumiCollections("rikka", 3, { token: "secret", limit: 999, offset: 20 });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/v0/users/rikka/collections");
    expect(url).toContain("type=3");
    expect(url).toContain("limit=50");
    expect(url).toContain("offset=20");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer secret");
  });

  it("surfaces a readable error for a 404", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({}, 404)));
    await expect(fetchBangumiCollections("nobody", 1)).rejects.toThrow("没有找到对应内容");
  });

  it("surfaces a readable error for a 403", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({}, 403)));
    await expect(fetchBangumiCollections("someone", 1)).rejects.toThrow("拒绝访问");
  });
});

describe("fetchAllBangumiCollections", () => {
  it("accumulates pages until a short page is returned", async () => {
    const page1 = Array.from({ length: 2 }, (_, index) => collection({ subject: { id: index + 1, name: `A${index}` } }));
    const page2 = [collection({ subject: { id: 3, name: "A3" } })];
    const fetchMock = vi.fn(async (url: string) => {
      const offset = Number(/offset=(\d+)/.exec(url)?.[1] ?? "0");
      return offset === 0 ? jsonResponse({ data: page1, total: 3 }) : jsonResponse({ data: page2, total: 3 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const all = await fetchAllBangumiCollections("rikka", { types: [3], pageSize: 2 });

    expect(all).toHaveLength(3);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stops at a single request when the first page is short", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ data: [collection()], total: 1 }));
    vi.stubGlobal("fetch", fetchMock);

    const all = await fetchAllBangumiCollections("rikka", { types: [1, 2], pageSize: 10 });

    expect(all).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("mapAnimeToCollectionPayload", () => {
  it("maps local statuses onto Bangumi collection types", () => {
    expect(mapAnimeToCollectionPayload({ status: "planned", ratingX10: null, note: null }).type).toBe(1);
    expect(mapAnimeToCollectionPayload({ status: "completed", ratingX10: null, note: null }).type).toBe(2);
    expect(mapAnimeToCollectionPayload({ status: "watching", ratingX10: null, note: null }).type).toBe(3);
    expect(mapAnimeToCollectionPayload({ status: "paused", ratingX10: null, note: null }).type).toBe(4);
    expect(mapAnimeToCollectionPayload({ status: "dropped", ratingX10: null, note: null }).type).toBe(5);
  });

  it("rounds the 0-100 rating down to Bangumi's 0-10 integer scale", () => {
    expect(mapAnimeToCollectionPayload({ status: "watching", ratingX10: 92, note: null }).rate).toBe(9);
    expect(mapAnimeToCollectionPayload({ status: "watching", ratingX10: 96, note: null }).rate).toBe(10);
    expect(mapAnimeToCollectionPayload({ status: "watching", ratingX10: 0, note: null }).rate).toBe(0);
  });

  it("omits rating and comment when the local values are null, so bgm keeps them", () => {
    const payload = mapAnimeToCollectionPayload({ status: "watching", ratingX10: null, note: null });
    expect("rate" in payload).toBe(false);
    expect("comment" in payload).toBe(false);
  });

  it("trims the note into the comment field", () => {
    expect(mapAnimeToCollectionPayload({ status: "watching", ratingX10: null, note: "  很稳  " }).comment).toBe("很稳");
  });
});

describe("updateBangumiCollection", () => {
  it("POSTs the payload with a Bearer token and tolerates the 204 reply", async () => {
    const fetchMock = vi.fn(async () => emptyResponse());
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      updateBangumiCollection(400602, { type: 3, rate: 9 }, "secret"),
    ).resolves.toBeUndefined();

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.bgm.tv/v0/users/-/collections/400602");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer secret");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body as string)).toEqual({ type: 3, rate: 9 });
  });

  it("refuses to call the API without a token", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(updateBangumiCollection(1, { type: 3 }, "  ")).rejects.toThrow("缺少 Bangumi Access Token");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("includes Bangumi's own explanation on a 400", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => errorResponse('{"title":"Bad Request"}', 400)));
    await expect(updateBangumiCollection(1, { type: 3 }, "secret")).rejects.toThrow("Bad Request");
  });
});

describe("deleteBangumiCollection", () => {
  it("DELETEs the collection with a Bearer token and tolerates the 204 reply", async () => {
    const fetchMock = vi.fn(async () => emptyResponse());
    vi.stubGlobal("fetch", fetchMock);

    await expect(deleteBangumiCollection(400602, "secret")).resolves.toBeUndefined();

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.bgm.tv/v0/users/-/collections/400602");
    expect(init.method).toBe("DELETE");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer secret");
  });

  it("refuses to call the API without a token", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(deleteBangumiCollection(1, "")).rejects.toThrow("缺少 Bangumi Access Token");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("fetchBangumiEpisodes", () => {
  it("asks for main-story episodes and clamps the page size to 200", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ data: [], total: 0 }));
    vi.stubGlobal("fetch", fetchMock);

    await fetchBangumiEpisodes(400602, { limit: 1000, offset: 5 });

    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toContain("subject_id=400602");
    expect(url).toContain("type=0");
    expect(url).toContain("limit=200");
    expect(url).toContain("offset=5");
  });
});

describe("syncBangumiEpisodes", () => {
  const episodes = [1227087, 1227088, 1227089].map((id, index) => ({
    id,
    ep: index + 1,
    sort: index + 1,
    type: 0,
  }));

  it("marks the first N episodes as watched and clears the rest", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "PATCH" ? emptyResponse() : jsonResponse({ data: episodes, total: 3 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(syncBangumiEpisodes(400602, 2, "secret")).resolves.toBe(2);

    const patches = fetchMock.mock.calls
      .filter(([, init]) => (init as RequestInit | undefined)?.method === "PATCH")
      .map(([url, init]) => ({
        url: url as string,
        body: JSON.parse((init as RequestInit).body as string),
      }));

    expect(patches).toHaveLength(2);
    expect(patches[0].url).toContain("/v0/users/-/collections/400602/episodes");
    expect(patches[0].body).toEqual({ episode_id: [1227087, 1227088], type: 2 });
    expect(patches[1].body).toEqual({ episode_id: [1227089], type: 0 });
  });

  it("leaves Bangumi untouched when the local progress is 0", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "PATCH" ? emptyResponse() : jsonResponse({ data: episodes, total: 3 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(syncBangumiEpisodes(400602, 0, "secret")).resolves.toBe(0);
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "PATCH")).toBe(false);
  });

  it("sends a single patch when every episode is watched", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "PATCH" ? emptyResponse() : jsonResponse({ data: episodes, total: 3 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(syncBangumiEpisodes(400602, 99, "secret")).resolves.toBe(3);
    expect(fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "PATCH")).toHaveLength(1);
  });
});

describe("pushAnimeToBangumi", () => {
  it("updates the collection first and then the episode progress", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (init?.method === "PATCH") return emptyResponse();
      if (init?.method === "POST") return emptyResponse();
      return jsonResponse({ data: [{ id: 11, sort: 1, type: 0 }, { id: 12, sort: 2, type: 0 }], total: 2 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await pushAnimeToBangumi(
      { bangumiId: 400602, status: "watching", ratingX10: 85, note: "好看", watched: 1 },
      "secret",
    );

    expect(result).toEqual({
      bangumiId: 400602,
      collection: { type: 3, rate: 9, comment: "好看" },
      episodes: 1,
    });
    expect(calls[0].url).toContain("/v0/users/-/collections/400602");
    expect(calls[0].init?.method).toBe("POST");
    expect(calls[1].url).toContain("subject_id=400602");
  });

  it("skips the episode sync when the local progress is unknown", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "POST" ? emptyResponse() : jsonResponse({ data: [], total: 0 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await pushAnimeToBangumi(
      { bangumiId: 400602, status: "planned", ratingX10: null, note: null, watched: null },
      "secret",
    );

    expect(result.episodes).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects an entry without a Bangumi subject", async () => {
    await expect(
      pushAnimeToBangumi({ bangumiId: 0, status: "watching", ratingX10: null, note: null, watched: null }, "secret"),
    ).rejects.toThrow("没有关联 Bangumi 条目");
  });
});
