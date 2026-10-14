# 部署指南

本文档描述 RikkaBlog 当前代码的 Cloudflare Workers + D1 + R2 部署流程。

## 前置条件

- 已安装依赖：`pnpm install`（未装 pnpm 可执行 `npm install -g pnpm`；`package.json` 的 deploy 脚本内部使用 pnpm）
- 已登录 Wrangler：`npx wrangler login`（或使用 Cloudflare API Token）
- 已创建 GitHub OAuth App：
  - Homepage URL：`https://blog.926448.xyz`
  - Authorization callback URL：`https://blog.926448.xyz/auth/callback`

## 环境变量设计

- `wrangler.jsonc` 的 `vars` 只保留与部署结构相关的 `NODE_ENV`、`VITE_PORT`
- `APP_BASE_URL` 与所有密钥**不写入配置文件**：
  - 本地开发：放在 `.dev.vars`（已被 `.gitignore` 忽略，参考 `env.example`）
  - 线上环境：通过 `wrangler secret put --env production` 或 dashboard 的 Variables and Secrets 配置（Secret 不会被后续 deploy 覆盖）
- R2 / D1 属于资源绑定，Cloudflare 平台要求必须声明在 `wrangler.jsonc` 中，应用代码只使用绑定名（`DB` / `IMAGES` / `ASSETS`），不写死资源名

## 步骤 1：创建生产 D1 数据库

`wrangler.jsonc` 的 `env.production.d1_databases` 已指向 `rikka-blog-db`。若该库尚未在账号中创建：

```bash
npx wrangler d1 create rikka-blog-db
```

把输出中的真实 `database_id` 替换进 `wrangler.jsonc`。已存在则跳过。

## 步骤 2：创建 R2 存储桶

```bash
npx wrangler r2 bucket create rikka-blog-images
```

或在 dashboard → R2 Object Storage → Create bucket 创建，名称必须与 `wrangler.jsonc` 中 `bucket_name` 一致（当前为 `rikka-blog-images`）。

## 步骤 3：应用数据库迁移（建表）

```bash
npx wrangler d1 migrations apply DB --env production --remote
```

## 步骤 4：配置线上 Secrets

```bash
npx wrangler secret put APP_BASE_URL --env production       # 填 https://blog.926448.xyz
npx wrangler secret put GITHUB_CLIENT_ID --env production
npx wrangler secret put GITHUB_CLIENT_SECRET --env production
npx wrangler secret put ADMIN_GITHUB_IDS --env production   # 站长 GitHub 数字 ID，逗号分隔，见步骤 8
npx wrangler secret put CF_ACCOUNT_ID --env production      # 可选，后台 Cloudflare 用量面板
npx wrangler secret put CF_API_TOKEN --env production       # 可选，建议仅授予 Account Analytics Read 权限
npx wrangler secret put QWEATHER_KEY --env production       # 可选，天气接口
```

每条命令回车后粘贴对应值。`NODE_ENV`、`VITE_PORT` 已在 `wrangler.jsonc` 的 vars 中，无需重复设置。

`ADMIN_GITHUB_IDS` 用于指定站长，**必须填 GitHub 的数字 ID**（不是用户名）：

```bash
# 用 GitHub API 查询自己的数字 ID，返回 JSON 里的 "id" 字段
curl -s https://api.github.com/users/<你的GitHub用户名>
```

填好后，该账号首次 GitHub 登录即自动获得 `admin` 角色，无需手工执行 SQL。多个站长用英文逗号分隔，例如 `204722146,341101127`。

## 步骤 5：本地验证

```bash
pnpm typecheck
pnpm test --run
pnpm build
```

## 步骤 6：构建并发布

```bash
pnpm deploy
```

`pnpm deploy` 会先执行 `generate:html`、`build:client`、`build:server`，再执行 `wrangler deploy --env production`。

若使用 npm，可手动等价执行：

```bash
npm run db:migrate:prod
npm run generate:html
npm run build:client
npm run build:server
npx wrangler deploy --env production
```

部署成功后输出 Worker 的 `*.workers.dev` 访问地址。

