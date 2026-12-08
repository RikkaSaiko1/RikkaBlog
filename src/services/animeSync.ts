// 追番同步：把 Bangumi 收藏列表落到本地 anime_entries。
//
// 后台「同步」按钮和前台 /anime 的陈旧数据后台刷新都走这里，
// 避免两处各写一份 upsert 逻辑后字段对不上。

import { eq } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "../db/schema";
import { animeEntries } from "../db/schema";
import {
  fetchAllBangumiCollections,
  fetchBangumiSubject,
  mapCollectionsToAnime,
  mapSubjectToAnime,
  type BangumiAnimeDraft,
} from "./bangumi";

// 收藏列表内嵌的 subject 只有 short_summary，长度在 120 字左右且会在句中截断。
// 短于这个长度就认为拿到的不是完整简介，补拉一次条目详情端点。
const SUMMARY_ENOUGH_LENGTH = 200;
// 补详情是串行请求，加个小间隔，避免一次同步把 Bangumi 打到限流。
const DETAIL_FETCH_DELAY_MS = 150;
// 兜底上限：本地条目再多也不会一次补超过这么多条
const MAX_DETAIL_FETCHES = 40;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// 用条目详情端点补全简介/标签（列表接口给的是截断版）。
// 详情拿不到就保持列表里的值，不让一次网络抖动把同步搞挂。
async function enrichDraftDetails(drafts: BangumiAnimeDraft[], token: string | null): Promise<void> {
  let fetched = 0;
  for (const draft of drafts) {
    if (fetched >= MAX_DETAIL_FETCHES) return;
    const summaryTooShort = !draft.summary || draft.summary.length < SUMMARY_ENOUGH_LENGTH;
    const tagsMissing = !draft.tags || draft.tags.length === 0;
    if (!summaryTooShort && !tagsMissing) continue;

    if (fetched > 0) await sleep(DETAIL_FETCH_DELAY_MS);
    fetched += 1;
    try {
      const detail = mapSubjectToAnime(await fetchBangumiSubject(draft.bangumiId, { token }));
      if (!detail) continue;
      if (detail.summary && detail.summary.length > (draft.summary?.length ?? 0)) draft.summary = detail.summary;
      if (detail.tags && detail.tags.length > 0) draft.tags = detail.tags;
      draft.total = draft.total ?? detail.total;
      draft.scoreX10 = draft.scoreX10 ?? detail.scoreX10;
      draft.cover = draft.cover ?? detail.cover;
      draft.airDate = draft.airDate ?? detail.airDate;
      draft.season = draft.season ?? detail.season;
    } catch (error) {
      console.warn(
        `bangumi subject ${draft.bangumiId} detail fetch failed:`,
        error instanceof Error ? error.message : error,
      );
    }
  }
}

export type AnimeSyncResult = {
  created: number;
  updated: number;
  total: number;
  // Bangumi 上已删除收藏的本地条目数（同步时自动删除）
  removed: number;
};

export async function syncAnimeFromBangumi(
  db: DrizzleD1Database<typeof schema>,
  options: { username: string; token?: string | null },
): Promise<AnimeSyncResult> {
  const username = options.username.trim();
  if (!username) throw new Error("请先在站点配置里填写 Bangumi 用户名");

  const drafts = mapCollectionsToAnime(await fetchAllBangumiCollections(username, { token: options.token ?? null }));
  await enrichDraftDetails(drafts, options.token ?? null);

  const existingRows = await db.select().from(animeEntries);
  const byBangumiId = new Map<number, (typeof existingRows)[number]>();
  for (const row of existingRows) {
    if (typeof row.bangumiId === "number") byBangumiId.set(row.bangumiId, row);
  }

  let created = 0;
  let updated = 0;
  const now = new Date();

  for (const draft of drafts) {
    const existing = byBangumiId.get(draft.bangumiId);
    if (existing) {
      await db
        .update(animeEntries)
        .set({
          title: draft.title,
          season: draft.season ?? existing.season,
          airDate: draft.airDate ?? existing.airDate,
          status: draft.status,
          watched: draft.watched,
          total: draft.total ?? existing.total,
          ratingX10: draft.ratingX10,
          scoreX10: draft.scoreX10 ?? existing.scoreX10,
          note: draft.note,
          cover: draft.cover ?? existing.cover,
          // 简介/标签以 Bangumi 为准；bgm 取不到时保留本地已有值，避免把用户填的清空
          summary: draft.summary ?? existing.summary,
          tags: draft.tags ?? existing.tags,
          updatedAt: now,
        })
        .where(eq(animeEntries.id, existing.id));
      updated += 1;
    } else {
      await db.insert(animeEntries).values({
        title: draft.title,
        season: draft.season,
        airDate: draft.airDate,
        status: draft.status,
        watched: draft.watched,
        total: draft.total,
        ratingX10: draft.ratingX10,
        scoreX10: draft.scoreX10,
        note: draft.note,
        cover: draft.cover,
        summary: draft.summary,
        tags: draft.tags,
        bangumiId: draft.bangumiId,
        updatedAt: now,
      });
      created += 1;
    }
  }

  // 本地有、Bangumi 上已经没有的关联条目：用户已在 bgm 删除收藏，自动删掉。
  const removedIds = [...byBangumiId.entries()]
    .filter(([id]) => !drafts.some((draft) => draft.bangumiId === id))
    .map(([id, row]) => row.id);
  for (const id of removedIds) {
    await db.delete(animeEntries).where(eq(animeEntries.id, id));
  }

  return { created, updated, total: drafts.length, removed: removedIds.length };
}
