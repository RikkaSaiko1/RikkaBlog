import { sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { adminActivityLogs } from "../db/schema";
import * as schema from "../db/schema";

export function createDeletionActivityStatement(
  db: DrizzleD1Database<typeof schema>,
  label: string,
  summary: string,
) {
  return db.insert(adminActivityLogs).values({ label, summary });
}

export function pruneDeletionActivityStatement(db: DrizzleD1Database<typeof schema>) {
  return db.delete(adminActivityLogs).where(sql`created_at < strftime('%s', 'now', '-30 days')`);
}
