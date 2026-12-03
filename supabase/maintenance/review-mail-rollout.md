# 审核及任务报价通知邮件上线手册

这项功能不更改用户账号、管理员权限或现有 Auth 邮件配置。任务、岗位新进入待审核时通知管理员；新报价提交后通知发布者的已验证邮箱。两类通知使用同一套 SMTP，不影响注册及找回密码邮件，不为迁移前的数据补发。

## 部署

1. 确认 `public.tasks`、`public.job_posts`、`public.can_manage_auth_smtp()` 和 Vault 已就绪。对正确的生产项目依次执行 `2026-12-03-review-mail.sql` 和 `2026-12-03-signed-review-mail-dispatch.sql`；各迁移的 DDL 在一个事务中完成。
2. 在 Edge Function Secrets 中设置 `REVIEW_MAIL_SITE_URL`（站点 HTTPS 根路径，含部署子路径）、`REVIEW_MAIL_DEFAULT_SENDER`（可选，供表单预填）、`REVIEW_MAIL_DISPATCH_KEY`（至少 32 字节随机数据的 base64url 文本）。仅部署 `review-mail` 函数；JWT 网关校验按 `config.toml` 关闭，函数自行校验短时效、一次性的调度签名或当前会话及管理员权限。
3. 在 Vault 中创建唯一名为 `bidmarket_review_mail_dispatch` 的条目，其值为一个 JSON 对象，字段为 `url`（该项目的 HTTPS `/functions/v1/review-mail` 端点）和 `key`（与函数相同的调度密钥）。调度密钥不要写入仓库、终端历史或共享日志。
4. 执行 `schedule-review-mail.sql` 启用调度并发布静态前端。每分钟执行一次；未配 SMTP 时不会领取队列。调度请求只发送签名，不会将密钥写进 HTTP 请求队列。检查 `cron.job_run_details` 和对应 `pg_net` 响应；不要读取或展示请求头及 Vault 明文。
5. 启用发布者新报价邮件时，先部署包含报价邮件渲染的新版 `review-mail` 函数（向后兼容旧队列），再执行 `2026-12-03-task-bid-mail.sql`。确认 `review_mail_enqueue_bid` 已启用、队列和发信调度正常。
6. 已验证邮箱的管理员在「管理 → 设置 → 审核通知邮件」使用 QQ 邮箱的 SMTP 授权码试发并保存。确认收件箱收到试发邮件。再提交任务和岗位验证真实通知，检查审核链接进入正确的标签。也可用测试账号提交一笔有效报价，检查邮件只发给发布者，且链接打开该任务；报价已撤回、被拒或任务已取消的情况在发送前跳过。测试用提交请在核验后清理。

## 核验与停用

- 自动化检查使用 `tools/test-review-mail.mjs`（函数）、`tools/test-review-mail-db.mjs`（数据库）和 `tools/test-email-browser.mjs`（表单和两条审核链接）。后两项分别通过 `BIDMARKET_QA_MODULES` 和 `PLAYWRIGHT_MODULE` 指定本地 PGlite 与 Playwright 依赖。
- 发信失败最多尝试 8 次并退避；可按 `review_mail_private.outbox.state` 聚合排查。过期的已处理队列记录会保留 30 天。SMTP 接受邮件与实际到达收件箱应分别确认。
- 仅暂停新报价邮件：禁用 `public.bids` 上的 `review_mail_enqueue_bid`，把尚未发送的 `kind='bid'` 队列标为 `skipped`。保留新的处理函数可继续发送管理员待审邮件。
- 暂停发信：用管理员数据库连接执行 `select cron.unschedule('bidmarket-review-mail');`；待审提交仍会排队。重新执行调度脚本可恢复。需要完全停用队列时另行移除 `public.tasks` 上的 `review_mail_enqueue_task`、`public.job_posts` 上的 `review_mail_enqueue_job` 两个触发器；不删除业务数据或用户账号。
