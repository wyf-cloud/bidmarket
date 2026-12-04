# 标书报价 · 任务撮合平台

无服务器方案：静态前端放 GitHub Pages / Cloudflare Pages，注册、登录、数据库、权限、文件存储、实时消息全部由 Supabase 承担。无需自建服务器；管理员 SMTP 设置由 Supabase Edge Function 处理。

```
bidmarket/
├─ supabase/schema.sql      # v1 基础表 + v2 消息互评 + v3 附件/通知/举报
├─ docs/                    # 纯静态站点，GitHub Pages 的 /docs 目录
│  ├─ index.html
│  ├─ start.bat             # 本地预览：起服务并打开浏览器
│  └─ assets/
│     ├─ config.js          # 前端公开 URL / anon key
│     ├─ lib.js             # Supabase 客户端、状态、工具
│     ├─ ui.js              # 顶栏、卡片、弹窗、附件列表
│     ├─ views-feed.js      # 首页 / 大厅 / 任务详情 / 发布编辑
│     ├─ views-jobs.js      # 招聘：大厅 / 岗位 / 简历 / 投递 / 面试沟通
│     ├─ views-auth.js      # 注册登录 / 找回 / 我的 / 设置 / 通知
│     ├─ views-admin.js     # 管理后台 / 怎么用 / 404
│     ├─ app.js             # 路由、启动、实时通知
│     └─ style.css
└─ README.md
```

## 功能清单

**账号**
- 使用真实邮箱注册：先输入 6 位验证码，再设置昵称和密码；登录仅使用邮箱和密码
- 找回密码：输入发送到注册邮箱的数字验证码，再设置新密码
- 修改密码、编辑昵称 / 简介 / 手机号 / 微信
- 联系方式单独存表，仅本人和管理员可见

**任务**
- 发布后进入「待审核」，管理员通过才出现在任务大厅；驳回会通知发布者并附原因
- 编辑、取消、删除（招募中才可编辑）
- 任务大厅：关键词搜索、类型筛选、状态筛选（在招 / 未过期 / 已过期 / 已结束-已下架 / 全部）、按最新 / 预算 / 截止时间排序、分页加载
- 任务以纯文字描述发布，平台不接收招标文件（节约出网流量，涉密资料线下沟通）
- 举报任务

**交易**
- 提交报价（金额 / 工期 / 方案）、撤回报价、一任务一人一价
- 发布方查看全部报价并选定，其余自动置为未中标
- 交付闭环：中标方标记交付 → 双方线下交付 → 发布方确认完成
- 站内消息，**Supabase Realtime 实时推送**
- 完成后互评，评分自动累计到信用分

**招聘**
- 企业 / 团队发布岗位（全职 / 兼职 / 远程 / 项目制），**审核通过才上线**；改内容自动回到待审核
- 在线简历（一人一份、纯文字、不接收附件），默认仅投递后可见
- 投递 / 撤回 / 重新投递；一岗一人一条，被驳回后不再接受重复投递
- 投递后站内沟通；**邀面试后双方才可见手机号与微信**
- 招聘方管理投递、写内部备注；求职者在「我的」里查看投递进度

**通知**
- 新报价、被选定、未中标、新消息、任务状态变化都会写入站内通知
- 顶栏铃铛未读数，实时刷新
- 通知中心可逐条已读 / 全部已读

**管理**
- 概览统计、用户认证 / 封禁、任务下架、岗位审核与下架、举报处理
- 「管理 → 设置 → 发件邮箱 / SMTP」：配置服务器、端口、用户名、授权码、发件邮箱和名称
- 封禁用户无法发布、报价、投递、发消息（数据库层强制）

## 本地预览（重要）

**不要直接双击 `index.html`。** 浏览器在 `file://` 协议下会拦截 ES 模块，
页面只会剩下顶栏和页脚，中间是空的。必须用 HTTP 打开：

- 双击 `docs/start.bat`（自动起服务并打开浏览器），或
- 在 `docs/` 目录执行 `python -m http.server 8000`，访问 `http://localhost:8000/`
- 或用 VS Code 的 Live Server 插件

