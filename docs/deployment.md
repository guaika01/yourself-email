# Workers v2 部署指南

当前实例已发布至 https://yourself-email-v2.hocgin.workers.dev，发布资源与验证结果见 [发布记录](release.md)。以下创建资源步骤用于首次部署到新环境。

## 1. 创建全新存储

在 `workers/` 执行（不要使用旧 D1 的 ID）：

```sh
pnpm exec wrangler d1 create yourself-email-v2
pnpm exec wrangler r2 bucket create yourself-email-v2
```

把新 D1 ID 写入 `wrangler.jsonc` 的 `DB` 绑定。R2 保持私有，不启用 public development URL／公开域名。`00000000-0000-0000-0000-000000000000` 是仅用于本地开发和 dry-run 的占位 ID，生产前必须替换。初始化没有默认用户、邮箱或通配授权。

```sh
pnpm db:migrate:remote
```

兼容日期固定为 `2026-11-10`，对应本次验证所用 workerd 支持的最新日期。

## 2. 配置 Cloudflare Access

在 Cloudflare Zero Trust 的 Access 应用中添加自托管应用，目标填写 `应用域名/api/auth/access`。创建 Allow 策略，仅包含管理员邮箱。该路径用于管理员通过 Cloudflare 登录，普通邮箱使用应用内密码登录。不要将整个域名设为 Access 必经路径，否则普通邮箱无法进入。

- 从应用的其他设置中复制 Application Audience (AUD) Tag。
- 从 Zero Trust 设置中获取团队域名，格式为 `https://<team>.cloudflareaccess.com`。
- 将两者分别设置为 `ACCESS_AUD` 和 `ACCESS_TEAM_DOMAIN`。应用验证 Access JWT 的签名、issuer、audience 和有效期。
- `ADMIN_EMAIL` 应与 Access 验证的管理员邮箱一致。现有 Dove 身份绑定会拒绝自动重新绑定，需要先核查并迁移对应用户身份。
- 域名级 Access 保护也会限制外部 API 客户端；如需开放机器 API，须单独设计受保护的服务访问策略，并保留应用的 Bearer 权限检查。
- 管理员在邮箱管理中编辑邮箱，生成一次性激活链接，通过安全渠道交给使用者。链接 24 小时有效，使用者自行设置至少 12 位密码。重新生成会重置密码并撤销该账号会话。
- 密码哈希使用随机盐和由 `WEBHOOK_MASTER_KEY` 派生的专用密钥。轮换此密钥会使现有密码无法验证，需要为用户重新生成激活链接。

## 3. 构建、配置和部署

可直接编辑非敏感 Wrangler vars/bindings，也可设置 shell 环境变量 `ADMIN_EMAIL APP_URL D1_DATABASE_ID R2_BUCKET_NAME ACCESS_TEAM_DOMAIN ACCESS_AUD` 后执行 `node scripts/configure-deploy.mjs`。该脚本只生成非敏感配置。

```sh
pnpm install --frozen-lockfile
pnpm cf:types
pnpm typecheck
pnpm test
pnpm deploy:check
pnpm build
# 首次部署可用权限为 0600 的 JSON 文件原子上传 Secret：
pnpm exec wrangler deploy --secrets-file /absolute/path/mail-secrets.json
```

JSON 文件只包含 WEBHOOK_MASTER_KEY，保存在仓库外，部署后删除。不要将 Secret 放进命令参数。

使用 Cloudflare 控制台为新 Worker 绑定 Web 自定义域名。先在临时应用域名验证 SSO 和权限，正式切换时同步修改 APP_URL 和 Access 应用目标。

## 4. 连接每个邮件域名

