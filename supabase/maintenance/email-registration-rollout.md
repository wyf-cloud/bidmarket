# 邮箱注册上线与旧账号清理

## 发布顺序

1. **先在独立 Supabase 测试项目部署并跑通收信。** 对新项目按 README 的顺序建表。用真实收件邮箱测注册、登录、重发及密码重置；验证错误码和过期码均不会开通账号。使用独立测试项目运行 `node tools/smoke.mjs` 可验证实际收信及任务流程，需预先配置脚本列出的测试项目、三个邮箱和测试管理员密码。
2. **生产维护窗口开始时冻结注册和业务写入。** 在 Supabase Dashboard 先关闭新用户注册；用下方 `--freeze` 更新并核验邮箱策略。维护窗口内暂停任务、招聘、消息及其他业务写入，包括仍可能访问 API 的旧会话或集成；单挂维护页不会停止 API 写入。保存原 Auth 与 SMTP 配置的恢复方式，并备份数据库及相关 Storage 文件，确认备份覆盖 Auth 数据，且已验证恢复路径。不要将备份作为公开发布产物。
3. **应用数据库与函数改动。** 在生产 SQL Editor 执行 `supabase/migrations/2026-12-03-email-registration.sql`（依赖基础表和招聘迁移）。它不会删除旧用户。随后执行 `supabase/migrations/2026-12-04-admin-user-emails.sql`，启用后台用户列表的注册邮箱。配置生产 SMTP 和 Edge Function Secrets，部署函数及静态前端。先保持生产注册关闭。
4. **预演并决定是否清理。** 在生产 SQL Editor 运行 `reset-old-accounts.sql` 的未修改版本，记录返回的 `cutoff`（统一保存为明确的 UTC 时间）、`auth_users` 及各项影响数量。再次使用固定截止时间核对结果。若仍有业务数据需要保留，先归档或制定迁移方案，不要提交删除。
5. **正式切换。** 核对备份、目标项目、固定截止时间和预演数量。只在确认允许删除预演列出的关联记录后，在 SQL Editor 的脚本副本中填写参数并显式提交。清理后先确认该截止时间前的账号及其资料为 0，再开放注册、恢复指定管理员，并做生产端到端验收。

## Auth 配置

在运行命令的 PowerShell 会话中设置 `SUPABASE_PROJECT_REF`、`SUPABASE_ACCESS_TOKEN` 和 `BIDMARKET_SITE_URL`。站点 URL 应为完整 HTTPS 首页 URL（可带 GitHub Pages 子路径，不带 `#/register`）。令牌需要目标项目 Auth 配置读写权限，使用受控的 Secret 注入；不要把令牌粘贴进公开代码或工单。

```powershell
node tools/configure-email-auth.mjs --plan    # 只预览，不联网
node tools/configure-email-auth.mjs --freeze  # 应用验证码策略，注册保持关闭
node tools/configure-email-auth.mjs --check   # 检查远端策略和 SMTP 是否已录入
node tools/configure-email-auth.mjs --open    # 清理完成且收信验证通过后，才开放注册
```

此策略开启邮箱验证、关闭手机号、匿名、Magic Link 和其他登录提供方；密码至少 8 位。注册及重置邮件只显示 `{{ .Token }}`，验证码 6 位、10 分钟过期，同邮箱发送间隔至少 60 秒。脚本的 `--check` 不会发送邮件，SMTP 已配置或 API 返回成功都不是投递凭证。

## SMTP 与 Edge Function

首次 SMTP 可在 Supabase Dashboard 的 Auth 邮件设置中配置，无须先有站内管理员。使用邮件服务商已授权的发件邮箱和 SMTP 授权码，按服务商说明配置发件域认证。记录已验证可用的配置，以便更换服务商失败时恢复。

在 Supabase 项目的 Edge Function Secrets 中配置：