用 HTTP 打开后，如果 `config.js` 还是空的，会自动进入**演示模式**：
用内存假数据把首页、大厅、详情、报价、消息、互评、后台全部跑起来，不联网、不需要 Supabase。
顶部横幅可以切换三种身份（发布方 / 服务方 / 未认证用户），数据刷新即重置。演示验证码为 `123456`，不会发邮件。

点横幅右侧「接入真实数据库」会显示正式环境的接入步骤。

## 上线与账号切换

- **全新站点**：按顺序执行 `supabase/schema.sql`、`supabase/migrations/2026-11-27-recruit.sql`、`supabase/migrations/2026-12-03-email-registration.sql`、`supabase/migrations/2026-12-04-admin-user-emails.sql`。在 `docs/assets/config.js` 填入项目 URL 和公开 anon key。配置 SMTP、验证码模板及 Edge Function 后，部署网站（GitHub Pages：`main` / `/docs`）。
- **已有站点**：按 [邮箱注册上线与旧账号清理手册](supabase/maintenance/email-registration-rollout.md) 切换。旧账号清理是独立的维护操作，不会随迁移或发版运行。先预演、备份并核对关联数据，再决定是否提交清理。
- 必须开启 **Confirm email**，并使用只展示验证码、不含登录链接的邮件模板。切换时用 `tools/configure-email-auth.mjs` 核对实际 Auth 配置，单改页面不等于生效。

不要把 SMTP 授权码、管理 API 令牌、`service_role` key 或数据库密码写进前端、工单或 Git 仓库。

## 推送到 GitHub（本机特调）

这台机器的 git 有两个坑：全局代理指向 `127.0.0.1:12450`（没有监听），
以及 schannel 后端报 `SEC_E_NO_CREDENTIALS`。实测下面这套能连通：

```bash
cd bidmarket
git init
git add .
git config user.name "你的名字"
git config user.email "你的邮箱"
git commit -m "init: bidmarket"
git branch -M main
git remote add origin https://github.com/<用户名>/<仓库名>.git
git -c http.proxy= -c https.proxy= -c http.sslBackend=openssl push -u origin main
```

关键是 `-c http.sslBackend=openssl` 和 `-c http.proxy=` 两个覆盖参数，不用改全局配置。
如果仍然失败，用 GitHub Desktop 或网页版「Upload files」也能完成首次上传。

## 环境自检

部署并填好 `config.js` 后，访问 `#/health`（页脚也有入口）：

- 逐项检查配置、14 张表、10 个数据库函数、存储桶、实时订阅、当前用户资料
- 全部通过才算真正接通
- 还有「写入自检」，会建一条任务再删掉，验证写权限
- 失败项可以一键复制，直接贴出来排查

## 管理员与发件邮箱