1. 在 Cloudflare 托管 DNS。
2. 按 [Email Sending 入门](https://developers.cloudflare.com/email-service/get-started/send-emails/) 接入每个发信域名并完成 DNS 验证。后台开关不代替 Cloudflare 验证。
3. 在每个域名的 Email Routing 中启用邮件路由，Catch-all 指向新 Worker。启用中的已接入域名收到未创建地址的来信时，应用会自动创建对应普通邮箱，管理员刷新后可查看并按需授权；未接入域名、停用域名及停用邮箱仍会拒收。
4. 使用管理员登录应用，添加域名与收件地址，为用户分别分配读取、发送权限。
5. 向各域名下配置的邮箱发送真实测试邮件，并验证附件、回复及外部收件地址投递。平台日志和收件结果一起验证，不能只看 API accepted。

应用最多允许 50 个 To/Cc/Bcc 地址，单个上传 18 MiB，总邮件按保守 MIME 编码预算限制至 25 MiB。Cloudflare 账户级配额／限流仍然适用。`EMAIL` 不限制外部收件人，业务发件地址由后端邮箱授权限制。

## 5. GitHub Actions

`production` environment Variables：`WORKER_NAME`、`ADMIN_EMAIL`、`APP_URL`、`D1_DATABASE_ID`、`D1_DATABASE_NAME`、`R2_BUCKET_NAME`、`SSO_CLIENT_ID`、`SSO_RESOURCE`，可选 `SSO_ISSUER` 和 `WEBHOOK_QUEUE_NAME`。未设置队列名时使用 `yourself-email-webhooks`，请提前创建该队列。

Secrets：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`WEBHOOK_MASTER_KEY`。Token 需要目标账号的 Workers 脚本发布、D1 迁移及 R2/Email/Queue 绑定所需权限，按 Cloudflare 对所用命令的当前权限要求配置。Webhook 密钥为 base64 编码的 32 字节随机值，已有部署应保留原值以解密已保存的 Webhook 密钥。

PR、`codex/**`、`main` 都运行检查。生产发布仅由 Actions 中针对 main 的手动运行触发，检查、配置和凭据验证通过后构建并执行 dry-run，再应用增量迁移并发布。可在 GitHub environment 设置发布审批。

生产配置生成时使用 `WORKER_NAME` 作为目标 Worker，并从 `APP_URL` 的域名生成自定义域路由。已有部署应先核对 Worker 名称、域名和数据库 ID。使用 GitHub Actions 发布时，请在 Cloudflare 的 Workers Builds 中停用同一 Worker 的自动部署，避免两个流程互相覆盖。Cloudflare Email Routing 仍需单独配置。

例如目标 Worker 为 `yourself-email` 且应用域名为 `mail.xmsuguo.com` 时，分别填写 `WORKER_NAME=yourself-email` 和 `APP_URL=https://mail.xmsuguo.com`。其余资源标识和 SSO 信息须填写实际值。

## 6. 切换与回退

- 完成验证后，切换 Web 自定义域名和各邮件域名的 Catch-all 路由至新 Worker。
- 保留旧 Pages／Worker 部署与旧 D1，旧 Terraform 已归档，不执行 apply/destroy。
- 回退时切回 Web 域名及收件路由；新旧数据分开保存，新库邮件不自动同步到旧库。
- 新前端将注册缓存退役脚本，清除旧 Workbox/Next PWA 缓存并注销 Service Worker。API 与附件响应禁止缓存。
- 上线后检查 Workers 日志中的 `oidc_callback_failed`、`email_send_failed`、运行时 email 失败及 R2/D1 错误；日志不包含正文、令牌和 Secret。

旧部署、旧数据库及现有邮件收件路由保留。真实域名接入后再在后台创建对应邮箱；不要把旧数据库 ID 配置给 v2。
# Optional Resend sending and Cloudflare routing

For a subdomain such as `inbox.example.com`, verify the domain in Resend for sending. Add only the DNS records shown for sending. Keep the existing Cloudflare inbound MX records and the root domain's MX records unchanged.

Set the following GitHub **production environment** variables to enable the integration:

| Variable | Value |
| --- | --- |
| `RESEND_SENDER_DOMAIN` | Exact verified sending domain, for example `inbox.example.com` |
| `CF_EMAIL_DOMAIN` | Exact inbound subdomain managed by the Worker |
| `CF_EMAIL_ZONE_ID` | Cloudflare zone ID containing the subdomain |

Add production environment secrets `RESEND_API_KEY` and `CF_EMAIL_ROUTING_TOKEN`. Use a Resend sending-only key restricted to the verified domain and a Cloudflare token with Email Routing Rules Edit for the single zone. The deployment workflow transfers these to encrypted Worker secrets. The Worker name is taken from `WORKER_NAME`.

New mailboxes in the configured domain receive a literal Cloudflare rule before the database record is created. Existing mailboxes can use **同步收件路由** in the editor. Conflicting rules are preserved and reported. The subdomain must already have Cloudflare Email Routing DNS configured. Other domains retain their existing behavior. A token with zone-wide rule access can affect other rules if compromised, so rotate it on expiry and keep it secret.

Resend processes outgoing addresses, message bodies and attachments for the configured domain. Sending acceptance does not guarantee delivery. Check the Resend dashboard for delivery status and plan limits.