## 步骤 7：绑定自定义域名

1. dashboard → Workers & Pages → `luy-blog` → Settings → Domains & Routes → Add → Custom domain → 填 `blog.926448.xyz`
2. 前提：该域名已作为 Zone 加入当前 Cloudflare 账号且 DNS 由 Cloudflare 托管
3. 仅用 `*.workers.dev` 测试时可跳过本步

## 步骤 8：管理员提权

有两种方式，**推荐方式一**。

### 方式一：环境变量白名单（推荐）

已在步骤 4 配置 `ADMIN_GITHUB_IDS` 时，该账号首次 GitHub 登录即自动成为管理员，无需任何手工操作。

登录时会按 GitHub **数字 ID** 比对白名单：

- **命中** → 强制设为 `admin`
- **未命中** → 不写入 `role`，保留数据库中现有值（**只升不降**）

「只升不降」是刻意设计：避免环境变量配置失误剥夺已有权限，导致库中零管理员而无人可提权（`getOwnerId()` 返回 `null` 时所有角色变更接口都会 403）。因此它同时也是**死锁逃生通道**——即使管理员被全部误删，白名单账号登录一次即可恢复。

### 方式二：手工 SQL

未配置环境变量时，先访问站点完成一次 GitHub 登录（在 `users` 表生成记录），再提权：

```bash
# 用 GitHub 数字 ID 定位（永久不变）
npx wrangler d1 execute DB --env production --remote \
  --command "UPDATE users SET role='admin' WHERE github_id='<你的GitHub数字ID>'"
```

> ⚠️ **不要用 `WHERE username='...'` 定位。** 用户名会在每次登录时被覆盖，且 GitHub 允许改名——改名后释放的旧用户名可被他人抢注，届时按用户名提权会命中**陌生人的账号**。数字 ID 由 GitHub 保证不复用，是唯一稳定的身份锚点。

提权后访问 `/admin` 进入后台，在「站点配置」页面配置 AI 模型、API Key、站点文案等（这些属于运行时配置，存储在 D1，与环境变量无关）。

后续新增管理员可直接在后台「用户」页面点「设为管理员」，该操作按内部主键 `users.id` 定位（不是用户名），不存在同名误判风险。只有站长可执行提权/降级，且站长自身不可被变更。

上线检查

- `/` 能返回生产 SSR 页面，`/assets/*` 静态资源正常
- `/rss.xml`、`/feed.xml`、`/sitemap.xml` 正常
- GitHub 登录完整走通
- 后台 `/admin` 可访问，粘贴图片能正常上传显示（验证 `IMAGES` R2 绑定生效）
- 未登录访问 `/api/admin/*`、`/api/ai/*` 会被拒绝（401/403）

数据说明

- 线上与本地（`.wrangler/state` 模拟 D1/R2）数据完全独立，本地测试内容不会上线
- 友链自动填充在生产环境启用严格 SSRF 防护（仅允许 80/443 端口的公网地址），抓取 localhost 会被拦截，属预期行为

网易云歌单与 Workers 出口 IP 风控

网易云音乐对数据中心 IP 有风控，`*.workers.dev` 共享 IP 池命中率很高，本地或家宽部署正常、CF Workers 上返回 `code=-462`（风控码）就是这个原因，不是配置错误。本项目已做三层处理：

1. 多端点兜底：依次尝试 3 个域名 x 4 个接口版本，任一返回 `code:200` 即成功
2. D1 持久化缓存：歌单成功获取时写入 `site_settings`，最多保留 8 个歌单 / 7 天
3. 降级播放：接口全挂时吐出上次成功的歌单，播放器显示琥珀色「歌单接口暂时不可用，正在播放上次缓存的歌单」，歌曲仍可正常播放

仍建议在步骤 7 绑定自定义域名，让 Worker 走你自己的域名出口，比 `workers.dev` 的共享 IP 池更不容易被风控。冷启动首次访问若缓存为空且接口被风控，会短暂出现「歌单加载失败，已回退单曲」，属预期。
