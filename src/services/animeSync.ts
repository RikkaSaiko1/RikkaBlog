// 追番同步：把 Bangumi 收藏列表落到本地 anime_entries。
//
// 后台「同步」按钮和前台 /anime 的陈旧数据后台刷新都走这里，
// 避免两处各写一份 upsert 逻辑后字段对不上。

import { eq } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "../db/schema";
import { animeEntries } from "../db/schema";
import { fetchAllBangumiCollections, mapCollectionsToAnime } from "./bangumi";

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