| 名称 | 用途 |
|---|---|
| `SMTP_ADMIN_ORIGINS` | 允许管理的站点来源，逗号分隔，包含协议及域名/端口，不带路径或末尾斜杠 |
| `SMTP_ALLOWED_HOSTS` | 已审核的 SMTP 主机名，逗号分隔，不写协议或端口 |
| `SMTP_MANAGEMENT_TOKEN` | 有目标项目 Auth 配置读取及修改权限的 Management API 凭据，优先使用最小权限并维护轮换 |
| `SMTP_PROJECT_REF` | 当前 Supabase 项目 ref，与前端使用的项目一致 |

从仓库根目录用已登录的 Supabase CLI 部署：

```powershell
supabase functions deploy admin-auth-smtp --project-ref $env:SUPABASE_PROJECT_REF
```

`supabase/config.toml` 为该函数关闭网关 JWT 验证；函数自身通过 Auth 校验 Bearer，并读取当前资料的管理员和封禁状态。SMTP 授权码只通过 HTTPS 提交至 Supabase Auth 配置，不写入公开站点设置，不回显。后台只允许选择已列入白名单的主机和端口 465 或 587。上线后在「管理 → 设置 → 发件邮箱 / SMTP」修改；实际投递须以收件箱中的验证码验证为准。

## 清理范围、提交与核验

- 默认只返回计数、不删除，事务以 `ROLLBACK` 结束。预演也会短暂锁定关联表，请在维护窗口执行。
- 正式执行时，在 SQL Editor 的副本中将 `transaction_timestamp()` 换为预演核对过的固定 UTC 截止时间（含 `Z` 或 `+00:00`）；把 `expected_users` 的 `NULL` 换为准确账号数量。只有在接受关联业务记录影响时，才把 `allow_business_data_loss` 改为 `true`。最后显式将 `ROLLBACK` 改成 `COMMIT`。不要把带正式参数的副本提交到 Git。
- 清理直接删除截止时间前的 Auth 用户（包括管理员、未完成注册的用户），会级联删除或解除资料、任务、报价、消息、评价、简历、岗位、投递等关联。站点文案和公告不属于账号清理范围。发现仍有关联 Storage 对象时脚本会中止：先备份并用 Storage API 处理，再预演；不要直接删除 `storage.objects` 行。
- 旧账号及会话会被撤销，旧访问令牌可能持续到自身过期；切换后用此前的账号及已打开的旧会话分别确认不能重新登录或写入。备份和审计日志按原保留策略处理，不属于此 SQL 的清理范围。
- `COMMIT` 之前可回滚；提交后需使用已验证的恢复方案，重新注册不会恢复原任务、简历或评价。清理核验可在 SQL Editor 检查 `select count(*) from auth.users where created_at < '<已核对的 UTC 截止时间>'::timestamptz;`，须为 `0`。

## 恢复管理员并验收

由指定人员用预定邮箱走完注册、验证并设置密码。Supabase 项目维护者检查邮箱无误后，只给这一账号重新授予管理员权限：

```sql
update public.profiles p
set is_admin = true
from auth.users u
where p.id = u.id
  and lower(u.email) = lower('请替换为指定管理员邮箱')
  and u.email_confirmed_at is not null
returning p.id, u.email;
```

确认恰好一行返回，管理员重新登录后检查 SMTP 设置和现有站点设置。用一个非管理员邮箱验收：验证码能送达、错码拒绝、正确码开通、已用码不能再次使用、新密码能登录、找回密码能收到独立验证码。给用户的切换公告应说明原账号不可用、必须用真实邮箱重新注册，以及历史业务记录是否保留。


## 本地验证命令（不访问生产）

```powershell
npm install --prefix .tmp/email-qa playwright @electric-sql/pglite
$env:BIDMARKET_QA_MODULES = (Resolve-Path .tmp/email-qa/package.json).Path
$env:PLAYWRIGHT_MODULE = (Resolve-Path .tmp/email-qa/node_modules/playwright).Path
# 使用已安装的 Chromium 或 Edge 可执行文件；也可先安装 Playwright Chromium 并省略此变量
$env:GAME_CHROME = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
node --test tools/test-email-auth.mjs
node tools/test-email-db.mjs
node tools/test-email-browser.mjs
```

数据库测试用 PGlite，浏览器测试使用演示账号和模拟 SMTP API。两者均不会发送真实邮件或修改线上环境。
