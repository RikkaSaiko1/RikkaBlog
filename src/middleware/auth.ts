import { createMiddleware } from "hono/factory";
import { and, eq, gt } from "drizzle-orm";
import { userSessions, users } from "../db/schema";
import type { Bindings } from "../types";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import * as drizzleSchema from "../db/schema";
import { hashSessionToken } from "../utils/encryption";

type Variables = {
  db: DrizzleD1Database<typeof drizzleSchema>;
  user: typeof drizzleSchema.users.$inferSelect;
};

export const authMiddleware = createMiddleware<{
  Bindings: Bindings;
  Variables: Variables;
}>(async (c, next) => {
  const authHeader = c.req.header("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return c.json({ success: false, message: "认证令牌缺失" }, 401);
  }

  const rawToken = authHeader.substring(7);
  const db = c.get("db");

  // 只存摘要：incoming token 先哈希，再与库里（仅摘要）比对。
  // 不再兼容明文存量，避免数据库泄漏时令牌可被直接使用。
  const hashed = await hashSessionToken(rawToken);

  const session = await db.query.userSessions.findFirst({
    where: and(eq(userSessions.sessionToken, hashed), gt(userSessions.expiresAt, new Date())),
  });

  if (!session) {
    return c.json({ success: false, message: "认证令牌无效或已过期" }, 401);
  }

  const user = await db.query.users.findFirst({
    where: eq(users.id, session.userId),
  });

  if (!user) {
    return c.json({ success: false, message: "用户不存在" }, 401);
  }

  if (user.status === "banned") {
    return c.json({ success: false, message: "当前账户已被禁用" }, 403);
  }

  c.set("user", user);
  await next();
});