站点上线后，指定的管理员须先通过新流程完成邮箱验证。由 Supabase 项目管理员按[手册中的 SQL](supabase/maintenance/email-registration-rollout.md#恢复管理员并验收)为该邮箱新建的账号授予权限；站点不自动给首位用户授予管理员权限。

后台修改 SMTP 只会保存配置，不代表邮件投递成功。端口支持 465（TLS）和 587（STARTTLS）；主机名来自服务端允许列表，授权码保存后不回显。第一次配置可直接在 Supabase 项目后台完成。

**用户注册邮箱**：「管理 → 用户」从 Auth 读取注册邮箱，仅未被封禁的管理员可查看。发布新版前，在 Supabase SQL Editor 执行 [用户邮箱迁移](supabase/migrations/2026-12-04-admin-user-emails.sql)（需已安装招聘与邮箱注册迁移），再发布 `docs/`。该迁移只新增查询函数，不改现有用户资料。

## 待审核邮件

用户新发布任务或岗位进入待审核时，后台会通知邮箱已验证、未被封禁的管理员。管理员在「管理 → 设置 → 审核通知邮件」试发并保存 QQ 发件邮箱和 SMTP 授权码，首次启用需独立于注册邮件配置。部署、验证及停用步骤见 [审核邮件上线手册](supabase/maintenance/review-mail-rollout.md)。

## 权限模型

所有访问控制都在数据库 RLS 里，前端绕不过去：

| 对象 | 谁能读 | 谁能写 |
|---|---|---|
| `profiles` | 所有人（不含联系方式） | 本人；管理员可改认证/封禁 |
| `profile_contacts` | 本人、管理员；邀面试/录用关系的对方 | 本人 |
| `tasks` | 招募中所有人；其余仅发布者与报价方 | 发布者；管理员可删 |
| `bids` | 接单方看自己；发布者看全部 | 接单方插入、撤回 |
| `messages` | 仅任务双方 | 仅任务双方 |
| `reviews` | 仅任务双方 | 只能通过 `submit_review()` |
| `notifications` | 本人、管理员 | 只能由触发器写入 |
| `reports` | 举报人、管理员 | 举报人插入；管理员处理 |
| `job_posts` | 在招的公开；其余仅发布者、投递过的人、管理员 | 发布者；管理员审核/下架 |
| `resumes` | 本人、管理员、公开简历、投递关系的招聘方 | 只能本人 |
| `job_applications` | 仅投递双方、管理员 | **只能通过 RPC**（投递/状态流转） |
| `application_messages` | 仅投递双方、管理员 | 仅投递双方 |
| `application_notes` | 仅该投递的招聘方、管理员 | 招聘方 |

关键 RPC（`security definer`，内部校验身份）：`accept_bid`、`mark_delivered`、`confirm_complete`、`cancel_task`、`submit_review`、`apply_job`、`job_app_set_status`、`approve_job`、`reject_job`、`close_job`。

## 纯文字产品

平台**不接收任何文件**，任务是纯文字描述的，招聘模块的在线简历也是纯文字填写的：

- 招标文件、图纸、成稿都走线下（微信群 / 邮件 / 网盘），平台只负责撮合和流程
- 数据库里仍保留 `files` 表与 `attachments` 存储桶，但界面已不再使用，方便以后按需恢复
- 这样做的好处：出网流量几乎只花在 JSON 上，1GB 存储额度不会被标书吃光

## 常见问题

**打开是白屏 / 只有顶栏和页脚**
两种原因，页面上都有兜底提示：

1. `file://` 直接双击打开 —— 用 `start.bat` 或 `python -m http.server`。
2. `cdn.jsdelivr.net` 被网络拦截，Supabase SDK 拉不下来。
   把 `assets/lib.js` 第一行的 CDN 换成 `https://esm.sh/@supabase/supabase-js@2` 再试。

**打开显示「还差一步：配置 Supabase」**
正常，`config.js` 还是空的。填完 URL 和 anon key 才会出现首页。

**收不到验证码**
先检查邮箱地址及垃圾邮件；发送后至少等 60 秒才可重发。管理员检查是否配置了自定义 SMTP、发件邮箱是否获得服务商授权、服务商日志或限额，以及 Auth 里是否开启了邮箱确认并应用了数字验证码模板。

**任务大厅一直加载中**
检查基础表、招聘迁移和邮箱注册迁移是否都已执行；生产环境不要单独重跑旧版 `schema.sql`，否则可能覆盖邮箱注册的权限规则。

## 已知限制

- **没有在线支付**：成交后线下结算。个人做支付接口需要营业执照和商户号。
- **没有备案**：用 `pages.dev` / `github.io` 默认域名不需要备案；绑自定义域名到国内节点则必须 ICP 备案。
- Supabase 免费项目**闲置 7 天会暂停**，低流量期要留意。
- 附件不做病毒扫描；大文件建议先压缩。
- 业务通知只写库 + 实时推送；邮件仅用于账号相关操作。
- 招聘模块不做背景调查、不代发工资、不参与劳动合同；岗位信息由发布者负责，平台只做审核与举报处理。

## 建议的运营节奏

1. 先自己当唯一服务方跑两周，验证有没有人真的发任务。
2. 有真实询盘后再开放服务方入驻，用 `verified` 做人工审核。
3. 交易量稳定后再考虑资金托管、抽佣和发票，那时需要公司主体。

## 招聘模块

- 数据库迁移：[supabase/migrations/2026-11-27-recruit.sql](supabase/migrations/2026-11-27-recruit.sql)（v9，执行一次）
- 界面原型（设计留档，不参与线上导航）：[docs/prototype-recruit.html](docs/prototype-recruit.html)
- 主要路由：`#/jobs`、`#/job/<id>`、`#/resume`、`#/application/<id>`

招聘模块解决的是**长期用工**：企业发岗位、求职者投简历、投递后站内沟通、邀面试、录用。和任务大厅（一次性交付、按件结算）并列，但数据不混。
