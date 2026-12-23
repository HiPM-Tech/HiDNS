# 更新日志

## [2.4.1] - 2026-12-23

补丁版本：自动化工作流新增幂等式自动重试，并修正重试相关的边界问题。

### 新功能

- **幂等式自动重试**：工作流编辑弹窗与列表可勾选「幂等式自动重试」（`retryOnFailure`）。上游超时/错误失败后，每 **15 秒**使用同一触发事件重试，直到成功；同一工作流的下一次匹配触发会取代等待中的重试。重试会重新执行全部动作，仅对幂等动作安全；手动运行不自动重试并会取消等待中的重试。
- **永久错误不重试**：权限、表达式/配置、厂商凭据、记录值非法、记录冲突等永久错误直接停止；仅限流、网络超时、5xx 等可恢复错误进入重试。
- 工作流停用、修改、删除或引擎停止时，取消等待中的重试；重试前重新校验工作流状态与触发条件。

### Bug 修复

- 新触发在无权限或同目标并发锁被跳过时，不再误取消原重试链。
- `PUT /api/workflows/:id` 的 `condition: null` 清空语义不再被 store 的字段补齐逻辑回填。
- 重试日志按 `root.ai.md` §日志相关 9 限流：首次与每 10 次记录一次并带累计次数，避免 15 秒一条刷屏。

### 优化

- 工作流列表可直接勾选幂等式重试，无需进入编辑弹窗。
- 厂商错误新增纯分类函数 `classifyProviderError` / `isRetryableProviderError`，动作层通过 `UpstreamActionError` 携带是否可重试。

## [2.4.0] - 2026-11-28

次版本：DNS 账户支持启用/禁用（新功能），并修正几处社区反馈的显示问题。

### 新功能

- **DNS 账户启用/禁用**（#65）：账户编辑弹窗新增「启用该账户」开关，禁用后不再用于解析、同步与探测（已解析的记录不受影响）；变更记审计 `enable_account` / `disable_account`。此前只能改数据库。
- **提供商分布按域名数统计**（#66）：仪表板「提供商分布」从「账户数」改为「域名数」，副文本保留账户数（`12 个域名 / 2 账户`）。没有域名的提供商仍会出现在列表里，避免「刚接账户还没加域名」看不见；百分比同步按域名数计算。

### Bug 修复

- **MX 记录编辑时「优先级」显示成域名片段**：编辑弹窗的初始值按 `extraFields` 顺序从 `value` 分词取值，而 MX 的优先级是记录行上的独立字段 `record.mx`。结果 `mail.example.com` 会被填成优先级。改为 MX 走独立字段，且不参与 `value` 的分词切片。
- **资源占用曲线一直是平的**：`getCpuPercent()` 用 `Math.round` 取整，空闲服务通常在 0.1% ~ 0.8%，全部被压成 0。改为保留一位小数。

### 变更

- **取消 TXT 单段 255 字节的本地校验**：各厂商对超长 TXT 的处理不一致（自动分段 / 直接拒绝 / 静默截断），本地拦截会把「厂商其实支持」的用法挡在门外。改为放行，真被拒绝时由 `describeProviderError` 返回厂商原话与检查点。

## [2.3.12] - 2026-11-27

补丁版本：修复三个跨方言/认证 bug，新增通行密钥免密登录。

### 新功能

- **通行密钥免密登录**：新增 `POST /auth/webauthn/login`，凭据本身即登录凭证，不需要密码；用通行密钥完成登录后不再要求额外二次验证（本身即强认证）。
    - 邮箱验证策略仍然生效（未验证邮箱时返回 `-4`）—— 通行密钥解决「你是谁」，不解决「邮箱是否可信」。
    - 防枚举：账号不存在 / 未启用通行密钥 / 凭据不匹配统一返回同一句 401。
    - **UV 默认强制**：`WEBAUTHN_REQUIRE_UV` 未设置时按开启处理（`=0` 才关闭），options 与校验两侧同步。免密场景下 UV 是唯一能挡住「静默断言」的位。
    - 审计记录 `factor: 'webauthn'` 与本次是否做了 UV。

### Bug 修复

- **#64 通行密钥登录 100% 失败**：`verifyAuthenticationResponse` 仍用 v10 的 `authenticator: { credentialID, credentialPublicKey }`，v13 要求 `credential: { id, publicKey }` —— 参数不匹配让库读到 `undefined` 并抛 `TypeError: Cannot read properties of undefined (reading 'counter')`。两处调用（`/login`、`/oauth/2fa`）都中招。顺带把 `require()` 解构改为顶层 `import`：`require` 出来是 `any`，这次改名在 `tsc` 阶段完全不可见，正是它能一路带到发布的原因。
- **#63 Email 2FA 在 MySQL/PostgreSQL 上不可用**：`business-adapter` 有 20 处裸 `datetime('now')`（SQLite 专有），在另外两个方言上语法期即 1064。改为 SQL 标准的 `CURRENT_TIMESTAMP`；MySQL 连接补 `timezone: 'Z'` 消除会话时区偏差。
- **#62 MySQL 上邮箱唯一约束缺失**：`CREATE UNIQUE INDEX ... WHERE` 是部分索引语法，MySQL 不支持。改为「生成列 + 唯一索引」：
    - 生成列用 **`STORED`**，不是 issue 建议里的 `PERSISTENT`（后者是 MariaDB 关键字，Oracle MySQL 8 只接受 `VIRTUAL|STORED`）；
    - 宽度 191（utf8mb4 下 764 字节 < COMPACT 行格式的 767 上限）；
    - 约束创建从一次性迁移拆成 `ensureEmailUniqueness`，每次启动执行 —— 2.3.10/2.3.11 已把失败的迁移记为成功，存量库靠迁移永远补不上。
- **启动时每次全库备份**：`PRESERVED_COLUMNS` 只加在 `syncColumns`，`detectChangesNeeded` 仍把 `users.uk_email` 判为 schema 漂移 → 每次启动 `mysqldump`。两处已共用同一份白名单。
- **API 令牌可管理通行密钥**：`/webauthn/*` 四个端点没有 `noTokenAuth`，一枚 DNS 用途令牌就能删除受害者全部通行密钥（若为唯一第二因子则 2FA 归零）或添加攻击者自己的密钥。
- **未认证端点泄露库结构**：`/login` 等 16 处 `catch` 把 `error.message` 直接回传，会暴露 `no such column` / `Duplicate entry ... for key`。新增 `sendInternalError()` 统一「记日志 + 固定文案」。
- **`DB_TYPE=mariadb` 静默回落 SQLite**：未知值会连到一个空 SQLite 库，用户以为连的是 MariaDB。改为启动即失败并提示 MariaDB 不在支持范围。

### 改进

- **厂商错误可读化**：`describeProviderError()` 把阿里云 `InvalidParameter.RecordValueInvalid`、Cloudflare `9003` 等归为「值不合法 / 记录已存在 / 凭据失效 / 触发限流 / 未分类」，并按记录类型给出检查点；响应带 `data.hint` / `data.field`，前端据此把红框打在对的输入框上。
- **SRV/CNAME/MX/NS 目标填 IP 时本地即拦截**：`isValidHostnameCheck('1.2.3.4')` 会把它当合法主机名放过去，最后由厂商返回「记录的值不正确」。
- **TXT 单段超 255 字节提前拦截**：此前允许到 4096 字符，DKIM 这类内容超长时由厂商拒绝。
- **超长邮箱处理**：上限 191 字符（与生成列宽度一致），写入路径全部校验，超长直接 400；存量超长邮箱在启动时置空（不截断 —— 截断会让两个不同邮箱变成同一个），由用户重新绑定。
- **管理员可见厂商原文**：`data.hint` 与 `data.providerCode` 共用同一道门，`role_level >= 2` 才返回原文，普通用户只看到「把时间点提供给管理员」。

### 文档

- `root.ai.md` §代码审核团新增两条：
    - 第 6 条「外部意见的批判性处理」—— issue/PR 建议是**待验证线索**，不是方案；把 `PERSISTENT` 这次的真实案例写成了反例。
    - 第 7 条「全量全方向审核团」—— 发版前 / 跨三层改动 / 涉及认证与迁移时，必须启动 2 个彼此独立的全量审核团。
- `root.ai.md` §数据库驱动明确 **MariaDB 不在支持范围**（未纳入 CI、与 MySQL 有实际 DDL 差异、不为其铺第四类方言分支）。

## [2.3.11] - 2026-11-25

补丁版本：把「记录添加失败」这类错误的可读性补齐 —— 此前用户只能看到厂商的原始码与一句话结论，排错必须找管理员翻日志。

### 改进

- **厂商错误归类并透出可操作提示**：新增 `describeProviderError()`，把阿里云 `InvalidParameter.RecordValueInvalid`、Cloudflare `9003`、DNSPod `-7` 这类厂商码归为「值不合法 / 记录已存在 / 凭据失效 / 触发限流 / 未分类」五类，并按记录类型给出具体检查点。响应体新增 `data.hint`、`data.kind`、`data.providerCode`；无法归类时保留厂商原始错误文本，不丢信息。
- **错误定位到具体输入框**：`validateRecordInput()` 改为返回 `{ field, message }`，记录创建、更新与批量导入的失败响应都带 `data.field`（`name` / `value` / `ttl` / `mx` / `weight`）。前端据此把红框与 `aria-invalid` 打在出错的输入框上，而不是只在弹窗顶部飘一句错误。
- **前端统一拼接提示**：`ensureOk` / `expectData` 现在会把 `data.hint` 拼进 `ApiError.message`，所有页面自动受益，不需要逐个改错误展示。

### Bug 修复

- **SRV / CNAME / MX / NS 的目标填 IP 时给出明确报错**：`isValidHostnameCheck('1.2.3.4')` 会把它当成合法主机名放过去，最后由厂商返回「记录的值不正确」。现按 RFC 2782 等规则拒绝 IP 字面量，并直接说明「必须填主机名，不能填 IP 地址」。
- **TXT 单段超 255 字节提前拦截**：此前本地允许到 4096 字符，超过 DNS 协议单段上限（255 字节）时由厂商拒绝。现在直接提示当前字节数与「需要拆成多段」；已经写成 `"段1" "段2"` 多段引号形式的放行。
- **记录写入失败补上下文日志**：服务端 `warn` 日志现在带域名、提供商、记录类型、记录名、值的字节数与预览、厂商原始错误与归类结果 —— 排错时能直接对上具体请求。

### 测试

新增 21 条用例：`provider-errors`（8 条，归类边界）、`record-value`（13 条，SRV 四段与 IP、CNAME/MX/NS 的 IP 拒绝、TXT 长度与多段、A/AAAA 互斥）。

## [2.3.10] - 2026-11-23

补丁版本：修正 2.3.9 构建与镜像侧的若干回归，并压缩产出体积。

### Bug 修复

- **镜像内提供商图标全部 404**：服务端改为单文件打包后 `__dirname` 从 `server/dist/routes` 变成 `/app`，按 `__dirname/../lib/dns/providers` 解析的图标目录错位。新增 `resolveAssetDir()` 按运行形态列候选（单文件 / tsc 产物 / ts-node / cwd），命中第一个存在的目录。
- **public-suffix 快照从未进过 git**：`server/.gitignore` 的 `data/` 规则把 `server/src/data` 一并忽略了，导致任何干净 clone 与 Docker 构建都读不到该文件，域名分组长期退化成 curated 列表（日志里的 `Embedded public suffix snapshot missing` 一直被忽略）。现已加 `!src/data/` 例外并把 338KB 的快照纳入版本库。
- **`/api/docs` 白屏**：镜像精简时删掉了 `swagger-ui-standalone-preset.js`，而 `swagger-ui-express` 的默认 HTML 会加载它并引用 `SwaggerUIStandalonePreset`。已恢复。
- **启动横幅版本显示 `unknown`**：单文件镜像里没有 `package.json`。版本改由构建期注入（`HIDNS_BUILD_VERSION`），`release.yml` 传 `APP_VERSION`。
- **`.dockerignore` 误伤源码**：`**/data/` 会把 `server/src/data` 一起排除，改为精确排除 `/server/data/` 与 `/client/data/`。

### 优化

- **镜像体积 206 MB → 79 MB（-61.7%）**：服务端 22 个运行时依赖全部是纯 JS，改用 esbuild 打成单文件（9.3 MB，minified），生产阶段不再安装 `node_modules`；`swagger-ui-dist` 锁定 `5.32.1` 并裁剪 sourcemap/es-module 产物；图标只带图片资源。
- **内存**：`workflow/access.ts` 的可访问域名缓存补上过期淘汰与条目上限（此前只判断 TTL，过期条目不删除，每条含完整域名列表）；启动时输出内存基线（info），之后每 10 分钟一条采样（debug）；`NODE_OPTIONS` 默认 `--max-old-space-size=1024`，避免容器里按宿主机内存估算堆上限。
- **构建可复现**：`build-bundle.mjs` 在缺少数据快照时硬失败，而不是静默跳过。

### 已知限制

- `--max-semi-space-size` 经 CI 基准（5 轮取中位数）验证无收益（吞吐 -1.0%，Scavenge 次数相同），未启用。
- `allowed_services` 的服务级门禁尚未全面接线，权限目前以记录与展示为主。

## [2.3.9] - 2026-11-22

### 新功能

#### Dynadot 提供商（全新，真实账号逐项实测）

- 域名列表、记录读取、子记录增删改、**根记录**增删改全部打通；MX 优先级、TTL、SRV（`priority weight port target`）、CAA（`flags tag value`）均实测往返成功。
- 端点与字段按真实响应校正：列表 `data.domain_info_list[].domain_name`、记录 `data.glue_info.{dns_main_list, dns_sub_list}`；所有请求必须带 `X-Signature`；业务错误是 HTTP 200 + `body.code ≠ 200`。
- 写操作走 api3 的 `set_dns2`（覆盖语义：读全量 → 改动 → 写回），并与 Spaceship 共用按域名的写锁。

#### 令牌服务权限叠加动作位（#38）

- `allowed_services` 支持 `dns` / `dns:read` / `dns:write` / `dns:*` / `mcp` / `mcp:read` / `mcp:write`；不带动作位的模块名保持全权限，历史令牌不受影响。
- 动作按 HTTP 方法推断（GET/HEAD = read，其余 = write），写权限隐含读；新增白名单校验，未知取值直接 400。

#### 邮箱验证码作为第二因子 + 邮件模板（#43）

- 邮箱唯一性收敛：同一邮箱只保留最早注册的账号，其余置空（部分唯一索引 `WHERE email <> ''`）；新增 `users.email_verified`。
- 验证码落库（`email_verification_codes`）：只存 sha256、单次使用、5 次尝试上限、10 分钟有效、过期自动清理；旧实现是进程内 Map 且无尝试限制。
- 登录第二因子：`POST /auth/login/email-code` 发码（防枚举，无论账号是否存在响应一致），`POST /auth/login` 接受 `emailCode`；安全页新增开关，登录页支持「改用邮箱验证码」。
- 邮件模板：`email_templates` 表补进 schema（此前只有 BAL 方法、表不存在），内置中文默认模板，支持 `{{code}}` / `{{ttlMinutes}}` 变量，系统设置页可编辑与恢复默认。

#### 外观与可视化

- 背景蒙层不透明度（#50）：`user_preferences.background_opacity`（0-100）+ 设置页滑块，只作用于 `--scrim-alpha`，卡片与侧栏保持实色基线。
- 仪表盘图表（#52-A）：到期分布（5 桶柱状）与资源趋势（CPU/内存折线）用原生 SVG 实现，不新增前端依赖。


#### 登录链路：OAuth 双因子与强制邮箱验证（#43）

- **OAuth 登录支持 2FA**：系统设置新增 `requireOAuth2FA`（默认关闭）。开启且账号已配置 2FA 时，OAuth 回调返回 `-2`，前端跳登录页 2FA 步骤，用一次性 `oauth-2fa` 凭证（10 分钟）替代密码完成校验，TOTP / 备用码 / 邮箱码 / 通行密钥四种因子均可用。
- **登录后强制验证邮箱**（默认开启，可在系统设置关闭）：未验证邮箱的非超管用户登录返回 `-4`，先补一次邮箱验证再签发会话；超级管理员豁免；SMTP 未启用时策略自动不生效（否则用户收不到码会被锁在门外）。
- **验证通过后直接完成登录**：无 2FA 用户验证邮箱即签发会话；已通过本轮 2FA 的用户不再重复要求第二因子。
- **2FA 策略收敛**：完全没有配置任何 2FA 的账号不再被全局策略拦截（此前返回 `-3`，而配置入口在登录之后，会被自己的设置锁在门外）；已配置 2FA 的账号登录时必须使用。
- **管理端不再能改他人邮箱**：邮箱属于账号主权，只能用户本人在个人资料里改（改邮箱会触发验证码）；保留一条受审计的恢复通道——超级管理员可重置他人邮箱并强制 `email_verified = 0`。
- **流程凭证与会话令牌分离**：`email-verify` / `oauth-2fa` 两类一次性凭证带 `purpose`，`authMiddleware` 拒绝带 `purpose` 的 JWT，不能当会话令牌使用。

#### 同名域名跨厂商（#61）

- 同一域名可以添加到不同厂商账号：数据库本就允许（`domains` 表无唯一约束，查重维度是 `account_id + name`），此前是前端添加弹窗把「其它账号已有」的条目一并隐藏了。现在只隐藏「本账号已添加」，并给其它账号已有的条目加「其它账户已有」标注。
- 同名场景下按名字定位的接口改为「挑调用者可访问/可写的那条」：NS 监控创建、域名详情（不带 `accountId`）不再因为取到最早一条而误判 403。

#### 令牌权限选择器（#38 前端）

- 令牌弹窗的服务权限改为层级选择：全部权限（`*`）→ 模块整体（`dns:*`）→ 具体动作（`dns:read` / `dns:write`），底部实时回显最终表达式。
- 移除「自定义服务」自由输入：后端 `KNOWN_SERVICES` 是白名单，自由填写必然 400，属于必输死路。
- 历史令牌里的白名单外权限（如 `dns:admin`）会以可移除的 chip 呈现，不再只能靠勾「全部权限」覆盖。
- 「空选择」在前后端都被拒绝：此前前端提交 `undefined`、后端把缺省当成 `['*']`，会出现「界面写着未授权任何服务、实际是全权限」。

#### 社区

- 关于页、仪表盘、登录页与 README 增加 QQ 交流群入口（群号 1134828751）。

### Bug 修复

- **#56 PowerDNS 写操作误报失败 + 第二条 TXT 覆盖第一条**：`PATCH /zones/{id}` 成功返回 204 空体时无条件 `res.json()` 抛错（「上游已生效、HiDNS 报失败」）；`rrset` 用 REPLACE 只回写 1 条会抹掉同名同类型其它记录（ACME 多 TXT 直接失效）。现已改为先读文本再按需解析、读现有 rrset 后追加、按需拉取 zone 详情、写操作加域名锁。
- **#57 Passkey 注册提示「找不到硬件」**：服务端写死 `authenticatorAttachment: 'platform'`，没有 Touch ID / Windows Hello 的机器必然失败。已移除该限制，并按 `err.name` 给出可操作提示。
- **#59 .site 等后缀拿不到到期时间**：`providers` 为空时先 `return null`，让 IANA RDAP 兜底成为死代码——实际影响所有没有内置 RDAP 条目的后缀（`.de`/`.fr`/`.xyz`/`.top`…）。已改为先试 IANA 再判空，并在启动时异步预热 RDAP 服务器列表。
- **#60 「最近操作」时间显示晚 8 小时**：SQLite `CURRENT_TIMESTAMP` 存 UTC 无时区后缀，前端按本地时区解析。新增 `parseServerTime` 统一按 UTC 解释。
- **#53 头像链接不生效**：顶栏组件从未读取 `preferences.avatarImage`。现已优先渲染图片，加载失败回退首字母。
- **#54 解析总数不更新**：`record_count` 只在列表接口刷新。记录增删后现在会主动刷新。
- **#58 分组视图看不到新增域名**：增量更新是异步任务且缓存行缺失时无兜底。新增域名后直接删除该用户缓存行，增量失败也会 bump 版本。
- **#51 Dynadot 列表返回空**：按 `data.domains` 解析，实际结构是 `data.domain_info_list[].domain_name`。

### 优化

- 共享域名锁 `providers/domain-lock.ts`：Spaceship 与 Dynadot 复用同一实现，写操作按域名串行，避免全量保存语义下的 lost update。
- 日志脱敏：`redactUrl()` 对 `key/api_key/token/secret` 等查询参数打码，避免 api3 的 `?key=` 把凭据写进代理日志。
- Dynadot 保护：记录数达到 100 条（上游硬上限、无法分页）时拒绝写入，避免覆盖写回丢记录；读失败/结构异常一律中止写入。
- 文档：修正 `docs/development/websocket-integration-guide.md` 中已重构的 10 个 `client/src/pages/*` 路径。
- `ai-censorship/deepseek-v4.1-flash_review-20261121-issue-assessment.md`：本轮 issue 批量评估与批次划分。

## [2.3.8] - 2026-11-12

### 新功能：账号删除的级联清理与存量孤儿数据修复

- 删除 DNS 账号时，账号 / 域名 / 记录 / 权限 / NS 监控 / 续期数据 / failover 配置 / 服务监控在**同一个事务**里清理，失败整体回滚并返回 500（不再出现「账号已删、域名还在」）。
- 子表清理按 `account_id` 子查询对齐，覆盖 SELECT 之后并发插入的新域名。
- NS 监控改为「没有其它账号仍持有同名域名时才删」，与单域名删除路由口径一致（此前会误删别人的监控）。
- 新增两条 DSM 迁移清理存量孤儿：`cleanup-orphan-domains`（domains 子树 + failover + 服务监控）、`cleanup-orphan-renewables`（续期表）；condition 只在真有孤儿时执行，幂等。

### 新功能：SQLite 事务隔离

- SQLite 单连接句柄下，事务期间其它请求的写入会被卷进同一事务，本事务回滚会带走别人已成功提交的写入；并发两个事务时第二个 `BEGIN` 直接报 `cannot start a transaction within a transaction`。
- 新增 `dal/tx-gate.ts`：事务上下文用 AsyncLocalStorage 标记，驱动入口 `query/get/execute/run` 在事务外排队等待；事务槽位「等待 + 占位」保持原子。
- MySQL / PostgreSQL 不受影响（每事务独占池连接）。

### Bug 修复：Spaceship 记录写入

- 写操作按域名串行（`withDomainLock`），避免全量 PUT 语义下的 lost update。
- 读取到结构异常（`items` 不是数组）时**中止写入**，避免把「读失败」当成「没有记录」进而清空该域名全部解析。

### Bug 修复：Dynadot 凭据校验恒真

- `check()` 不再走会吞异常的 `getDomainList()`，改为直接发一次请求，坏凭据无法通过校验建号。

### Bug 修复：数据迁移执行时机

- 数据迁移改为**每次启动增量执行**（runner 按 `schema_versions` 已记录 id 跳过）。此前只在 `isLegacy` 时执行，而该判定查询的 `system_type` 与实际写入值不一致、恒为 true —— 属于靠不一致兜底的隐式耦合。

### Bug 修复：账号级「使用代理」开关语义反转

- 18 个 provider 的 `!!config.useProxy` 改为 `isTruthyFlag`：config 里存的是字符串 `'true'`/`'false'`，`!!'false'` 为真 —— 关掉开关反而走代理。

### Bug 修复：弹窗超出屏幕无法滚动（#48）

- `DialogContent` 增加 `max-h-[calc(100vh-2rem)]` 与 `overflow-y-auto`，长表单在视口内滚动，移动端底部按钮可达。

### 优化：测试有效性

- 新增 `server/tests/account-cascade-delete.test.ts`（6 条）：覆盖「外键关闭（历史库）」「事务回滚（触发器注入失败）」「同名域名监控保留」等此前完全没测的场景。
- 新增 `server/tests/transaction-isolation.test.ts`（2 条）：并发删除两账号、事务回滚不带走并发写入。
- 修正清理语句的表名（`records` → `dns_records`）：真实表名是 `dns_records`，写错会让整个删除事务回滚。

## [2.3.7] - 2026-11-12

### 新功能：Dynadot 提供商

- 新增 Dynadot 接入（v2 RESTful）：`Authorization: Bearer <API_KEY>` + `X-Request-ID`，写操作按官方文档签名
  `X-Signature = Base64(HMAC-SHA256(secret, apiKey + 换行 + fullPathAndQuery + 换行 + requestId + 换行 + body))`。
- 支持域名列表、记录列表、记录增删改（官方明确不支持批量，每种请求仅一个对象，与 HiDNS 模型一致）。
- 已注册为正式提供商，配置项为 API Key + API Secret；DNS 资源路径集中在单个常量，便于按社区实测反馈一处校正。

### 新功能：提供商图标

- `GET /api/accounts/providers/:type/icon` 输出各提供商图标（type 白名单校验防路径穿越，缓存 1 天）；`/api/accounts/providers` 返回项新增 `icon`。
- 新增/编辑账号的「提供商」下拉显示品牌图标；无图标时回退首字母色块。
- 图标文件早已存在（25 个）且构建时会复制进 dist，此前既无路由也无渲染，等于从未使用。

### Bug 修复：Spaceship 记录增删改全部失败

- 官方语义是 `PUT /v1/dns/records/{domain}` = **Save**（全量保存，items 1..500），`DELETE` 同路径**不带请求体**。
- 原实现只 PUT 单条（全量语义下会覆盖整个 zone 或直接被拒）→ `Failed to add record`；DELETE 携带完整记录对象 → `Failed to delete record`。
- 改为「读全量 → 追加/替换/过滤 → 整体 PUT」，改完为空时改走 DELETE；记录按 type+name+value 精确匹配。

### Bug 修复：可添加域名列表没有按已入库去重

- `provider-list` 端点新增 `exists_renewable`（查 renewable_domains），续期页据此过滤已入库域名。
- 新增域名对话框过滤 `exists` / `existsOther`；`domains` 与 `renewable_domains` 两套表各自判定，互不误伤。

### Bug 修复：注册/登录通行密钥报 reading 'challenge'

- 服务端把 `PublicKeyCredential*OptionsJSON` 直接放在 `data` 里，前端却取 `data.options` → `undefined`，simplewebauthn 读 challenge 时抛错。
- 注册与登录两条路径同时修正，并抽出 `unwrapWebAuthnOptions` 兼容「裸对象」与「包一层 options」两种形态（附 3 条单测）。

### 优化

- Spaceship / Dynadot 的 `useProxy` 统一走 `isTruthyFlag`，`'false'` 不再被判成真。
- Dynadot 记录解析容忍 `records` / `dns` / `data` / `items` 四种包装，降低字段名猜错的风险。

## [2.3.6] - 2026-11-11

### 新功能：无

### Bug 修复：生产镜像默认日志级别被设成 debug

- `Dockerfile` 的 `ENV HIDNS_LOG_LEVEL` 由 `debug` 改回 `info`：2.3.4 为了排查把发布镜像也设成了 debug，稳态日志量偏大（实测 5 分钟约 8 万行，真正的错误被淹没）。
- CI 自身的构建/测试仍由 `release.yml` 的 workflow 级 `HIDNS_LOG_LEVEL=debug` 控制，Actions 里照样能看 debug 日志。
- 现场排查用 `-e HIDNS_LOG_LEVEL=debug` 覆盖即可，不需要重建镜像。

### 优化：日志级别边界明确

- 生产默认 `info`、CI 默认 `debug`、运行期可用环境变量覆盖，三者职责分开。

## [2.3.5] - 2026-11-11

### 新功能：账号级「使用代理」开关

- 新增/编辑 DNS 账号时多一个通用开关：**使用代理**（默认关闭，即直连）。关闭时直接连接，开启后经「系统设置 → 网络」里配置的代理访问。
- `ProviderConfigField` 增加 `boolean` 类型，账号对话框渲染为 Switch；`getProviderInfoList()` 统一注入 `useProxy` 字段，26 个 provider 自动覆盖，无需逐个声明。
- config 中以 `'true'`/`'false'` 存储，新增 `isTruthyFlag()` 归一，避免 `'false'` 被 `!!value` 判成真；dpdns / cloudflare / qingcloud 三处读取统一改用它。

### Bug 修复：无

### 优化：可选网络路径

- 之前账号级没有「是否直连」的入口，只能改库或改全局代理配置；现在每个账号可独立选择。
- 新增用例：每个 provider 都带且仅带一个 `useProxy` 字段（类型 boolean、非必填）。

## [2.3.4] - 2026-11-11

### 新功能：dpdns_reverse 通行密钥换签全面自愈

- 通行密钥粘贴容错：单条对象、数组、`fido2Credentials` 片段、前后夹说明文字、整份 Bitwarden 导出都能解析；失败时提示「收到 N 字符」，不再只有笼统的「配置无效」。
- signCount 自愈：断言被拒时按 `base → max(base+1, 时间戳秒) → base+10` 依次重试，服务端计数落后多少都能一次跨过；成功的值写回 `signCounter`，换凭据自动从 1 重新计数。
- 换签会话与 CSRF 严格配对：登录态下不再重复 `GET /api/security/csrf`（会轮换 token 使会话失效），token 优先取自会话 cookie，`finish` 成功后保留「完成 finish 时用的那份」。
- 启动横幅与日志打印构建 commit：`Dockerfile` 与 release workflow 注入 `GIT_SHA`，实例版本可自证。
- 发布镜像默认 `HIDNS_LOG_LEVEL=debug`，可用 `-e HIDNS_LOG_LEVEL=info` 覆盖。

### Bug 修复：续期与域名同步一直 400 / 401

- 根因是 `renewal.ts` 把续期请求发往 `dash.domain.digitalplat.org`，而登录/换签在 `dashboard.digitalplat.org`；会话 cookie 域不匹配，服务端一律返回 `400 Invalid CSRF token`（`fetchAllDomains` 因此一直 401）。改为复用同一 base URL。
- 合并 `Set-Cookie` 只解析第一条：fetch 在逗号后不一定带空格，旧正则要求 `,` 加空格，导致 `panel_csrf_token` 被丢弃。
- `validateCredentials` 不再把异常吞成 `false`；错误按 `[csrf]/[begin]/[sign]/[finish]` 分阶段输出并附响应摘要。
- 换签前同时清空 `sessionCookie` / `csrfToken` / `rememberToken`，避免在旧会话上「升级」。
- 401 与 CSRF 失败（含 HTTP 200 + body.error）都会换签后重试一次。
- `public_suffixes` 改为每 200 条多值 INSERT：一次刷新曾产生 10381 条单行 INSERT、约 3 万行日志。
- DNSHE WHOIS 兼容 `expires_at` 字段，响应日志打印到期日与字段名。
- 行内操作动画按行隔离：续期、NS 检测、服务检测、工作流检查、Token 启停不再「点一个全页转圈」。
- 移动端筛选区与工具栏统一 `flex-wrap` + `shrink-0`，修复按钮文字竖排溢出（#47）。

### 优化：错误现场与诊断

- 续期失败日志带 `status` / `csrfHeader` / `csrfCookie` / cookie 名，可直接判断 token 与 cookie 是否同源。
- dpdns 换签新增 `[SIGN]`（凭据指纹、signCounter、attempt）与 `[TRACE]`（请求 URL、token 前缀）日志，只打印前缀、不泄露凭据。

## [2.3.3] - 2026-10-26

### 新功能：内网 HTTP 部署可确认风险后明文登录

- 登录页在浏览器拿不到 Web Crypto（HTTP 且非 localhost）时不再直接阻断，改为给出风险说明与「知悉风险，改用明文继续登录」入口；确认后以 `encrypted:false` 提交，由服务端明文校验（`/auth/login` 早已支持该字段）。
- 说明文案明确「同网段可能被窃听，仅建议在可信内网使用」；确认后页面常驻「本次登录使用明文传输」提示。
- 凭据登录、通行密钥登录、两步验证三条路径共用同一策略；确认状态用 `ref` 承载，保证点击后立即重试不会读到旧闭包。

### Bug 修复：加密不可用时界面暴露内部英文错误

- 重置密码与设置页「修改密码」在 HTTP 环境下把 `Password encryption failed: Password encryption is unavailable (non-HTTPS context)` 直接抛到界面；改为统一提示「当前环境无法加密密码，请通过 HTTPS 访问后重试」。
- 两处**仍然强制加密**，不提供明文回退（密码替换必须走安全通道），本次只修正提示文案。

### 优化：加密不可用改为类型化错误

- `utils/rsaEncrypt.ts` 新增 `PasswordEncryptionUnavailableError`，调用方按 `instanceof` 区分「环境不支持 Web Crypto」与「加密过程出错」，不再依赖错误字符串匹配。
- 登录 / 重置密码 / 修改密码三处共用 `copy.auth.encryptionUnavailable`，提示口径一致。
- 新增 4 条用例：登录明文回退（凭据阶段、两步验证阶段）、重置密码只提示不降级、改密只提示不降级。
## [2.3.2] - 2026-10-26

### 调整：默认背景图源更换

- 默认背景图由 `t.alcy.cc/moez` 换成 `https://t.hinswu.top/pixiv`：`client/src/ui/tokens.css` 的 `--app-bg-image` 与落地页 `<img>` 同步更新。
- 设置页「背景图地址」的说明文案跟着改；`VITE_DEFAULT_BACKGROUND=none` 关闭外连、自定义 http(s) 地址覆盖的行为不变。
- 同步更新 `root.ai.md` §客户端架构 5 的默认图源描述（CSS 变量与落地页引用同一地址）。
## [2.3.1] - 2026-10-26

### 修复：登录页在已有有效会话时仍停留在表单

- 新增路由守卫 `RedirectIfAuthed`：`/login` 在会话有效时直接进 `/dash`（或 `return_to` 指定的站内路径），不再要求二次登录。
- 会话校验期间显示占位，避免先闪一下登录表单再跳走；用 `replace` 导航，回退键不会又弹回登录页。
- `resolveReturnTo` 抽到 `features/auth/return-to.ts`，登录页与守卫共用同一份落点规则（仍只接受站内相对路径）。

### 修复：会话失效后的落点与回跳地址

- 401 统一跳转改为 `replace` 并带 `return_to`（当前来源路径），登录后回到原页面；并发多个 401 只导航一次。
- `/auth/me`、`/auth/logout` 的 401 不再触发整页跳转：会话探测交给路由守卫做 SPA 跳转（不整页刷新），登出交给自身 `finally`。
- `ProtectedShell` / `RequireAdmin` 未登录跳转同样带上来源路径。

### 修复：WHOIS 状态在部分返回格式下未翻译

- EPP 状态分隔符兼容空格与连字符（如 `client Transfer Prohibited`、`client-transfer-prohibited`），归一后再翻译；此前这类值会原样透出英文。
- 补对应单测。

### 修复：域名列表分页状态在进入记录页后丢失

- 域名列表的分页（page/pageSize）与筛选（keyword/accountId/status）写入 `localStorage`（`hidns.domains.view`），从记录页返回、刷新或重新打开页面都恢复上次浏览位置，不再复位到第 1 页。
- 修复搜索防抖在首次挂载时把页码重置为 1 的问题（恢复的分页会被立即覆盖）。
- 新增 `readDomainsViewState` / `writeDomainsViewState` 与单测；非法/损坏数据回落默认。

## [2.3.0] - 2026-10-25

### 修复：账户下拉未标注提供商、未按能力过滤

- 域名「新增域名」的账户下拉：仅保留 `capabilities.dns !== null` 的提供商账户（过 CDN 类账户不再出现），每项显示「账户名 · 提供商」。
- 域名续期「添加域名」的账户下拉：仅保留 `capabilities.renewal === true` 的提供商账户，同样显示提供商。
- 新增 `filterAccountsByProviderCapability()` 与 3 条单测；providers 未加载时不过滤，避免首屏闪空。

### 修复：域名筛选/续期弹窗的账号未显示提供商

- 域名列表「账户」筛选下拉：每项显示「账户名 · 提供商」。
- 域名续期「添加可续期域名」弹窗的账户下拉：同样显示提供商，并沿用 renewal 能力过滤。
- WHOIS 状态补充 `ok`/`OK` 翻译断言（统一显示「正常」）。

### 修复：API 令牌缺少编辑入口、WHOIS 状态未翻译

- API 令牌：列表新增编辑按钮，复用创建弹窗（名称/域名范围/服务/有效期），角色上限创建后只读；保存调用 `PUT /tokens/:id`。
- WHOIS：域名列表状态徽标改用 `formatWhoisStatus()`（多行 EPP 状态逐项翻译，如 clientTransferProhibited→禁止转移），并按过期/禁止/正常给出语义色。
- 新增令牌编辑用例与 WHOIS 状态翻译用例。

### 调整：中间层统一改写默认线路为「默认」

- `normalizeLineList()` 不再过滤默认线路，而是统一改写为 `{ id: defaultLine, name: '默认' }` 并固定首位；上游原名（全网默认/Default/default_view/默认…）不再直接透出。
- 默认线路缺失时由中间层补一条，保证前端始终有且只有一条默认线路；前端移除 `__default` 哨兵与 `displayLine` 映射，直接渲染接口返回。
- 编辑记录时按默认线路 id 选中「默认」，提交后由适配器/中间层归一。

### 重构：默认线路去重合并到线路归一中间层

- `line-normalizer.ts` 新增 `normalizeLineList()`：过滤默认线路（`id === defaultLine`）、按 id 去重、丢弃空 id；`DnsProviderService.getLines()` 对内置/动态线路统一套用。
- 前端删除 `normalizeLineOptions()` 过滤逻辑，只保留「默认线路」选项与编辑态 `displayLine()` 映射；重复项由服务端消除。
- 新增列表归一单测；接口语义：`/records/lines` 不再返回默认线路。

### 重构：线路归一中间层（不再由适配器各自归一）

- 新增 `server/src/lib/dns/line-normalizer.ts`（**线路归一中间层**）：只处理空 / `0` / `默认` → 适配器 `DEFAULT_LINE`，其它值原样透传；不维护跨提供商默认值表，也不接管动态/内嵌线路列表。
- 26 家适配器各自导出 `DEFAULT_LINE`（上游真实值：DNSPod `默认`、阿里云/百度 `default`、华为 `default_view`…），registry `defaultLine` 与之一致并由契约测试校验。
- DNSPod 线路空间统一为上游名称：`getRecordLines`/记录回读返回名称（默认「默认」），写入只传 `RecordLine`；ID 别名（`10=0→电信` 等）保留在适配器内部。
- `resolveProviderLine` 旧名保留为中间层别名，适配器不再各自写默认值。

### 修复：记录弹窗「默认」与「默认线路」重复

- 线路下拉归一：过滤掉与 `defaultLine` 相同的选项并按 id 去重，默认线路只保留「默认线路」一项（此前 provider 返回 `0/默认` 时会出现两个近义选项）。
- 编辑记录时，`line` 等于默认线路 id 的展示为「默认线路」，保存按未指定处理（由适配器/路由保留默认线路）。
- 新增 `normalizeLineOptions` / `displayLine` 与 2 条单测。

### 修复：DNSPod RecordLine 必填、PSL 刷新主键冲突

- DNSPod：只传 `RecordLine`（线路名称）；registry `defaultLine` 仍为线路 ID `0`（满足「显式声明默认线路」），适配器负责把 `0`/未指定映射成名称「默认」，数字/等号 ID 通过 `convertLineIdToName` 映射成中文名称（`10=0→电信`…）。修复线上 `MissingParameter: RecordLine`。
- 公共后缀刷新：`replaceSource` 先按后缀删除其它 source 的同名记录再插入，修复 PostgreSQL `duplicate key ... public_suffixes_pkey`（builtin 播种与 iana 清单重叠）。
- 新增 DNSPod 名称/ID 映射用例与 PSL 冲突回归用例。

### 修复：线路语义审计（Aliyun 默认线路、更新保留原线路、DNSPod 同类问题）

- Aliyun：`AddDomainRecord`/`UpdateDomainRecord` 的 `Line` 默认值改为官方 `default`（原实现发送 `0`）；线路列表兜底 id 同步改 `default`；registry `defaultLine` 对齐。
- Baidu：registry `defaultLine` 从 `0` 改为 `default`，与适配器列表/硬编码回退统一。
- 记录更新（PUT）：未显式传 `line`/`proxied` 时先读原记录并保留其线路/代理，避免 DDNS/API 只改 value 时把记录挪到默认线路或关掉 Cloudflare 橙云。
- Namesilo / PowerDNS：读回记录的 `Line` 对齐线路列表 id（`0`），不再出现线路列/筛选不命中。
- 新增 Aliyun 线路默认值 4 条回归用例；DNSPod 仍只传 `RecordLineId`。

### 修复：仪表盘/账户映射、域名跳转、Zone 导入导出、通行密钥、DDNS 更新

- 仪表盘「提供商分布」改用 `providerLabel()`（不再显示 `aliyun`/`cloudflare` 原始类型）；「最近操作」改用 `auditActionLabel()`（不再显示 `update_record` 等裸键）。
- 域名列表点击域名名称直接进入 `/dash/domains/:id/records`。
- 导出 Zone 恢复为对话框：可选「相对名称 / 完整名称」，前端拉取 `{content,filename}` 后触发下载（此前 `<a href>` 直接指向 JSON 接口，会下载到 JSON）。
- 批量导入支持选择 `.zone` 文件，并可切换「相对名称 / 完整名称」：相对模式原样保留主机记录（仅去结尾点）；完整模式把 `www.example.com.` 转成 `www`、域外名称报错。解析 `$ORIGIN`/`$TTL`/括号续行/引号，跳过 SOA/NS，MX 保留优先级，进入同一预览与逐条结果。
- 修复 `ProviderLines` 任务崩溃：`parseDbTime` 兼容 Date / 毫秒数（PG 等驱动返回非字符串）。
- 修复通行密钥：WebAuthn RP ID / Origin 不再固定 `localhost:3000`，按请求 Host 与 `X-Forwarded-*` 推导（环境变量仍可覆盖）。
- 修复 DNSPod 更新记录报 `RecordLineInvalid`：只传 `RecordLineId`，不再把 `0` 当作线路名称（DDNS-Go 固定 `line:"0"` 的更新路径恢复）。

### 修复：仅启用 Logto 时登录报「OAuth login is disabled」

- 后端 `/api/auth/oauth/start` 未显式传 `provider` 时不再固定 `custom`，改为回落到第一个已启用的提供商（`pickOAuthProvider`）；显式指定未启用的提供商会返回 `OAuth provider is not enabled`。
- 登录页按 `/api/auth/oauth/status` 返回的 `providers` 逐个渲染入口，点击时携带对应 `provider` 键（此前按钮始终不带参数，只开 Logto 的部署必然命中 `custom` 的 disabled 分支）。
- 新增回归：`pickOAuthProvider` 4 条单测 + 登录页「只启用 Logto 时点击入口带 provider=logto」用例；实测 `POST /oauth/start {}` 返回 Logto authUrl。

### 审核整改（对照 2.3.0 重构目标审核）

- 前端 legacy 样式清理：`globals.css` 3080 → 309 行，删除 116 个 TDesign 选择器、151 条 `--td-*` 变量声明与 244 条未引用规则；CSS 产物 87.3kB → 40.5kB（gzip 15.5 → 8.65kB），新增样式门禁测试（禁止 `.t-*`/`--td-*`/`!important`/超 600 行）。
- `record_count` 失败通道：适配器错误不再折叠成 0 条，成功读到 0 条也会回写（修复「真删到 0 条永不刷新」）。
- 令牌服务门禁接线：`ApiModule.service`（dns/mcp）由 `mount.ts` 统一应用 `requireServicePermission`，DNS 数据面模块与 MCP 模块分别受 `allowed_services` 约束。
- 畸形 JSON 请求体返回 **400**（此前 500）。
- 鉴权/限流漏点：RDAP 不再因任意 `Bearer` 免限流；`/settings/smtp/test` 禁止 API 令牌；`/providers/:type/icon` 需要登录。



> 收尾 2.3.0 评估报告中的适配器语义未完成项。未推送、未发布。

### DNS 适配器契约

- **RecordId**：`powerdns` / `bt` / `namesilo` / `vps8` 不再用字面量 `success` 充当记录 ID，改为创建后回查真实 ID（`resolveCreatedRecordId`），拿不到返回 `null`（调用方按失败处理）；`hidns` 的 `RecordId` 统一为字符串。
- **线路查询失败**：`aliyun` / `bt` / `dnsneko` / `hidns_v2` 的 `getRecordLines()` 失败改为抛错并写入 `this.error`，不再返回编造的「默认/电信/联通」列表。
- **能力位执行**：`proxiable`（非代理型提供商收到 `proxied=true` 返回 400）、`status`（不支持时拒绝对记录启停）、`remark`/`weight`（不支持时丢弃/不传）均在路由层执行；前端代理开关改为读取 `capabilities.dns.proxiable`，不再硬编码 cloudflare/aliyunesa。
- **读失败 fail-closed**：`DnsProviderService.getRecords` 调用前 `clearError()`，空结果且本次有错误时抛错，不再把上游失败伪装成「0 条记录」。
- **工厂别名归一化**：`createAdapter()` 入口做 `normalizeProviderType()`，历史库中的 `alidns`/`aliesa`/`edgeone` 等别名可正常创建适配器。

### 重定向能力位（redirect）

- 将 `redirect` 从 `DnsCapabilities` 抽到 **提供商级** `capabilities.redirect`，26 家全部显式声明（当前均为 false）。
- 记录创建/更新接受可选 `redirect`：**未声明能力的提供商一律忽略**（不报错、不落库）；声明为 true 时校验 http/https URL，交适配器 `setRecordRedirect`，未实现返回 501。
- 新增 `resolveRedirectTarget()` 与 6 条契约用例（声明完整性 / 未声明忽略 / URL 校验 / 适配器实现校验）。
- 兼容性核对：DDNS-Go（`dns/hipmdnsmgr.go`）与 Certd（`plugin-hipmdnsmgr`）均不发送 `redirect`；两者发送的 `line: "0"` 按「未指定」落到各自默认线路。详见 `docs/integrations/ddns-go-certd-compat.md`。

### 线路模型（默认线路 + 内置/动态二选一）

- 每个提供商在 `registry.ts` 显式声明 `lineSource`（builtin/dynamic）与 `defaultLine`；**不允许动态提供商再内置兜底**。
- 动态提供商（阿里云、宝塔、DNSPod、DNS.LA、DNS Neko、HiDNS v2、华为云、火山、京东云、青云）拉取成功后写入 `provider_lines`（TTL 3600s），失败只返回默认线路并在 5 分钟后重试（`providerLinesJob`，与 PSL 共用 taskManager，仅对启用账号的提供商拉取）；内置提供商（百度、彩虹、Cloudflare、DNSHE、Gcore、HiDNS、NameSilo、PowerDNS、雨云、Spaceship、EdgeOne、虚拟、VPS8、西部数码、DigitalPlat 反向、阿里云 ESA）不发起网络请求。
- 未指定线路 / 历史哨兵 `0` → 适配器统一回落 `defaultLine`（`resolveProviderLine`）；代理型提供商未指定代理状态 → `proxied=false`。
- 新增契约测试：声明完整性、内置不联网、动态不兜底、适配器引用 defaultLine；文档 `docs/providers/line-model.md`。

### 华为云线路（合并上游 PR #39）

- 合并 `sylingd/HiDNS#39`（merge commit `3d560152`，head `e17c3449`）：线路选项改为官方 `ListSystemLines` 返回的系统线路，删除阿里云式 `0–4` 假线路；`UpdateRecordSets` 不再发送 `line`（线路创建后不可改）。
- 按官方文档补齐评审指出的问题：`default_view` 排首位（避免默认建到境外线路）、适配器内把旧哨兵 `0` 归一为 `default_view`、查询失败抛错而不是回退静态列表。
- 接口路径按官方文档修正为 `GET /v2.1/system-lines`（ListSystemLines）；新增 `docs/providers/huawei-line.md` 与 4 条回归用例（`huawei-line.test.ts`）。

### 文档

- `root.ai.md` 适配器章节更新：`index.ts` 为具名导出（装配由 registry `adapterFactory` 承担）、HTTP 通道允许 `requestJson/requestXml` 或 `fetchWithFallback`（仍禁原生 `fetch`）、别名表位置改为 `providerAlias.ts`，并新增「适配器语义不变量」（RecordId、线路失败、能力位执行、读 fail-closed）。

### 测试

- 新增 `adapter-contract.test.ts`：源码守卫（禁止 `return 'success'`、禁止 catch 返回固定线路列表）+ 能力位用例 + fail-closed 用例（空+错误抛错 / 真空返回）。
- 新增 `adapter-alias.test.ts`：别名、大小写空白、未知类型三条用例。


> 本版本跨度较大：**前端整体迁移到新栈 + 后端历史残留清理与架构梳理（含 DNS 适配器）+ 域名/IDN 能力补齐 + 工作流可视化 + 多轮审核驱动的安全与体验修复**。
> 共 128 个提交，8 位评审参与、多轮回归，最终四位评审一致判定可合入。**未发布、未推送。**

### 前端：整体重构到新栈

- 移除 TDesign、i18next、axios 与全部旧实现，统一到自研 `ui/` 组件层 + React 19 / React Router 7 / TanStack Query。
- 页面逐页迁移并清理旧目录：安装向导与 OAuth 回调、MCP 授权同意页、MCP 管理页（密钥/OAuth 客户端/全局开关）、工作流页（列表/编辑/运行记录/手动运行）、关于页与落地页、设置页、用户管理页、域名子页外壳与隧道页、系统「安全」「访问」「数据库」「网络/通知/工作流」等 tab；`client/src/pages` 全部清空。
- 服务监控、NS 监控、域名续期三个 tab 原生重写，删除旧实现（合计 1200+ 行）。
- 全局单连接实时刷新，替掉「每个页面各开一条 WebSocket」；路由级代码拆分，主包 619 kB → 218 kB。
- 表单回填改为派生状态，消除 `set-state-in-effect`；lint 清零。

### 设计系统与视觉

- 按黄金比例重做视觉、恢复自定义背景图、剔除 Cloudflare 隧道页；修正面板层次、内容区可读性与落地页对齐。
- 控制台背景与信息层次调整，HiDNS 标识接入三处品牌位。
- Logo 经三轮评审定稿为「H + 中心胶囊」（此前试过 H+箭头、Record-Row）。
- 暗色模式层次修正（页面暗于卡片）、窄屏（1024/768）表格不再逐字竖排、空态统一带图标。

### 域名与 IDN

- 域名按可注册域虚拟分组（`virtual_groups` 用户开关），父域未添加时显示提示；支持**无条件**按可注册域造组。
- 公共后缀列表内嵌快照 + 数据库表 + 定时从上游刷新（失败不覆盖数据），IDN（Unicode/punycode）全链路适配。
- 域名列表明确「会话/令牌」两套响应契约；重复新增改为「跳过」语义。
- Unicode 归一化改为 NFC/NFKC，避免 NFC/NFD、全角字符绕过判重与分组。
- 新增域名在没有任何 DNS 账户时给出「去创建 DNS 账户」引导。

### 工作流

- 按 meta 渲染的可视化动作构建器与条件编辑器，支持回退 JSON。
- 触发器声明与配置源修正；非管理员不再请求 adminOnly 接口。
- **动作 DSL 与可视化表单双向实时映射**（args 支持字符串/数字/布尔简写），列表显示中文触发器/动作名，编辑弹窗底部操作栏常驻。

### 后端：历史残留清理与架构梳理（含 DNS 适配器）

本版本把 8 线并行审核（数据库/初始化、DNS 适配器与能力模型、路由与中间件、前端、服务与工作流、跨层一致性、日志、构建发布）产出的 **86 条隐性问题**按「API 改造 / DNS 语义解构 / 前端重构」三线统一吸收，而不是逐条打补丁。

**组织架构**

- API 注册独立成后端子模块 `server/src/api/`（registry / init-gate / mount / index），24 个模块唯一注册点，初始化门禁改为三态（未初始化/初始化中/已完成），大小写绕过（`/API/...`）一并修掉。
- 路由 → service → BAL → DAL/DL/DSM 的边界收紧：`serviceMonitorJob` 等改走服务层，新增 `db/lifecycle.ts` 只暴露 `reconnectDatabase`（不拉业务适配器），删除未用导入与未挂载死路由（如 `routes/emailTemplates.ts`）。
- 前端按 `features/<domain>/{api,use-*,page,tests}` 四件套组织，页面不再直接拼 URL；与后端的分层解耦同步落地。

**DNS 适配器（只修对外语义与错误通道，不重写实现）**

- `line` 语义解构：线路 ID 与 `proxied` 布尔拆开，批量新增也走同一个 `resolveLineInput` 归一化点（此前批量会绕过单条的归一化）。
- 分页与列表语义统一：分组模式 `pageSize` 从 100000 收到 1000，`docs/api.md` 新增分页口径总表（含 50/200、60/1440 的例外理由）。
- provider 日志统一走工厂：`dnshe/auth`、`dpdns_reverse/adapter` 改用 `createProvider*Logger`，`aliyun` 的错误日志改结构化并补上 `getDomainRecords` 失败日志；列表接口逐请求日志降级（records 11→4、domains 23→14 条 info）。
- 能力收缩：剔除 Cloudflare 隧道功能，删除云适配器的 4 个 tunnel 方法、`/api/tunnels` 模块与令牌作用域，同步 `root.ai.md` / `docs/api.md`。
- **上游 PR #39（华为云线路支持）**：该 PR 指出的适配器遗留问题（`line` 一字段多义、线路 ID 空间不一致、能力位与实际行为不符）已在本版本通过「API 改造 + DNS 语义解构」统一解决；**PR 已于 2.3.1 合并**（真实 merge commit `3d560152`），冲突按主干语义解析。

**历史隐性问题（panel P0，均附单测）**

- 初始化守卫未接线、标记持久化与数据目录脱钩 → 三态门禁（仅 `uninitialized` 开放）+ 标记与数据目录同源（兼容读取历史 `cwd/data/.initialized`），`markInitialized` 回报是否落盘。
- DSM 启动静默 DROP schema 之外的表 → `dropTablePolicy` 默认从 `always` 改为 `never`，需 `HIDNS_DSM_DROP_TABLES` 显式开启，保留时逐表告警。
- 账号凭据掩码 `'***'` 被原样回传 → 识别占位符：未修改字段沿用原值，不把占位符写库（`service/account-config.ts` 纯函数 + 单测）。
- `line` 一字段多义 → 收敛到 `service/record-line.ts` 唯一归一化点：`line` 只表示线路、`proxied` 独立表达代理、`'0'` 归一为未指定；非代理型提供商不再被 `proxied` 覆盖线路。
- 工作流动作硬编码线路 `'0'` → `dns.record.create/batch` 不再写死，`update` 保留原 TTL/线路/MX/权重/备注。

**契约与质量**

- `{code,data,msg}` 且 `code === HTTP` 全量收敛（含 security 路由 27 处旧式 `code:1`、ns-monitor 13 处 `{success:false,error}`、providers 2 处 `{error}`）；批量写补 `MAX_BATCH_RECORDS=100` 与 422。
- 契约守护测试覆盖 200 与错误路径，并处置 4 个不可运行的腐化用例；文档路径自检与覆盖率门禁纳入 CI。

### 安全与权限

- **服务监控写入授权**：`PUT /api/servicemonitor/:id` 补类型白名单与 `dns_failover` 域名写权限，堵住「把自有监控指向他人域名、借受害者账号写 DNS」；非 failover 不再落 `domain_id`。
- **MCP**：工具按 `getAccessibleDomains` 过滤（读/写/续期/服务监控）；动态注册默认关闭且只允许回环回调；授权码原子领取（首兑成功、重放失败）。
- **SSRF**：endpoint / SSL / failover 三处出口统一守卫（映射型 IPv6、重定向逐跳复核、元数据地址永久拒绝），新增管理员级 `allowPrivate` 开关。
- **会话与凭据**：用户启用 2FA 即校验；登录锁与限流改用真实 TCP 地址；`data/.env` 不再覆盖进程环境变量；SMTP 头注入防护；审计导出中和 CSV 公式注入（含多行）。
- 前端写接口信封校验全量覆盖；令牌越权读、`/whois` 路由遮蔽、域名/记录输入校验补强；团队权限与域名新增入口按角色收口。

### 后端契约与质量

- 响应契约统一为 `{code,data,msg}` 且 `code === HTTP`：收敛 security 路由旧式 `code:1`、补齐非信封响应、堵住契约守护测试逃检口子。
- 批量写上限、死路由清理、分页口径统一；OAuth 日志去敏；错误处理分支补测。
- 文档路径自检与覆盖率门禁纳入 CI；删除不可运行的历史集成测试并补回覆盖意图。

### 稳定性与性能

- WebSocket 支持同账号多连接（多标签页不再互踢），每用户 10 条上限 + 用户索引；断线重连后自动全量刷新。
- 分组缓存修复「REAL 文本 vs number」导致的 0 命中；未命中不再 bump 全局版本；分组模式跳过多余分页查询（差距 4.6x → 1.15x）；进程内解析层避免重复 parse。
- 监控列表关键字过滤（LIKE 转义）；检测周期/端口/路径/期望值/告警天数前后端双重校验；状态映射修正（ok/warning）。
- 记录：IPv6 大写与全 8 组写法可保存、SRV 四段值可保存、MX 优先级走独立字段。

### 部署与运维

- 初始化判定修正：全新库不再误报「检测到已有数据」，标记与库矛盾时不再死锁；未匹配 API 返回 JSON 404；`TRUST_PROXY=true` 可正常启动；请求体超限返回 413。

### 测试与流程

- 现有门禁：`server` 75 文件 / 608 条、`client` 41 文件 / 161 条全绿；双侧 eslint 0；`vite build` 通过。
- 审核团：设计、前端架构、后端约束、对抗、E2E、渗透、稳定性、架构 8 位评审，多轮回归后四位一致通过。

### 已知问题（不阻塞）

- 工作流引擎仍为实验性（详见 2.2.0 说明）。
- WS 连接被 4005 拒绝后需刷新页面恢复；监控列表暂无「启用/停用」列；检测期间只有 spinner 无进度百分比。
- `Table` 仍为全局 `whitespace-nowrap`，长文本靠逐列 truncate。

### 发行说明

本版本涉及大量技术与实现的清理和重构。即便上线前已进行多轮高强度压测，也无法保证所有使用路径的体验完全一致或完好；功能保障以主流场景优先，边缘/长尾功能可能存在行为变化或待完善之处，遇到问题请反馈。

## [2.2.0] - 2026-10-22

> ### ⚠️ 实验性版本
>
> **工作流引擎是本版本的主打能力，但它目前仍是实验性的。** 请先在非关键域名上验证，再考虑用于生产。
>
> 直接说结论：**能用，但不够好用。** 具体表现为——
>
> - 编辑器缺少引导：配置源站组动作时，仍需要先理解「账号 → 站点 → 源站组」的层级关系；
> - 报错能定位问题，但不会主动告诉你怎么改（这一版补了一部分提示，仍不够）；
> - 部分动作语义较强：源站组的写入是**整组覆盖**，配错会直接改动线上回源，务必先跑一次「预览源站组更新」；
> - 已知限制：一个源站组只能保留**一条**源站（不支持双栈，也不支持精确替换）；不支持定时触发；工作流之间不能互相调用。
>
> ### 🙋 正在招募前端开发，一起重构 HiDNS 前端
>
> HiDNS 的前端是「功能优先」堆出来的：能用，但交互、信息层次、一致性都有明显欠账。
> 这个版本的多数修复，本质上都是在补前端欠下的体验债。
>
> 如果你熟悉 React / TypeScript，愿意参与重构（设计系统统一、工作流编辑器体验、信息可读性、可访问性），
> 欢迎开 issue 讨论，或直接提 PR。


### 🚧 已知问题与后续方向（请重点关注）

**前端：历史包袱沉重，需要新的模板与设计思路**

- 现有前端是在「先能用」的前提下逐页堆起来的：组件风格不统一、交互模式各自为政、信息层次与命名缺少统一规则。
- 本版本的大量修复本质上是在还这笔债——同一类问题（「找不到某个动作」「字段取值想当然」「布尔被存成字符串」）会在不同页面以不同形态重复出现。
- 下一步不是继续打补丁，而是**换一套前端模板与设计思路**：统一设计令牌与组件层、重排信息架构、把「可读性」变成可检查的规范，而不是靠人肉 review。
- 这也是本版公开招募前端开发的原因。

**工作流：能用，但离「好用」和「稳」都还有距离**

待优化：

- 编辑器引导（动作与参数的可发现性）、错误提示里的「下一步该怎么做」、运行记录的可解释性；
- 候选源的加载体验（依赖上游列举，失败时的降级路径仍不够顺）。

需要持续关注的风险面（不是已知 bug，而是后续迭代要一直投入的领域）：

- **不可逆写入**：源站组是整组覆盖，`collapse` / `acknowledgeReferenced` / `acknowledgeDataLoss` 三道闸门目前依赖人工确认，缺少自动化的影响面评估；
- **越权面**：候选源与执行路径必须同源判定，历史上出现过「先拉数据、后鉴权」的顺序颠倒，这类问题只能靠用例守；
- **凭据复用放大权限**：DNSPod 复用腾讯云凭据后，一对密钥能触达的范围远大于单个域名，需要持续审计；
- **表达式求值与事件自激**：求值预算与防循环是三重机制，任何一处放松都会变成线上事故；
- **上游未真机验证**：本版的源站组链路只在 mock 与接口层验证过，真实站点的 `list → plan → replace` 闭环仍需在生产环境观察。
### 🔒 安全
- **运行时升级到 Node.js v24.22.1**: 发布产物（SEA 单文件与启动包）此前打包的是 **v24.16.0**，受 [2026-10 安全公告](https://nodejs.org/en/blog/vulnerability/october-2026-security-releases) 中以下条目影响——`CVE-2026-111497`（high，Brotli 解码越界写可致 RCE，出站 HTTP 会解压响应）、`CVE-2026-105483` / `CVE-2026-106069`（high，TLS 证书主机名校验可被绕过，影响全部上游 API 调用）、`CVE-2026-105482`（high，`dns.resolve` 遇含 NUL 的名字会截断）、`CVE-2026-106074`（medium，`randomUUID`/`randomInt` 的熵缓存会被写进 SEA 快照，导致每个进程重复相同的随机值——本项目正是以 SEA 形态分发）。现已统一到修复版本 **v24.22.1**
- **Node 版本收敛为单一来源**: 此前 `build-sea.mjs` 与 `release.yml` 里各硬编码 6 处与 12 处版本号，升级时极易漏改一处。现统一为 `server/scripts/lib/node-version.mjs` 的 `NODE_SEA_VERSION` 与工作流 `env.NODE_SEA_VERSION`，并新增守卫测试——版本低于安全底线、或两处不一致，CI 直接失败
- **`engines.node` 提升到 `>=24.22.1`**: 低于该版本的本地环境会收到警告，避免用带洞的运行时开发与自测

### ✨ 新功能
- **工作流引擎**: 新增声明式工作流（DSL + 9 类节点 `literal/ref/compare/logic/arith/concat/cond/call/assign`，不使用 `eval`/`Function`/`vm`）、动作注册表与命名空间门禁、表达式求值预算、事件触发与手动运行、运行记录与保留策略；配套新增工作流页面（列表 / 编辑器 / 运行记录）与出站 HTTP 白名单
- **事件广播按收件人定向**: 域名、记录、账号、团队、隧道、服务监控、设置等事件不再全局广播，改为按「谁能读这个资源」精确投递（超管 / 创建者 / 团队成员 / 授权行），收件人为空时跳过并记 warn，不回退全局广播
- **EdgeOne 源站组能力**: 新增 `ext.tencenteo.originGroup.{list,get,plan,replace}` 四个动作，可在工作流里列出、读取、预演并整组替换 EdgeOne 站点的源站组；`replace` 标记为高危（`risk: high`），需显式确认引用关系与数据丢失
- **复用 DNSPod 凭据调用 EdgeOne**: 腾讯云 DNSPod 与 EdgeOne 共用同一对 `SecretId`/`SecretKey`，已配置 DNSPod 账号的用户不必再登记 EdgeOne 账号即可管理源站组
- **跨提供商凭据复用需双向声明**: 新增 `providers/credential-sharing.ts`——导出方声明「我允许谁复用」，消费方声明「我要复用谁的」，两边同时命中才放行；单边声明一律拒绝，注入一个提供商无法单点拿到别人的密钥
- **虚拟 DNS 提供商（开发专用）**: 新增 `providers/virtual/`，提供不依赖真实凭据的解析与源站组模拟，用于在交不出真实域名凭据的环境里跑通工作流；受两级开关控制（`NODE_ENV=production` 硬关闭；否则需显式 `HIDNS_ENABLE_VIRTUAL_PROVIDER=1`）
- **DNS 模块子功能 `account-context`**: 域名 → 账号 → 适配器的解析与账号读写权限判定集中到 `lib/dns/account-context.ts`，提供商实现不再直接依赖业务适配层（BAL）
- **编辑器候选源**: 工作流可按域名列出可用的 EdgeOne 站点与被引用的源站组（`edgeoneZones` / `originGroups`）

### 🧩 工作流可用性（本版集中修复，仍然「够用但不好用」）
- **动作改名，按用户的话说**：「收敛源站组」→「更新源站组源站（整组替换）」，「预览源站组收敛」→「预览源站组更新」。原名称是设计文档的术语，找「更新源站组」的人认不出来
- **新增「解析全名」条件字段**：`event.record.name` 只是主机名（`test`），拿它比完整域名（`test.ddns.hinswu.top`）永远不相等、工作流一直跳过且没有任何提示。事件里新增 `record.fqdn`，条件字段下拉多一个「解析全名」
- **条件字段显示上一次事件的真实值**：字段下拉里直接写 `记录主机名 · test`，选中后下方再显示一行实际取值；「记录主机名」额外给静态提示（新建工作流拿不到样例事件）
- **源站组确认闸门参数补全**：`collapse` / `acknowledgeReferenced` / `acknowledgeDataLoss` 三个参数 handler 强制要求、但声明里一个都没有，导致「更新源站组源站」这个动作**从上线起就没成功执行过**。现已补全，并在保存期拦截未勾选
- **布尔参数出边界时转真布尔**：编辑器内部统一用字符串存值，导致 `collapse` 存成 `"true"`，而 handler 按 `=== true` 严格判定——界面勾了也无效。现于构建 payload 时按参数声明转换
- **差异摘要改为可选**：源站组写入本就是整组覆盖，把 `diffDigest` 设成必填等于强制「先预览再执行」两步，单步覆盖永远过不去
- **双栈 DDNS 提示**：整组覆盖后组里只保留一条源站，A 与 AAAA 各自触发会互相覆盖。编辑器在「记录类型含 A+AAAA」且目标引用 `event.record.value` 时给出提示
- **手动运行传错域名**：对话框用 `domains` 候选源（value 是域名 ID），却把 value 当名称写进 `domainName`，合成事件的 `domain.name` 全是数字。已改用 `domainNames` 源并补数字 `id`
- **站点/源站组可手填**：候选要靠账号凭据去上游列举，凭据缺权限或上游限流时列不出来，纯下拉会把用户卡死；现改为可选可填
### 🐛 Bug 修复
- **源站组授权早于解析，可被用来探测他人域名（严重）**: 授权钩子原先「先解析凭据与站点、后判权」，未授权者可把 `domainId` 填成他人域名，靠错误串差异枚举域名归属，并读到他人的 ZoneId（错误串会落进 `workflow_runs.error` 并返回给工作流 owner）。现改为「先鉴权、再解析」，且「完全无权」与「域名不存在」统一返回 `NOT_FOUND`
- **写类判定失败开放**: 授权钩子对未知 `actionClass` 会落成「读」，且注释与代码相反；现只有显式 `ext.read` 才按读，其余一律按写
- **`zoneId` 被静默忽略**: EdgeOne 账号下传入不同的 `zoneId` 原先被无声丢弃，账号类型变更后旧工作流会在无提示的情况下改打到另一个站点；现报 `ZONE_ID_IGNORED`
- **站点类型默认 mainland**: 复用 DNSPod 凭据调用 EdgeOne 时，国内站与国际站是不同调用域名，原先默认取其一；现必须显式声明 `siteType`
- **事务不归还连接池连接（严重，数据库层，影响所有模块）**: `ConnectionManager.transaction()` 只发 COMMIT/ROLLBACK，从不归还池化连接；PostgreSQL / MySQL 下每次事务泄漏一个连接，池耗尽后所有查询挂起、`disconnect()` 的 `pool.end()` 永不返回。现已补 `Transaction.done()` 并在 `finally` 中调用，附 4 条回归测试

### 🧹 优化
- **提供商层不再直接依赖 BAL**: 新增架构守卫 `providers/__tests__/layer-dependency.test.ts`，解析 import 目标（静态 / 副作用 / 动态 / `require`，先剥注释），命中 `db/bal` 或 `service/dns-provider-service` 即失败
- **源站组同步按地址族**: `origin-group-sync.ts` 只替换对应地址族的记录，A 与 AAAA 可一次写完，族内多条 v4/v6 按旧值精确匹配
- **站点可见性核验缓存**: 站点可见性结果缓存 60 秒，避免每个源站组动作都打一次 `DescribeZones`
- **读与写的准入分开**: 账号权限改为三态（`none` / `read` / `write`），「有读无写」返回可区分的 `WRITE_FORBIDDEN` 而不是笼统的「域名不存在」
- **build-only 不再推送任何镜像**: 该模式的语义是「构建测试」，原先 Docker 两个平台仍会 `push: true` 到 ghcr.io、并合并多架构清单。现在 `push` 由 `release_type != 'build-only'` 控制，`merge-docker` 在 build-only 下整体跳过；汇总作业改为看两个镜像构建作业本身，而不是看被跳过的清单合并
- **发版工作流支持「只构建不发布」**: `release_type` 新增 `build-only` 选项——跑完 `Release Gate`（lint/类型检查/两套单测）、各平台构建与 macOS 冒烟后直接结束，不创建 Release / Tag；`Build-only Summary` 会逐目标列出结果，被请求的目标有一个没成功即判失败
- **macOS 不再发布 SEA 单文件**: 对照实验证明这是上游问题而非本仓库配置——用同一个 node、同样的 `remove-signature → postject → ad-hoc 签名` 流程构建一个 `main` 只有 `console.log` 的最小 SEA，在 macOS 26.6.2 (arm64) 上**同样 `Segmentation fault: 11`**（run 39588352313）。崩溃为 `EXC_BAD_ACCESS / KERN_INVALID_ADDRESS at 0x0`，栈在二进制内、由 dyld 的 `start` 直接调用，`smoke.log` 为空（崩在 JS 之前）。已逐一排除：签名缺失、架构错误、blob 未注入、V8 code cache、JIT entitlements。因此移除 `build-sea-macos-arm` / `build-sea-macos-x64` 两个作业，macOS 用户改用启动包（`HiDNS-macOS-*-Package.tar.gz`，一直构建成功且本地验证过结构与启动脚本）。待上游修复后可恢复
- **macOS SEA 二进制启动即 segfault**: 原生 arm64、`codesign --verify` 通过、`file` 显示架构正确的前提下仍 `Segmentation fault: 11`，且 `/tmp/smoke.log` 为空——说明崩在 V8 初始化之前。同样的构建在 Linux 上可正常启动。原因是 V8 code cache 在 postject 注入**之前**针对未注入的 node 生成，注入改动二进制布局后 macOS 更严格地拒绝它。现在 **macOS 目标一律关闭 `useCodeCache`**（跨架构仍关，Linux/Windows 保持开启）
- **跨架构 SEA 的 V8 code cache**: `sea-config.json` 里 `useCodeCache: true`，而 V8 code cache 与平台+架构绑定。macOS Intel 二进制是在 arm64 runner 上交叉构建的，缓存与目标不匹配会导致启动即崩。现改为跨架构构建时自动关闭 `useCodeCache`（同架构构建保持开启）
- **macOS 首次运行提示**: Release 正文新增说明——下载的二进制带 quarantine 标记时会提示「无法验证开发者」，给出 `xattr -dr com.apple.quarantine` 的处置命令，避免被误判成包坏了
- **启动包从其它目录运行会白屏**: 服务端用 `process.cwd()` 作为 APP_ROOT 去找 `client/dist`，而各平台启动脚本没有先切到包目录——从 Finder 双击（cwd 为 `/`）或从别处执行时前端 404，表现为「页面打不开」。四个平台的 `Start-HiDNS.sh` 已统一改为先 `cd "$(dirname "$0")"`
- **macOS 产物不可用**: SEA 构建脚本对 Mach-O 注入后**从未重新签名**，而注入会破坏 nodejs.org 自带的 ad-hoc 签名，macOS 内核在 execve 阶段直接杀掉进程（表现为双击无反应或「已损坏」）。现已补 `codesign --remove-signature` → 注入 → `codesign --sign -` → `codesign --verify` 的完整流程，并在 macOS SEA 作业里加「构建完必须能启动」的冒烟门禁；`create-release` 也加了产物完整性校验，请求了某平台却构建失败时中止发布，不再发出残缺版本
- **CI 门禁修复**: 工作流长期跑在 Node 20，而代码依赖 `node:sqlite`（Node ≥ 22.5），Test Suite 在 `check:actions` 处必红；统一到 Node 24。同时修掉多处「显示绿但什么都没做」：E2E job（`e2e` 不在 pnpm workspace，`--filter` 空匹配即退出 0）、12 个测试文件不在门禁内（其中 8 个 `node:test` 文件无任何执行入口）、server 侧没有 lint 脚本、push 到 main 时 `commit-checks` 整体被跳过（trufflehog 密钥扫描因此从未在 main 上跑过）、数据库矩阵 8 步只有 1 步能真正失败、`release.yml` 完全没有测试门禁
- **密钥显示开关收窄**: `showDnsProviderSecrets` 此前是全局开关，管理员打开后账号所属团队成员也能拿到明文 `SecretId/SecretKey`；现改为「仅管理员身份 + 开关同时成立」才返回明文

### ⚠️ 行为变更（升级前请确认）
- **EdgeOne 源站组授权口径变更**: 从「对该域名有写权限」改为「对该 EdgeOne 站点有权限」——按账号归属（超管 / 账号创建者 / 账号所属团队成员）+ 站点是否在该账号凭据的可见范围内判定。源站组不是域名资源，一个站点可能没有在 HiDNS 登记过域名
- **写操作收紧**: `ext.tencenteo.originGroup.replace` 要求「超管」或「账号创建者且 role >= admin」；**团队成员只读**。此前由团队成员 owner 的、含 `replace` 的工作流升级后会被拒绝，需账号创建者接管
- **账号停用后源站组操作一律拒绝**（含超管），与域名解析的判定保持一致
- **`siteType` 与 `zoneId` 必须显式声明**: 复用 DNSPod 凭据的工作流若只写了域名，升级后需补 `siteType`（必需）与 `zoneId`（必需）；`edgeoneZones` 候选源可用于获取 `zoneId`
- **虚拟提供商在生产环境不可用**: `NODE_ENV=production` 时既不注册、也不出现在提供商列表中

### 📝 文件变更
- 新增 `server/src/lib/dns/account-context.ts` - 域名/账号解析与账号读写权限判定
- 新增 `server/src/lib/dns/origin-group-core.ts`、`server/src/lib/dns/origin-group-sync.ts` - 源站组 DTO 与按地址族同步
- 新增 `server/src/lib/dns/providers/credential-sharing.ts`、`server/src/lib/dns/providers/availability.ts` - 凭据双向声明、虚拟提供商开关
- 新增 `server/src/lib/dns/providers/tencenteo/origin-group-context.ts`、`origin-group-authorize.ts`、`origin-group-client.ts`、`meta-source.ts`、`extra.ts` - 源站组解析、站点级授权、裸原语与能力声明
- 新增 `server/src/lib/dns/providers/virtual/`（`adapter` / `extra` / `meta-source` / `origin-api` / `store` / `index`）- 虚拟提供商
- `server/src/lib/dns/providers/registry.ts` - 能力挂载、虚拟提供商过滤、凭据声明启动期校验
- `server/src/lib/dns/providers/extra-types.ts` - 能力授权钩子、候选源可选前置参数
- `server/src/workflow/actions/modules/ext.ts` - 授权钩子接入与缺省回退
- `server/src/db/dal/connection.ts`、`server/src/db/dal/types.ts`、`server/src/db/dl/postgresql.ts`、`server/src/db/dl/mysql.ts` - 事务连接归还
- `docs/architecture/dns-core.md`、`docs/VIRTUAL_PROVIDER.md` - 架构口径与虚拟提供商说明
## [2.1.5] - 2026-10-13

### 🐛 Bug 修复
- **命令注入 RCE（严重）**: 服务监控的 ping 检测把目标地址直接拼进 shell 命令，改为 `isSafeHost` 白名单校验（IP 或合法域名）+ `spawn` 参数数组，并补充跨平台参数与 8 秒超时；校验同时覆盖 tcp/http 分支
- **2FA 可被绕过关闭（严重）**: `/api/security/2fa/disable` 从未校验 TOTP 令牌便直接关闭二次验证，会话一旦失窃即可摘除 2FA；现要求校验 TOTP 或备用码后方可关闭
- **代理配置接口越权（严重）**: `/api/network/proxy` 任意登录用户均可读写，且响应体回显明文代理密码；现限制为管理员并脱敏为 `***`，同时删除打印配置明文的调试日志
- **`/api/system` 完全无鉴权**: `/api/system/info` 与 `/version` 未登录即可读取版本与数据库指纹，现要求登录
- **任务管理器忙等活锁（严重）**: 同 ID 任务已在运行时被同步塞回队首，`while` 反复取出同一任务同步自旋，**彻底阻塞事件循环**；实测曾以约 3200 行/秒刷屏、22 秒产生 71123 行日志，且 `setTimeout` 超时回调永不触发导致活锁永久化。现改为异步延后重排（指数退避 + 次数上限），并为未配置超时的任务增加兜底超时
- **数据库故障被误判为「系统未初始化」（严重）**: 初始化状态探测函数吞掉所有异常返回 `false`，使数据库不可达被当作未初始化，进而开放初始化入口，形成「重配数据库 + 创建管理员」的未授权接管链；现改为三态判定（`initialized` / `uninitialized` / `unreachable`），探测失败即抛错
- **初始化入口在进程重启后重新开放（严重）**: 已初始化标记仅存于内存，数据库不可达时重启会导致入口重新打开；现持久化到 `data/.initialized`，启动即读取，重启后仍保持关闭
- **数据库连接态无法复原**: `disconnect()` 销毁连接管理器单例，使随后的重连落在被遗弃实例上；同时 `reconnectAttempts` 仅在成功时清零，重试耗尽后 `connect()` 直接失败、永不重试。现移除单例销毁、入口无条件重置计数、重连上限 3→10 并封顶退避 30 秒
- **未初始化模式门禁缺失**: 原先逐个枚举受保护前缀，遗漏 10 个 `/api/*` 前缀；现改为「默认拒绝 + 显式豁免」
- **`groupedCacheJob` 模块作用域副作用**: 模块导入后 30 秒即无条件提交数据库任务，不检查初始化与连接状态；现收敛到显式启动函数
- **弱随机源**: 会话 ID 与邮箱验证码由 `Math.random()` 改为 `crypto.randomBytes` / `crypto.randomInt`

### 🧹 优化
- **初始化端点限流**: `/api/init/*` 补充请求频率限制
- **分层合规**: 路由层不再直接操作数据库层，数据库配置读写、连接重建与 schema 初始化收敛到 `service/systemSetup.ts`
- **状态一致性**: `/api/init/status` 的 `initialized` 与门禁判定保持一致，并新增 `dbReachable` 字段

### ⚠️ 行为变更（升级前请确认）
- `/api/system/info`、`/api/system/version` **现在需要登录**
- `/api/network/proxy` **现在仅管理员可用**，且响应不再返回明文密码
- `/api/init/database`、`/api/init/admin`、`/api/init/test-db` 在**系统已完成初始化后返回 403**（此前可被持续调用）
- 需要重新安装时，删除 `data/.initialized` 标记文件后重启

### 📝 文件变更
- `server/src/service/serviceMonitor.ts` - ping 参数化与目标白名单校验
- `server/src/routes/security.ts`、`server/src/service/totp.ts` - 关闭 2FA 前校验令牌
- `server/src/routes/network.ts` - 代理接口鉴权与密码脱敏
- `server/src/routes/system.ts` - 系统信息端点鉴权
- `server/src/service/taskManager.ts` - 活锁修复、兜底超时与日志限流
- `server/src/db/connection.ts`、`server/src/db/dal/connection.ts` - 三态探测与连接生命周期修复
- `server/src/service/systemState.ts`（新增）、`server/src/service/systemSetup.ts`（新增） - 初始化状态与配置服务
- `server/src/app.ts`、`server/src/routes/init.ts` - 初始化门禁与端点守卫
- `server/src/service/groupedCacheJob.ts`、`server/src/service/session.ts`、`server/src/service/emailVerification.ts` - 副作用与随机源修复
- `root.ai.md` - 补齐初始化/连接/任务/日志约束，消除路由条款冲突

## [2.1.4] - 2026-10-09

### 🐛 Bug 修复
- **Rainyun 域名与记录列表恒为空**: 适配器读取了不存在的 `res.data.data` / `res.data.total` 字段，而接口实际返回 `Records` / `TotalRecords`；记录列表的 `res.data.data.map()` 还会在字段缺失时抛 `TypeError` 并被 `catch` 静默吞没，导致列表恒为空
- **Rainyun 分页参数错误**: 域名列表查询参数 `per_page` 修正为 `perPage`，并补充接口要求的 `columnFilters` 与 `sort`
- **HiDNS V2 的 MX/SRV 优先级不可用**: 写入体字段由 `priority` 修正为服务端实际字段 `mx`，读取改为 `mx ?? priority`。此前优先级既写不进也读不出，恒为 0
- **HiDNS V2 域名列表在 Token 认证下为空**: 接口在 Token 认证时返回裸数组，适配器此前只识别 `{ total, list }` 形状，现兼容两种响应
- **HiDNS V2 多处字段名不匹配**: 域名、记录数、到期时间、更新时间分别修正为 `name`、`record_count`、`expires_at`、`updated_at`，并保留旧字段兜底
- **HiDNS V2 连接检测误判**: `check()` 现同时接受 `apiVersion` 为 `2` 或 `v2` 并支持顶层取值，此前要求严格等于 `v2`，会把返回 `2` 的服务端判为失败

### 🧹 优化
- **Rainyun 请求头统一**: `X-Api-Key` / `X-API-Key` 统一为小写 `x-api-key`
- **Rainyun 取值容错**: 记录列表与记录详情增加 `|| []` 兜底，避免响应缺字段时抛异常
- **HiDNS V2 类型完善**: 补充 `third_id`、`record_count`、`expires_at`、`mx`、`updated_at` 等字段声明，`id` 类型放宽为 `string | number`
- **清理未使用导入**: Rainyun 适配器移除 4 个未使用导入

### 📝 文件变更
- `server/src/lib/dns/providers/rainyun/adapter.ts` - 响应字段、分页参数与取值容错修正
- `server/src/lib/dns/providers/rainyun/auth.ts` - 请求头统一为小写
- `server/src/lib/dns/providers/hidns_v2/adapter.ts` - 字段名、响应形状、MX 写入与连接检测修正

### ⚠️ 已知风险与行为变化
- **HiDNS V2 `ThirdId` 格式变更（待修复）**: `ThirdId` 由 `${domainType}:${id}` 改为裸 id，经 `createAdapter` 写入 `config.zoneId` 后无法被 `parseDomainRef` 恢复（仅含冒号时才切分），4 处记录操作将恒发 `domainType=internal`。使用非 `internal` 类型域名的账号需验证后另行修复
- **HiDNS V2 连接检测变宽松**: `check()` 移除了原 `GET /domains` 探测，不再验证凭据能否实际读取数据，"测试连接"由强校验退化为仅版本探测

## [2.1.3] - 2026-08-02

### 🧹 优化
- **前端效果优化**: 前段首页与登录页效果展示优化，强调https环境下密码非对称加密传输

## [2.1.2] - 2026-07-29

### 🐛 Bug 修复
- **NS记录过滤过宽**: Dnspod/Gcore 适配器全局过滤了所有 NS 记录，现改为只过滤 @（根域名）的托管商默认 NS 记录，保留子域名 DNS 委派 NS 记录
- **PostgreSQL 布尔类型不兼容**: 修复 `ns_monitor_domains.enabled` 字段在 PostgreSQL 下因类型为 `integer` 却传入 `boolean` 导致写入失败的问题

### 🧹 优化
- **业务适配器 enabled 传参**: 统一所有 `enabledValue` 传参方式为 `'1'`，避免 DB 类型判断分支

### 📝 文件变更
- `server/src/lib/dns/providers/dnspod/adapter.ts` - 增加 `Name` 检查，只过滤根域名 NS
- `server/src/lib/dns/providers/gcore/adapter.ts` - 增加 `Name` 检查，只过滤根域名 NS
- `server/src/db/bal/business-adapter.ts` - 统一 enabled 传参为 `1`

## [2.1.1] - 2026-07-28

### 🐛 Bug 修复
- **运行时间显示 0 问题**: 修复 CSS 选择器类名不匹配（`t-statistic__value` → `t-statistic-content-value`），运行时间前不再显示多余的 0
- **HTTP 探针无数据**: 修复 `fetchWithFallback` 直连 `fetch()` 路径未记录 HTTP 探针的问题，现在无论是否启用代理，所有 HTTP 请求都会记录延迟
- **DNS 明文探针无数据**: 修复 `preferEncrypted` 模式下加密 DNS 成功后不记录明文探针的问题，现在加密查询成功后并行发起明文查询（fire-and-forget）并记录探针

### 🔧 优化
- **探针采集覆盖**: `fetchWithFallback` 所有分支（直连、代理、降级）均统一记录 HTTP 探针

### 📝 文件变更
- `client/src/styles/globals.css` - 修复 CSS 选择器类名
- `server/src/lib/proxy-http.ts` - 直连路径添加 HTTP 探针记录
- `server/src/lib/dns/resolver/resolver.ts` - 并行采集明文 DNS 探针

## [2.1.0] - 2026-07-27

### 🚀 新功能
- **系统资源监控面板**: 全新资源监控系统，支持 CPU/内存/磁盘/运行时间/队列深度/数据库查询等系统指标实时监控
- **DNS Zone 文件导出**: 支持将域名解析记录导出为标准 BIND Zone 文件格式，包含 ASCII 标识和 HiDNS 信息
- **Zone 导出格式选择**: 弹窗让用户选择"相对主机名"（默认，使用 @ 和相对子域名）或"完整主机名（FQDN）"（所有记录为完整域名）
- **DNS 加密/明文探针拆分**: 将 DNS 探测数据拆分为加密（DoH/DoT）和明文两个独立指标，分别记录 p50/p95/p99 延迟百分位
- **探针百分位持久化**: p50/p95/p99 延迟百分位数据持久化到数据库，服务重启后不丢失
- **HiDNS ASCII 标识**: 启动日志和 Zone 文件头部添加 HiDNS ASCII 艺术字标识

### 🐛 Bug 修复
- **DNSPod 导出失败**: 修复 DNSPod 分页导出时 `ResourceNotFound.NoDataOfRecord` 错误导致无限循环的问题
- **DNSPod 记录获取修复**: 修复 DNSPod 适配器吞掉非预期错误导致前端无法感知的问题
- **运行时间显示修复**: 修复运行时间小于 30 分钟时显示为 0 的问题，改为秒级精度实时显示
- **P50/P95/P99 数据覆盖**: 修复数据库 NULL 值覆盖 RingBuffer 实时有效百分位数据的问题
- **探针数据清空问题**: 修复 clearProbes() 每 60 秒清空 RingBuffer 导致前端 loading 直到新数据积累的问题

### 🔧 优化
- **资源监控架构重构**: 采用高频采集、低频写入、内存 RingBuffer、时序数据管理架构
- **WebSocket 轮询保底**: 始终使用轮询获取资源监控数据（15 秒间隔），WebSocket 不稳定时自动保底
- **运行时间显示优化**: 仅显示格式化字符串（Xd Xh Xm Xs / X天 X小时 X分钟 X秒），英文版/中文版自适应
- **数据库初始化流程**: 优化启动顺序：connect() → initializeDSM() → checkpoint() → disconnect() → connect() → 启动业务服务
- **DSM Schema 完善**: 为 `resource_metric_history` 表添加 `uptime_seconds` 等缺失列定义

### 💄 样式
- **页面标题字体阴影**: 暗夜模式黑色阴影、白昼模式白色阴影，确保自定义背景时标题可见
- **按钮字体阴影**: 所有按钮添加自适应字体阴影，提升自定义背景下的可读性

### 🌐 国际化
- **全语言 i18n 对齐**: 补齐 11 种语言（en/zh-CN/ja/ar/de/es/fr/ko/pt/ru/zh-CN-Mesugaki）的 Zone 导出和资源监控相关翻译键

### 📝 技术细节
- **文件变更**:
  - `server/src/service/resource/` - 资源监控服务全套（collector、cache、resolver、monitor、job）
  - `server/src/db/bal/resource-metrics-operations.ts` - 资源指标 BAL 层
  - `server/src/db/dsm/schemas/complete-schema.ts` - 资源监控相关表 schema
  - `server/src/routes/resource-monitor.ts` - 资源监控路由
  - `server/src/routes/records.ts` - Zone 导出功能
  - `server/src/lib/dns/providers/dnspod/adapter.ts` - DNSPod 错误处理修复
  - `server/app.ts` - HiDNS ASCII 标识、启动流程优化
  - `client/src/pages/ResourcePanel.tsx` - 资源监控面板
  - `client/src/pages/Records.tsx` - Zone 导出 UI
  - `client/src/api/resource-monitor.ts` - 资源监控 API
  - `client/src/api/records.ts` - Zone 导出 API
  - `client/src/styles/globals.css` - 字体阴影、运行时间样式
  - `client/src/i18n/locales/*.json` - 11 种语言文件更新
  - `client/package.json`, `server/package.json`, `package.json` - 版本 2.1.0

## [2.0.12] - 2026-07-15

### 🚀 新功能
- **CNAME 展平支持确认**: 为 Cloudflare、DNSHE、Gcore、DnsNeko、DNSPod、Aliyun、AliyunESA、Huawei、Spaceship 启用 `cnameFlattening: true`

### 🐛 Bug 修复
- **DNSPod/Gcore 系统 NS 记录过滤**: 过滤托管商默认 NS 记录（`*.dnspod.net`、`*.dnsv2-5.com`、`*.gcorelabs.net`、`*.gcdn.services` 等），避免与 CNAME 冲突导致无法创建解析
- **DNSPod NS 值末尾点号处理**: `.replace(/\.+$/, '')` 去除尾部点号再匹配，兼容 `f1g1ns2.dnspod.net.` 格式

### 📝 技术细节
- **文件变更**:
  - `server/src/lib/dns/providers/dnspod/adapter.ts` - `isSystemNsRecord()` 过滤系统 NS，`DNSPOD_NS_SUFFIXES` 覆盖全套餐
  - `server/src/lib/dns/providers/gcore/adapter.ts` - 过滤 `*.gcorelabs.net`、`*.gcore-dns.com`、`*.gcdn.services`
  - `server/src/lib/dns/providers/registry.ts` - 9 家提供商 `cnameFlattening: true`
  - `client/package.json`, `server/package.json`, `package.json` - 版本 2.0.12

## [2.0.11] - 2026-07-15

### 🐛 Bug 修复
- **CF 域名被误禁用**: Cloudflare 适配器仅返回 `status=active` 的 zone，避免暂停/删除的 zone 被计入域名列表；同步任务增加空结果安全网，当提供商返回 0 域名但数据库仍有域名时跳过同步，防止全量清空 `enabled`
- **同步任务分页错误处理**: 任何分页请求失败（429 限流、403 等）均跳过同步，不再使用可能不完整的部分结果

### 🔧 优化
- **Cloudflare 域名列表过滤**: API 请求添加 `&status=active` 参数，只同步活跃的域名

### 📝 技术细节
- **文件变更**:
  - `server/src/lib/dns/providers/cloudflare/adapter.ts` - `&status=active` 过滤、`CfZone.status` 字段
  - `server/src/service/domainSyncJob.ts` - 空结果安全网增强、所有分页错误跳同步
  - `client/package.json`, `server/package.json`, `package.json` - 版本 2.0.11

## [2.0.10] - 2026-07-14

### 🚀 新功能
- **HiDNS V2 提供商适配**: 新增 `hidns-v2` DNS 提供商，支持 Bearer 认证、动态线路获取、记录类型透传、域名同步
- **DNS 记录类型 API**: 新增 `GET /api/domains/{id}/record-types` 接口，前端从后端动态获取支持的记录类型
- **记录类型与服务端验证**: 新增 `isTypeSupportedByProvider()` 验证，POST/PUT/batch 三入口校验记录类型是否被提供商支持；动态类型提供商（HiDNS V2）跳过静态核验
- **DnsNeko 适配器完善**: 扩展至 20 种记录类型（`DNSNEKO_RECORD_TYPES`），动态调用 `GET /geo-lines` 获取线路数据
- **Modal 点击外部配置**: `Modal.tsx` 新增 `closeOnOverlayClick` 属性，默认 `false`，表单弹窗不再因点击背景关闭
- **虚拟滚动支持**: `Table.tsx` 和页面组件增加虚拟滚动，优化大量数据渲染性能

### 🔧 优化
- **DSM Schema 自动生成**: 替换三个手写方言文件为 `generate-sql.ts` 统一生成，`complete-schema.ts` 为唯一数据库定义源
- **前端打包与渲染性能**: 优化 Vite 配置和 React 渲染，提升页面加载速度
- **线路选择器重构**: 替换虚拟滚动为搜索过滤，提升线路选择体验
- **域名列表布局优化**: 优化单元格截断和布局效果
- **数据库文件名统一**: 默认数据库名统一规范化

### 🐛 Bug 修复
- **Gcore 重复记录显示**: `mapRRSetToRecords()` RecordId 追加索引，同一 RRset 的多条记录不再冲突
- **Gcore 动态线路禁用**: `getRecordLines()` 仅返回默认线路，保留原动态代码注释
- **DNSPod 线路重复/过滤**: 移除 `N.` 前缀虚拟线路，重复 ID 自动去重
- **DnsNeko 线路硬编码**: `getRecordLines()` 改为动态从 API 获取地理线路
- **NS 监测开关样式**: 修复开关被压缩成圆点的问题
- **Modal 表单意外关闭**: 点击外部不再自动关闭编辑/添加弹窗

### 📝 技术细节
- **文件变更**:
  - `server/src/lib/dns/providers/hidns-v2/` - HiDNS V2 适配器全套（**新建**）
  - `server/src/lib/dns/providers/dnsneko/adapter.ts` - 20 种类型 + 动态 geo-lines
  - `server/src/lib/dns/providers/dnspod/adapter.ts` - 线路去重 + N. 前缀过滤
  - `server/src/lib/dns/providers/gcore/adapter.ts` - 重复记录修复 + 动态线路禁用
  - `server/src/lib/dns/providers/registry.ts` - DNSNEKO_RECORD_TYPES、hidns-v2 注册、proxiable 能力
  - `server/src/lib/dns/DnsInterface.ts` - line name 可选
  - `server/src/lib/dns/record-types.ts` - E-ALICS/ALICS 移除
  - `server/src/routes/records.ts` - isTypeSupportedByProvider 提供商类型验证
  - `server/src/routes/domains.ts` - record-types API、safe config 解析
  - `server/src/mcp/tools.ts` - create/update 记录类型验证
  - `server/src/db/dsm/schemas/` - 方言文件移除 + generate-sql.ts 统一生成
  - `client/src/components/Modal.tsx` - closeOnOverlayClick 属性
  - `client/src/pages/Records.tsx` - recordTypes API 集成
  - `client/src/api/domains.ts` - recordTypes 方法
  - `client/src/api/types.ts` - DNSLine.name 可选、proxiable
  - `client/src/components/RecordForm.tsx` - 代理标志支持
  - `client/src/components/Table.tsx` - 虚拟滚动
  - `client/src/pages/domains/NSMonitorTab.tsx` - 列省略号 + 开关样式修复
  - `client/package.json`, `server/package.json`, `package.json` - 版本 2.0.10

## [2.0.9] - 2026-06-25

### 🚀 新功能
- **RecordType 统一与结构化**: 前后端共享 `RecordType` 联合类型（78 种 IANA 有效类型），`DNS_RECORD_DEFS` 包含 `valueType`、`extraFields`（优先级/权重/端口/算法/标志等）、`validateRecordValue()`、`validateExtraField()`
- **复合值组合**: 为 URI/HTTPS/SVCB/CAA/CERT/DS/SSHFP/IPSECKEY/DNSKEY/TLSA/SMIMEA 添加 `composeValue()`/`parseInitialValue()`，自动组装和解析前缀字段值
- **数据驱动表单**: `RecordForm.tsx` 从 `DNS_RECORD_DEFS` 动态渲染额外字段，无需手写每种类型的控件
- **新增记录类型**: 增加 TLSA、SMIMEA、IPSECKEY、DNSKEY、SSHFP、DS、CERT、URI 等 DNSSEC 和安全记录支持

### 🔧 优化
- **代理记录类型缩减**: `PROXIABLE_RECORD_TYPES` 仅保留 A/AAAA/CNAME，移除 HTTPS
- **i18n 字段标签**: 额外字段标签使用 `t('records.<key>')` 国际化，回退到英文标签
- **Vite base 路径**: `vite.config.ts` `base` 从 `'./'` 改为 `'/'`（绝对路径）
- **类型安全**: `DnsRecord.type` 和 `Provider.capabilities.dns.recordTypes` 全部使用 `RecordType` 类型
- **DOMAIN_VALUE_TYPES**: 改为从 `DNS_RECORD_DEFS` 动态计算
- **后端验证重构**: 路由层调用 `validateRecordValue()` 替代内联验证

### 🐛 Bug 修复
- **HTTP 不安全请求升级**: 禁用 `upgradeInsecureRequests` CSP 头，兼容 HTTP 部署

### 📝 技术细节
- **文件变更**:
  - `server/src/lib/dns/record-types.ts` - 统一记录类型定义与验证（**新建**）
  - `client/src/types/record-types.ts` - 前端镜像（**新建**）
  - `client/src/components/RecordForm.tsx` - 数据驱动表单重写
  - `server/src/routes/records.ts` - 后端验证委托
  - `client/src/api/types.ts` - 类型导入更新
  - `client/src/pages/Records.tsx` - 导入调整
  - `client/src/pages/MailSetupModal.tsx` - 类型兼容处理
  - `server/src/lib/dns/providers/registry.ts` - 能力类型同步
  - `client/vite.config.ts` - base 路径调整
  - `client/package.json`, `server/package.json`, `package.json` - 版本 2.0.9

## [2.0.8] - 2026-06-20

### 🐛 Bug 修复
- **JWT 密钥多模块不一致导致 WebSocket 鉴权失败**: `auth.ts` 与 `websocket.ts` 各维护一套独立的 `BASE_JWT_SECRET` + `getRuntimeSecret`，若 `JWT_SECRET` 环境变量未设置则生成不同随机密钥，前端 WebSocket 连接被拒绝。统一抽离到 `server/src/service/jwt.ts`，两模块共享同一份密钥
- **UDP 域名查询不支持 IPv6 DNS 服务器**: `dgram.createSocket('udp4')` 创建的 IPv4-only socket 发送到 IPv6 地址时报 `send EINVAL`。改为通过 `parseHostPort` 检测地址类型，IPv6 用 `udp6` socket、IPv4 用 `udp4` socket
- **DoH 查询 HTTP 4xx 无回退**: Alidns 对特定域名拒绝 Google JSON API 格式（`?name=&type=`）返回 HTTP 400，导致 DNS 查询失败。改为收到 HTTP 4xx 时自动回退到 `queryDoHWire()`（RFC 8484 wire format）

### 🔧 优化
- **DNS Resolver IPv6 兼容**: `parseHostPort()` 统一替换 `split(':')`，覆盖 UDP/TCP/DoT 全部 DNS 解析路径

## [2.0.7] - 2026-06-19

### 🚀 新功能
- **MCP 禁用态页面**: 全局 MCP 关闭时 `/dash/mcp` 显示禁用提示而非加载管理 UI，支持 10 种语言

### 🐛 Bug 修复
- **Gcore 域名误禁用**: `request()` 静默吞掉所有 API 错误返回空对象，导致 `domainSyncJob` 认为账号下没有域名而禁用全部域名。改为请求失败时 `throw`，并增加 `getError()` 安全网双重防护
- **SQLite 写入未持久化**: WAL 模式下缺少 `PRAGMA synchronous = NORMAL`，重启后数据丢失。新增关闭前 WAL checkpoint + init 完成后强制 checkpoint

### 🔧 优化
- **WHOIS 内存缓存移除**: `WhoisLookup.cache` 无上限 Map 移除，完全依赖 `whois_cache` 数据库缓存（3 小时 TTL），解决内存占用
- **WHOIS 数据库缓存裁剪**: `whois_cache` 表最多保留 100 条，防止无限膨胀
- **SQLite 写入性能**: `PRAGMA synchronous = NORMAL` 消除每次提交的 fsync 等待

## [2.0.6] - 2026-06-16

### 🚀 新功能
- **域名续期高级筛选**: 续期页面新增账号选择器、启用/禁用状态筛选、可折叠筛选面板
- **到期时间自动同步**: `domainSyncJob` 定时同步各提供商返回的 `ExpiresAt` 到本地 `renewable_domains.expires_at` 字段
- **后端续期状态统计**: `GET /api/domains/renewable-domains` 返回 `active`/`expiring`/`expired` 计数（过期阈值 60 天）

### 🔧 优化
- **续期路由泛化**: `POST /api/domains/:id/renew` 通过 `renewalRegistry` 调度，新增续期提供商无需修改路由
- **上游错误透传**: 续期失败时上游 API 原始错误信息直接返回给客户端，不再吞并为 "Renewal failed"
- **提交移除子域名参数**: 续期接口不再需要 body 参数，后端从数据库推导
- **DNS 服务商能力定义重构**: 统一能力定义结构，提高可扩展性
- **过期阈值调整**: 续期过期提醒阈值从 30 天调整为 60 天

### 🐛 Bug 修复
- **Docker 构建失败**: `DomainRenewalTab.tsx` 中 `ReactNode` 未使用 `type` 导入，导致 `verbatimModuleSyntax` 下 tsc 报错
- **CNAME 冲突校验路径错误**: `RecordForm` 中 capabilities 引用路径修复

## [2.0.5] - 2026-06-15

### 🐛 Bug 修复
- **dpdns_reverse 域名每日被禁用**: `getDomainList()` 未实现导致 `domainSyncJob` 将 dpdns_reverse 账号下所有域名/续期域名视为不存在而禁用
  - `getDomainList()` 由空列表改为调用 dpdns API 获取真实域名列表
  - 拆分 `fetchAllDomains()` 内部方法，`listFreeDomains()` 和 `listAllDomains()` 均复用该统一 API 调用

### 🔧 优化
- 完善 GitHub Release 工作流（CHANGELOG 路径修复、PR/Commits 自动汇总）
- 补充版本发布流程和提交信息格式文档

## [2.0.4] - 2026-06-15

### 🚀 新功能
- **dpdns_reverse 提供商**: 新增 DigitalPlat Domains 逆向实现，支持 free 域名列表拉取、续期及定时调度
- **账号按用途过滤**: GET /api/accounts?purpose=dns|renewal 后端过滤，前端域名列表/续费页使用
- **i18n 国际化**: 新增多语言支持（中/英/日/韩/法/德/西/葡/俄/阿），替换 useTranslation 为 useI18n
- **服务商名称本地化**: Accounts 页面、域名列表编辑页、域名续费页使用 t('provider.xxx') 国际化 key

### 🐛 Bug 修复
- **MySQL LIMIT/OFFSET**: 修复 prepared statement 不支持 LIMIT/OFFSET 参数绑定，改为内联整数
- **MySQL 日期格式**: parseDpdnsDate 输出 ISO 8601 格式导致 DATETIME 列写入失败，改为 YYYY-MM-DD HH:mm:ss
- **DSM schema 重建 NOT NULL 冲突**: rebuildTableForSQLite 在 INSERT...SELECT 时对 NOT NULL 列使用 IFNULL 兜底默认值
- **通知渠道无法添加**: NotificationChannels useEffect 用 API 数据覆盖本地未保存的新 channel，新增编辑中跳过逻辑
- **dpdns_reverse 认证**: 添加完整 Chrome 131 浏览器请求头绕过风控拦截
- **Dashboard 提供商分布**: 修复 provider 名称 i18n key 错误

### 🔧 优化
- dpdns_reverse 认证头优化
- 分页参数类型安全处理
- schema-reconciler 字段迁移兼容性提升
- Provider 注册表添加 dns/renewal 能力标识

## [2.0.3] - 2026-06-12

### 🚀 主要更新

#### WHOIS 服务架构重构 ⭐
- **全新适配器+工厂模式架构**：替换旧的调度器体系，实现 WHOIS/RDAP/HTTP-API 三种标准查询适配器
  - WHOIS 协议适配器（端口 43 文本查询）
  - RDAP 协议适配器（HTTP RESTful JSON）
  - HTTP API 适配器（支持自定义字段映射，如 DnsNeko、whoiscx）
- **统一提供商注册表**：`registry.ts` 集中管理顶域/子域/第三方提供商定义，支持多协议并行查询
- **分层并行竞速策略**：顶域 RDAP→WHOIS→HTTP-API→第三方 与 子域 DNS→RDAP→WHOIS→第三方 的智能查询链路
- **DNS 提供商 WHOIS 自动注册**：通过 `whoisSchedulers` 数组自动汇集调度器，新增提供商无需改动 WHOIS 模块
- **查询模式过滤**：新增 `mode` 参数，支持指定上游查询模式（rdap/whois/http），可多选，默认全部
- **平级查询控制**：新增 `noUplevel` 提供商配置，限制 DnsNeko 等限定后缀提供商的平级查询范围
- **状态规范化**：HTTP API 适配器支持状态字段数组转字符串
- **第三方提供商扩展**：新增 whoiscx HTTP API 第三方 WHOIS 提供商
- **创建时间提取**：`WhoisResult` 新增 `creationDate` 字段，DnsNeko 等 HTTP-API 提供商支持注册时间解析
- **缓存策略调整**：内存缓存 TTL 从 6 小时调整为 1 小时（数据库缓存保持 3 小时）

#### SEA 二进制服务管理 ⭐
- **服务安装/卸载支持**：`-i install/-i uninstall` 参数支持 Windows/Linux/macOS 三平台服务部署
  - install 自动携带 `-l info -p 3001` 启动参数
  - Windows 注册为系统服务，Linux 创建 systemd 单元，macOS 使用 launchd plist
- **SEA 自动更新**：`-u on/off` 参数控制自动更新开关
  - 启动时检查 GitHub Releases 新版本，之后每小时检查一次
  - 检测到新版本后自动下载并替换二进制文件后重启服务
  - 支持 Windows/Linux/macOS 全平台

#### 前端增强
- **关于页最新版展示**：新增 GitHub 最新发布版本卡片，支持点击跳转官方发布页
- **多语言补全**：补充关于页最新版块相关的国际化词条

### 📝 技术细节

#### 修改文件统计
- **WHOIS 模块重构**（核心）：
  - `service/whois/types.ts` - 新增 `WhoisResult.creationDate`、`WhoisProviderDefinition.noUplevel`
  - `service/whois/registry.ts` - 新增查询模式过滤、whoiscx 第三方提供商、DnsNeko registerTimeKey
  - `service/whois/lookup.ts` - 分层并行竞速策略重构、查询模式过滤、缓存 TTL 调整
  - `service/whois/methods/http-api.adapter.ts` - 创建时间提取、状态规范化
  - `service/whois/methods/dns-provider.registry.ts` - DNS 提供商自动注册
  - `routes/rdap.ts` - 新增 `mode` 查询参数文档与支持
- **SEA 功能**：
  - `scripts/service-manager.ts` - 跨平台服务管理（**新建**）
  - `scripts/auto-updater.ts` - 自动更新服务（**新建**）
  - `scripts/build-sea.mjs` - 更新支持 `-u` 参数打包
  - `app.ts` - CLI 参数解析扩展
- **前端**：
  - `pages/about/About.tsx` - 最新版 GitHub Release 卡片

### 🔧 兼容性
- ✅ WHOIS 模块完全向后兼容，旧配置和数据不受影响
- ✅ SEA 二进制新增 `-i`/`-u` 参数，不影响现有 CLI 用法
- ✅ 公开 RDAP 路由新增 `mode` 参数，默认行为不变

---

## [2.0.2] - 2026-06-10

### ⚠️ 重大变更

**Node.js 最低版本要求提升至 24.x**：因底层数据库驱动迁移至内置 `node:sqlite` 模块，需 Node.js 24+ 运行环境。

### 🚀 主要更新

#### SEA（Single Executable Applications）二进制打包支持 ⭐
- **node:sqlite 模块迁移**：将底层数据库驱动从 `better-sqlite3` 替换为 Node.js 24+ 内置的 `node:sqlite` 模块
  - 彻底解决 SEA 打包中原生模块的加载兼容性问题
  - 消除对预编译 `.node` 文件的依赖，简化构建流程
  - 同步驱动性能无损失，保持现有数据库操作行为一致
- **跨平台 SEA 构建**：支持将前后端打包为单一可执行二进制文件
  - **Windows**：x64 + ARM64 双架构支持
  - **Linux**：x64 + ARM64 双架构支持
  - **macOS**：x64 + ARM64（Universal Binary）双架构支持
- **嵌入式静态资源**：前端构建产物内嵌至后端代码，二进制独立运行无需外部静态文件
- **CLI 参数支持**：SEA 二进制支持 `-p/--port` 和 `-l/--log-level` 参数传递
  - 示例：`./HiDNS-Windows-x64-v2.0.2.exe -l info -p 3001`
- **数据库路径适配**：SEA 环境下自动使用平台标准应用数据目录（`%APPDATA%/HiDNS` 等）
- **构建脚本增强**：`build-sea.mjs` 支持跨架构下载、tarball 解压和重定向跟随

#### CI/CD 工作流全面升级 ⭐
- **CI 强制 Node.js 24+**：所有工作流程统一使用 Node.js 24.x
- **Release 工作流重构**：
  - 新增 SEA 二进制并行构建步骤（Windows/Linux/macOS 共 6 个 job）
  - 优化 String 类型目录变量传递，避免 JSON 解析错误
  - ARM64 构建改用原生 ARM runner（Windows ARM64 + Linux ARM64），移除 QEMU 模拟
  - 缩短 Windows ARM64 超时限制（360 → 120 分钟）
  - 为各平台发布包添加 `-Package` 后缀，与 SEA 二进制命名区分
  - 新增 `checksums.txt` 校验和文件，包含所有构建产物的 SHA256 哈希
- **Nightly Docker Build 优化**：改用 ARM runner 避免 QEMU 模拟兼容性问题
- **清理冗余文件**：删除 e2e 和 client 目录下无用的 `package-lock.json`

#### 服务监控增强
- **检查结果推送**：新增服务监控检查结果的 WebSocket 实时推送
- **检查接口超时延长**：延长检查接口超时时间，适配慢速场景
- **queryKey 统一**：统一 React Query 的 queryKey，确保数据正确刷新
- **启用状态校验**：在切换检查中增加域名和账号启用状态校验，防止误操作
- **智能域名匹配**：外部 API 调用新增智能域名匹配逻辑

#### 前端优化
- **仪表盘限制**：仪表盘最近操作展示数量限制为最多 15 条，避免列表过长
- **体验优化**：操作类型分布统计不受限制，保留完整 24h 数据视图

### 🐛 Bug 修复

- **SEA 构建**：修复跨架构构建时 Node.js 二进制下载失败（404）和重定向问题
- **pnpm v11 兼容性**：修复构建脚本审批配置从 `package.json` 迁移至 `pnpm-workspace.yaml` 的兼容性问题
- **发布包命名**：修复 Linux ARM64 传统包与 SEA 产物命名冲突（均添加 `-Package` 后缀区分）
- **服务监控**：修复切换检查中未校验域名和账号启用状态的问题

### 📝 技术细节

#### 修改文件统计
- **后端核心**：
  - `scripts/build-sea.mjs` - SEA 跨架构构建脚本（**新建/重写**）
  - `scripts/embed-client.mjs` - 前端资源内嵌工具（**新建**）
  - `sea-config.json` - SEA 配置文件（**新建**）
  - `app.ts` - CLI 参数解析 + 静态资源内嵌加载 + MIME 类型修复
  - `db/dl/sqlite.ts` - node:sqlite 驱动迁移
  - `db/dal/config.ts` - 数据库路径适配（SEA 环境）
- **CI/CD**：
  - `.github/workflows/release.yml` - 全面重写，新增 SEA 构建和校验和上传
  - `pnpm-workspace.yaml` - pnpm v11 构建配置迁移
- **前端**：
  - `pages/dash/Dashboard.tsx` - 仪表盘活动日志限制
  - `api/providers.ts` - 智能域名匹配 API

#### 构建架构
| 平台 | 架构 | SEA | 传统包 | 校验和 |
|------|------|-----|--------|--------|
| Windows | x64 | ✅ | ✅ | ✅ |
| Windows | ARM64 | ✅ | ✅ | ✅ |
| Linux | x64 | ✅ | ✅ | ✅ |
| Linux | ARM64 | ✅ | ✅ | ✅ |
| macOS | ARM64 | ✅ | ✅ | ✅ |
| macOS | x64 | ✅ | ✅ | ✅ |

### 🔧 兼容性
- ⚠️ **Node.js 24+ 必需**：`node:sqlite` 模块是 Node.js 24 内置模块，无法降级
- ⚠️ **pnpm v11+ 必需**：pnpm workspace 配置格式已更新
- ✅ 数据库文件自动适配（开发/SEA/pkg 不同环境）
- ✅ 前端构建产物嵌入 SEA 二进制，无需额外部署
- ✅ 传统 Docker/源码部署方式不受影响
- ✅ `better-sqlite3` 依赖已移除，`package.json` 和 `node_modules` 无需包含该包

---

## [2.0.1] - 2026-06-08

### 🚀 主要更新

#### DNSNeko 域名解析服务商适配 ⭐
- **新增 DNSNeko 适配器**：支持 DNSNeko 域名解析服务商的完整集成
  - 域名列表获取、DNS 记录增删改查、线路切换等功能
  - 配置项支持用户名和 API Key 验证
  - 内置 DNSNeko 服务商图标与图标配置
  - 修复 DNSNeko 适配器的 API 解析异常和记录操作逻辑

#### 服务端分页与搜索优化 ⭐
- **多模块分页支持**：为多个模块添加真正的服务端分页、搜索和类型过滤功能
  - 域名续期页、NS 监测页、服务监控页的分页向后端数据库迁移
  - 分页总数显示优化，统一展示格式（如 "共 N 页数据"）
  - NS 监测页新增按域名搜索功能
  - NS 监测页和服务监控页样式优化
  - 服务监控 Tab 切换添加玻璃背景效果
- **Gcore DNS 适配优化**：修复 Gcore DNS 提供商的主机名处理逻辑
  - 前端展示时自动提取主机名部分（去除域名后缀）
  - 创建/更新记录时自动拼接完整主机名

#### 数据库兼容性增强
- **PostgreSQL 全面兼容**：
  - 统一 `enabled` 字段的布尔值表示方式，修复 PostgreSQL 中 `integer = boolean` 错误
  - 兼容 PostgreSQL 布尔参数类型
  - 优化 PostgreSQL Schema 比对时的列类型变更和新增列的错误处理
- **MySQL 字段变更容错优化**：增强 MySQL 字段变更时的错误处理
- **DSM 迁移增强**：
  - 处理新增非空列时已有数据含空值的情况
  - 修复数据库 Schema 比对未校验字段长度的问题
  - 补全别名匹配时的长度校验逻辑
  - 调整 `domain` 表 `status` 字段长度为 500

#### 前端样式与组件优化
- **SSL 信息列拆分**：将服务监控 SSL 标签页的单一 `ssl_info` 列拆分为加密类型、颁发机构、验证级别、SAN 域名四个独立列
- **Tooltip 溢出修复**：移除表格容器多余的 `overflow: hidden` 样式，修复 TDesign Tooltip 被裁剪的问题
- **Table 组件增强**：支持自定义表格列省略配置（`ellipsis` 属性），允许特定列关闭溢出省略

#### RDAP 公开查询速率限制
- **新增速率限制**：为 `/api/rdap/domain/{domain}` 接口添加速率限制
  - 未认证（公开 IP）：2 请求/秒
  - 已认证（携带 Cookie 或 API Token）：不限速

### 🐛 Bug 修复

- **DNSNeko 适配器**：
  - 修复类型转换错误导致的 ID 提取失败（类型安全修复）
  - 修复 API 解析异常和记录操作逻辑问题
- **DSM 迁移引擎**：
  - 修复新增非空列时已有数据含空值的兼容性问题
  - 修复 Schema 比对未校验字段长度的问题
  - 补全别名匹配时的长度校验逻辑
- **数据库兼容性**：
  - 修复 PostgreSQL 中 `enabled` 字段布尔值与整数比较错误
  - 修复 PostgreSQL Schema reconcile 中新增列的错误处理
  - 增强 MySQL 字段变更容错
- **域名表结构**：调整 `domain` 表 `status` 字段长度至 500，避免数据截断

---

## [2.0.0] - 2026-06-07

### ⚠️ 重大变更

版本号从 1.x 跃升至 2.0.0，标志着以下三个里程碑式模块的正式引入：

- **DSM（Dynamic Schema Migration）模块** — 数据库迁移系统重构
- **MCP（Model Context Protocol）支持**（Beta）— AI 协议集成
- **Service Monitor（服务监控）**（Beta）— 复合型服务状态监控

### 🚀 主要更新

#### DSM 模块引入 ⭐
- **动态 Schema 迁移系统**：全新的数据库迁移架构，支持运行时自动检测和执行迁移
- **智能列验证**：`column-validator.ts` 自动化列存在性检查，确保幂等迁移
- **三数据库一致性**：MySQL/PostgreSQL/SQLite 迁移逻辑完全对齐，消除差异
- **语义化版本追踪**：`semantic_version` 字段实现细粒度版本管理和追踪
- **迁移完整性验证**：34 张表、全部索引和迁移脚本已对齐验证
- **跨版本跃升支持**：当前测试阶段支持从 1.2.0 直接跃升到最新版本

#### MCP（Model Context Protocol）协议集成（Beta）⭐
- **MCP 协议握手支持**：实现 MCP Streamable HTTP 和 SSE 传输协议
- **OAuth 2.0 授权流程**：
  - 完整的授权码流程（Authorization Code Flow）
  - 动态客户端注册（OAuth Dynamic Client Registration）
  - 令牌内省（Token Introspection，RFC 7662）
  - 令牌撤销（Token Revocation，RFC 7009）
  - 客户端凭证流程（Client Credentials Grant）
- **API Key 认证**：支持 API Key 创建、撤销、恢复、过期管理
- **MCP 能力发现端点**：`/.well-known/mcp.json` 标准化端点
- **图形化权限管理**：Web UI 模块级权限选择器（`disabled`/`read`/`write`）
- **权限粒度控制**：基于 `module:permission` 格式的细粒度授权单元
  - ns_monitor、domain_management、renewal_management、log_query、service_monitor
- **MCP 管理页面**：完整的 Web UI 管理界面，展示公共端点、JSON 配置示例
- **OAuth 授权确认页**：前端渲染的授权确认页，与登录页风格一致
- **临时客户端清理**：5 分钟定期清理未绑定临时客户端（接入任务管理器）

#### Service Monitor（服务监控）（Beta）⭐
- **故障转移全面重构**：从单一故障转移升级为复合型服务状态监控
- **三种监测类型**：
  - **SSL 证书监测**：检测站点 SSL 证书到期和有效性
  - **端点访问监测**：监测域名/URL 的可达性和响应状态
  - **DNS 故障转移**：继承原故障转移功能，自动切换 DNS 解析
- **全新表结构**：`serviceguard_monitors` + `serviceguard_status` 两张专用表
- **定时检测任务**：每 300 秒扫描待检条目，接入任务管理器
- **手动检测支持**：支持立即触发单条监测
- **MCP 集成**：5 个 MCP 工具覆盖服务监控全部操作

#### 日志系统全面重构 ⭐
- **新日志规范**：`日期 级别 [主模块名] [子模块] [函数名] [L行号] ["自定义标签"] 内容`
- **自动调用者信息捕获**：通过 `Error.stack` 自动获取函数名和行号
- **智能显示策略**：`HIDNS_LOG_LEVEL=trace` 时全部显示，否则仅 `ERROR` 级别显示
- **嵌套子模块支持**：通过 `.sub()` 实现多级子模块嵌套
- **自定义标签支持**：通过 `.tag()` 添加标注（适用于 Whois 竞速策略标注）
- **Whois 模块日志体系**：完整的四层子模块 + 策略标签体系（SUCCESS/FAILED/FALLBACK 等）
- **核心层全面迁移**：BAL/DSM/DL 所有日志调用已按新规范迁移
- **DNS Provider 标准化**：通过 `internal.ts` 强制统一日志工厂

#### OAuth 授权页前端化
- **授权确认页迁移**：从后端 HTML 模板渲染迁移到前端 React 组件
- **授权状态管理**：未登录提示 + 正确登录后跳转回授权流程
- **登录页 `return_to` 支持**：登录成功后跳转回原始页面
- **多 OAuth 类型复用**：`type=mcp` 参数标识，未来可扩展 `type=hidns`

#### 国际化与 UI 增强
- **浏览器语言自动检测**：首次访问自动匹配浏览器语言偏好
- **底栏统一**：登录页、OAuth 授权页、加载页统一添加版权底栏
- **全局 CSS 按钮颜色修复**：统一 `var(--td-brand-color)` 变量使用
- **Service Monitor 管理页面**：完整的 Web UI（表格+弹窗+手动检测）

### 📝 技术细节

#### 修改文件统计
- **后端模块**：
  - `routes/mcp-config.ts` - MCP 能力发现端点（**新建**）
  - `routes/mcp-oauth.ts` - OAuth 授权流程（重写，前端化）
  - `routes/mcp-apikeys.ts` - API Key 管理（**新建**）
  - `routes/servicemonitor.ts` - 服务监控路由（**新建**）
  - `service/serviceMonitor.ts` - 服务监控核心（**新建**）
  - `service/serviceMonitorJob.ts` - 服务监控定时任务（**新建**）
  - `service/mcp-permission.ts` - MCP 权限定义（**新建**）
  - `mcp/` - MCP 协议层（tools.ts、transport.ts 等）
  - `db/bal/business-adapter.ts` - ServiceMonitor/API Key 操作
  - `db/dsm/schema-reconciler.ts` - DSM 迁移器
  - `lib/logger.ts` - 日志系统全面重构
  - `service/whois/` - 日志规范迁移
  - `routes/failover.ts` → `routes/servicemonitor.ts`（废弃）
  - `service/failover.ts` → `service/serviceMonitor.ts`（废弃）
- **前端模块**：
  - `pages/McpManagement.tsx` - MCP 管理页面（重写）
  - `pages/McpOAuthConsent.tsx` - OAuth 授权确认页（**新建**）
  - `pages/domains/ServiceMonitorTab.tsx` - 服务监控 Tab（**新建**）
  - `pages/domains/FailoverTab.tsx` - 废弃删除
  - `App.tsx` - 路由注册
  - `components/Sidebar.tsx` - 导航更新
- **国际化**：11 个语言文件全面补全

### 🔧 兼容性
- ✅ 1.7.x 配置和数据完全兼容
- ✅ 旧版 `failover_configs`/`failover_status` 表保留，数据不受影响
- ✅ 旧版 API 路径（`/api/failover`）已废弃，重定向到 `/api/servicemonitor`
- ✅ MCP 客户端需重新注册 OAuth 客户端

---

## [1.7.2] - 2026-05-31

### 🚀 主要更新

#### 域名置顶排序优化 ⭐
- **数据库级置顶排序**：在数据库层面实现置顶域名排序，确保跨页正确显示
  - MySQL：使用 `FIELD()` 函数实现高效排序
  - PostgreSQL/SQLite：使用 `CASE WHEN` 表达式实现排序
  - 置顶域名始终排在结果集最前面，不受分页影响
- **前端加载顺序优化**：修复首次加载时置顶排序不正确的问题
  - 等待置顶列表加载完成后再查询域名列表
  - 将置顶列表加入 queryKey，确保自动刷新
  - 置顶状态变更后立即刷新域名列表
- **同名域名检查**：防止用户在不同账号下置顶同名域名
  - 保存前检查是否有重复的域名名称
  - 返回 400 错误并列出所有重复的域名
- **WebSocket 实时通知**：置顶状态变更后实时推送给前端
  - 新增 `sendToUser()` 方法，向指定用户发送消息
  - 发送 `pinned_domains_updated` 事件
  - 前端监听事件并自动刷新域名列表
  - WebSocket 断开时自动降级为轮询（60秒）

#### API 状态码统一 ⭐
- **全面统一错误响应格式**：所有 API 使用标准 HTTP 状态码
  - 400 Bad Request：参数错误、验证失败
  - 401 Unauthorized：认证失败、密码错误
  - 403 Forbidden：权限不足、账号禁用
  - 404 Not Found：资源不存在
  - 429 Too Many Requests：频率限制、账号锁定
- **业务代码映射**：HTTP 状态码 >= 400 时，业务代码与 HTTP 状态码一致
- **影响范围**：
  - auth.ts：~15 处修复（登录、2FA、WebAuthn、密码修改）
  - webauthn.ts：~8 处修复
  - settings.ts：3 处修复
- **兼容性保证**：DDNS Go 等外部适配器只检查 `code === 0`，不受影响

#### RDAP 公开查询优化
- **Punycode 标准化**：RDAP 查询时使用 Punycode 格式的域名
  - 支持国际化域名（IDN）查询
  - 自动将 Unicode 域名转换为 Punycode
  - 符合 RFC 7483 标准
- **直接透传上游响应**：上游返回 RDAP 格式时直接透传，不做转换
  - 保持数据完整性
  - 减少处理开销
  - 解析失败时降级为内部转换

### 🐛 Bug 修复

- **域名置顶排序延迟问题**：修复页面初始化时置顶排序不正确的问题
- **API 状态码不一致**：统一所有 API 的错误响应格式
- **批量操作功能禁用**：完全移除批量删除功能（后端返回 403，前端注释代码）

### 📝 文档更新

- 更新 CHANGELOG 和 RELEASE_NOTES
- 补充域名查询性能优化详细说明
- 添加 API 状态码规范说明

---

## [1.7.1] - 2026-05-31

### 🚀 主要更新

#### 域名管理增强
- **账号禁用权限控制**：禁用 DNS 账号后，该账号下的所有域名操作被完全冻结
  - 前端列表不显示禁用账号的域名
  - API 查询自动过滤禁用账号的域名（包括 DDNS Go 等外部适配器）
  - 单个域名查询、编辑等操作全部拒绝
  - DNS 记录管理（增删改查）全部拒绝
  - WHOIS 查询不受影响（公共功能）
- **账号筛选器优化**：只显示启用的账号，并显示账号类型
- **域名查询性能优化** ⭐：
  - **Token 认证智能优化**：根据 `allowedDomains` 是否为空选择最优查询策略
    - 有限制的 Token：直接根据 ID 列表查询（`getByIds`），性能最优
    - 允许所有域名的 Token：根据角色选择分页查询
  - **数据库分页支持**：使用 `LIMIT/OFFSET` 在数据库层面进行分页，而非内存分页
    - 超管查询：`DomainOperations.getAllForSuperAdminWithPagination()`
    - 普通用户查询：`DomainOperations.getAccessibleDomainsWithPagination()`
  - **性能提升**：万级域名场景下，查询速度提升 10-50 倍
  - **新增参数**：
    - `domain_status`: 支持 `'enabled' | 'disabled' | 'all'` 状态过滤
    - `include_disabled`: 兼容旧版参数（已废弃）
  - **查询日志**：添加详细的查询性能日志，便于监控和优化

#### DDNS Go 适配插件优化
- **日志国际化**：所有日志从中文改为英文，便于国际用户使用
- **分页查询支持**：
  - 域名查询支持自动分页（最多 10 页/1000 个域名）
  - 记录查询支持自动分页（最多 10 页/1000 条记录）
  - 智能终止条件检测
  - 安全限制防止过度查询
- **错误处理改进**：更详细的错误信息和上下文

#### 安全配置页面全面重构
- **数据回填问题修复**：彻底解决安全配置页面字段回显不正确的问题
  - 引入 `formHelpers` 工具模块，统一数据类型转换
  - 支持多种 API 响应格式（`data`、`config`、`rules` 包装）
  - 兼容 snake_case 和 camelCase 字段命名
  - Switch 组件正确显示布尔值状态
- **新增辅助函数**：
  - `toBoolean()` - 统一布尔值转换
  - `toNumber()` - 统一数字转换
  - `toString()` - 统一字符串转换
  - `readValue()` - 支持多键名回退的属性读取
  - `unwrapConfig()` - 解包不同格式的 API 响应
- **代码质量提升**：
  - 新增明确的 TypeScript 类型定义
  - 减少重复的类型转换逻辑
  - 提高代码可维护性

#### DNS 记录管理增强
- **新增记录详情 API**：`GET /api/domains/{domainId}/records/{recordId}`
  - 获取单个 DNS 记录的详细信息
  - 支持权限检查
  - 用于前端编辑记录时获取完整信息

### 🐛 Bug 修复

- **安全页回显问题**：✅ 已修复（通过 PR #30）
  - Switch 组件现在能正确显示所有安全配置字段的状态
  - 包括：登录限制、SMTP 配置、审计规则、安全策略等

#### 已知问题
- **SMTP 发件问题**：部分运行环境下 SMTP 无法发送邮件（待修复）
- **SQLite 数据库迁移问题**：部分 SQLite 数据库可能出现迁移失败（建议使用 PostgreSQL）

### 📝 技术细节

#### 修改的文件
- `server/src/routes/domains.ts` - 单个域名查询权限检查
- `server/src/db/query-builders/domain-query-builder.ts` - 账号 enabled 过滤
- `server/src/routes/records.ts` - 新增记录详情 API
- `client/src/pages/system/SecurityTab.tsx` - 全面重构，使用 formHelpers
- `client/src/utils/formHelpers.ts` - 新增表单辅助工具模块
- `client/vite.config.ts` - 构建配置优化（emptyOutDir）

#### 贡献者
- @zerosnowe - 安全页面回填问题修复（PR #30）

---

## [1.7.0] - 2026-05-28

### ⚠️ 重要提示

**1.6.0 系列版本为 Bug 版本，建议尽快升级到 1.7.0！**

本版本继承了 1.6.0 系列的全部变更，并修复了多个关键问题。

### 🚀 主要更新

#### 邮件模板系统升级
- **新增邮件模板管理功能**：支持 DMARC、SPF、DKIM 等邮件安全记录的快速配置
- **配置预览功能**：添加邮件记录前可预览完整配置，避免误操作
- **主题适配**：配置预览区域完美适配暗黑/明亮/跟随系统主题
- **智能冲突检测**：自动检测域名下所有解析记录，避免记录冲突
- **缓存优化**：邮件模板数据缓存 5 分钟，提升加载速度
- **悬停预览**：长文本字段（主机记录、记录值）支持鼠标悬停预览

#### 数据库迁移系统全面优化
- **语义化版本管理**：引入 `semantic_version` 字段，支持更精细的版本追踪
- **迁移幂等性增强**：所有迁移操作支持重复执行，不会因已存在而报错
- **列验证工具**：新增自动化列验证机制，确保迁移后表结构正确
- **多数据库一致性**：SQLite、MySQL、PostgreSQL 三数据库迁移逻辑完全对齐
- **错误处理改进**：
  - PostgreSQL：修复 `PRAGMA` 语法错误，改用 `INFORMATION_SCHEMA`
  - MySQL：修复 `domain_id` 删除导致的事务回滚问题
  - SQLite：修复 `ADD COLUMN IF NOT EXISTS` 不支持的语法错误
- **迁移日志优化**：详细的迁移过程日志，便于问题诊断

#### IDN 域名支持全面优化
- **后端标准化**：统一使用 `normalizeDomain()` 函数处理国际化域名
- **定时任务支持**：域名同步、续期检查等定时任务正确处理 IDN 域名
- **前端显示优化**：IDN 域名在前端统一转换为 Unicode 显示，更易读
- **API 返回策略**：根据认证方式区分 Punycode/Unicode 编码返回
- **查询优化**：IDN 域名查询使用后端接口，支持 keyword 模糊搜索

#### 前端展示优化
- **表格组件改进**：DNS 记录表格采用 `tableLayout="fixed"`，列宽更稳定
- **悬停预览功能**：NS 监测、邮件设置等页面的长文本字段支持悬停预览
- **主题切换完善**：所有新组件完美适配暗黑/明亮主题
- **缓存策略优化**：关键数据缓存 5 分钟，减少 API 请求次数
- **用户体验提升**：
  - 域名列表自动显示禁用域名（`include_disabled=true`）
  - DMARC 记录主机名智能拼接（`_dmarc.mail` 格式）
  - 冲突检测覆盖全部解析记录，不仅限于当前页

### 🐛 已知问题

#### SMTP 发件问题
- **问题描述**：部分运行环境下 SMTP 无法发送邮件
- **影响范围**：邮件通知、测试邮件功能
- **临时方案**：检查 SMTP 配置，确认网络连接和认证信息正确
- **计划修复**：1.7.1 版本将增强 SMTP 错误日志和兼容性

#### 系统 > 安全页前端回显异常
- **问题描述**：安全配置页面部分字段回显不正确
- **影响范围**：`/dash/system/security` 页面
- **临时方案**：手动重新保存配置即可
- **计划修复**：1.7.1 版本将重构安全配置页面

#### SQLite 数据库迁移问题
- **问题描述**：部分 SQLite 数据库可能出现迁移失败或升级异常
- **影响范围**：使用 SQLite 作为数据库的用户
- **建议方案**：
  1. **重建数据库**：备份数据后重新初始化
  2. **切换到 PostgreSQL**（强烈推荐）：PostgreSQL 是本项目推荐的数据库
- **原因说明**：SQLite 的 DDL 限制较多，迁移复杂度高于 PostgreSQL/MySQL

### 💡 使用建议

#### 数据库选择
**PostgreSQL 是本项目的推荐数据库**，原因：
- ✅ 迁移脚本更友好，支持 `ADD COLUMN IF NOT EXISTS`
- ✅ 表定义更灵活，类型转换更方便
- ✅ 并发性能更好，适合生产环境
- ✅ 事务支持更完善，迁移更安全

#### 升级路径
- **从 1.6.x 升级**：直接升级到 1.7.0，会自动执行所有迁移
- **从 <1.6.0 升级**：建议先升级到 1.6.3，再升级到 1.7.0
- **SQLite 用户**：强烈建议迁移到 PostgreSQL

### 📝 技术细节

#### 修改的文件
- `server/src/db/migration-manager.ts` - 语义化版本管理
- `server/src/db/column-validator.ts` - 列验证工具（新增）
- `server/src/db/schema.ts` - 迁移逻辑优化
- `server/src/db/business-adapter.ts` - 多数据库元数据查询
- `server/src/db/schemas/*.ts` - 表定义更新
- `client/src/pages/MailSetupModal.tsx` - 邮件设置页面
- `client/src/api/domains.ts` - 域名 API 参数优化

#### 新增文档
- `server/docs/database-migration-improvements.md` - 数据库迁移改进说明
- `server/docs/database-enabled-migration-comparison.md` - 多数据库迁移对比
- `server/docs/sqlite-enabled-migration-audit.md` - SQLite 迁移审计报告
- `server/scripts/diagnose-sqlite.js` - SQLite 诊断工具

---

## [1.6.3] - 2026-05-27

### 🐛 修复

#### 数据库迁移完整性修复
- **问题描述**：PostgreSQL `dns_accounts` 表 export-rebuild 迁移后索引丢失；PostgreSQL 旧表升级时 `COALESCE(enabled, TRUE)` 读取不存在列；SQLite `dns_accounts` 表缺失 `enabled` 列定义及相关索引
- **原因分析**：PostgreSQL export-rebuild 采用 DROP+CREATE+RENAME 模式，原表索引不会自动迁移到新表；`dns_accounts` CREATE TABLE 未定义 `enabled` 列，旧版本直接建表时该列不存在
- **修复方案**：
  - PostgreSQL：export-rebuild 迁移步骤后重建 `idx_dns_accounts_created_by`、`idx_team_id`、`idx_type`、`idx_enabled` 四个索引
  - PostgreSQL：迁移脚本中 `COALESCE(enabled, TRUE)` 改为 `TRUE as enabled`，避免读取不存在列
  - PostgreSQL：`dns_accounts` CREATE TABLE 添加 `enabled BOOLEAN NOT NULL DEFAULT TRUE`
  - SQLite：`dns_accounts` CREATE TABLE 添加 `enabled INTEGER NOT NULL DEFAULT 1`
  - SQLite：`createIndexes` 补全 `idx_dns_accounts_created_by`、`idx_team_id`、`idx_type`、`idx_enabled` 索引
- **关联检查**：以 MySQL 表结构为基准，逐表逐列逐索引对比 PostgreSQL 和 SQLite，确认三数据库完全对齐，无遗漏

#### PostgreSQL `idx_domains_enabled` 索引创建顺序修复
- **问题描述**：PostgreSQL 初始化时 `CREATE INDEX idx_domains_enabled ON domains(enabled)` 在 `ALTER TABLE ADD COLUMN enabled` 之前执行，旧表升级时列不存在导致崩溃
- **修复方案**：将 `ALTER TABLE domains ADD COLUMN IF NOT EXISTS enabled` 提前到 `CREATE INDEX` 之前执行

#### 系统 > 安全页配置预填充回显修复
- **问题描述**：`/dash/system/security` 页面审计告警模块配置值无法正确回显到表单
- **原因分析**：后端 `PUT /api/settings/audit-rules` 接口未返回 `data` 字段；前端 `setAuditRules` 直接覆盖状态可能丢失未提交的本地修改
- **修复方案**：
  - 后端：PUT 接口补充返回 `data` 字段，与 GET 接口格式对齐
  - 前端：改用函数式合并更新 `setAuditRules((prev) => ({ ...prev, ...res.data.data }))`

### 🔧 改进与优化
- 更新版本号至 1.6.3
- 全数据库迁移完整性验证：34 张表、全部索引和迁移脚本已对齐

## [1.6.2] - 2026-05-26

### 🐛 修复

#### PostgreSQL 初始化崩溃 - `idx_domains_enabled` 索引创建失败
- **问题描述**：PostgreSQL 数据库中，`domains` 表升级迁移时 `enabled` 列尚未存在，但 `CREATE INDEX idx_domains_enabled ON domains(enabled)` 提前执行，导致 `column "enabled" does not exist` 错误，服务无法正常启动
- **原因分析**：`createTables` 数组中的 `ALTER TABLE ADD COLUMN enabled` 放在 `migrate` 阶段，晚于 `CREATE INDEX` 执行
- **修复方案**：将 `ALTER TABLE domains ADD COLUMN IF NOT EXISTS enabled` 提前到 `CREATE INDEX` 之前执行，确保列存在后再建索引
- **关联检查**：扫描全部 9 个迁移 ALTER TABLE + SQLite schema，确认仅此一处问题

## [1.6.1] - 2026-05-26

### 🐛 已知问题

#### 系统设置 > 安全页配置回显失败
- **影响范围**：`/dash/system/security` 页面的登录限制、审计告警、邮件服务三个模块
- **问题描述**：页面加载时，已保存的配置值未能正确预填充到表单控件中，显示为默认值而非实际配置
- **触发条件**：系统设置中存在已保存的安全相关配置时，进入该页面会触发
- **修复计划**：下个版本修复前端数据回显逻辑和后端接口响应格式对齐

### 🔧 改进与优化
- 更新版本号至 1.6.1

## [1.6.0] - 2026-05-26

### ✨ 新增功能

#### 首页展示页重构（Landing Page）
- **基于 AI_Animation 模板全面重构**
  - 全屏滚动 + 点击切换的交互效果（4 个 Section：Hero / Pipeline / Features / Footer）
  - Canvas 粒子背景 + 呼吸光晕动画 + 粒子间连线
  - 渐变模糊光晕 Blob 装饰（3 层浮动径向渐变）
  - 动画网格背景 + 噪点纹理位移
  - 导航圆点指示器（环形 + 内圆 + 发光）
  - 滚动提示鼠标动画
  - 键盘导航（↑↓←→ / Home / End）+ 触摸滑动支持
  - 响应式适配（窄屏 / 短屏 / 移动端）

- **核心组件工作流水线图**
  - 新增 Pipeline Section 展示 HiDNS 全链路架构
  - 5 层流水线：接入层 → 安全层 → 核心引擎 → 适配层 → 运维保障
  - 每层 3 个子项卡片，带图标 + 名称 + 描述
  - 动画箭头连接器 + 逐层入场动画
  - 悬浮高亮 + 微动效反馈

#### DNS 提供商日志系统
- **集中式适配器日志包装器**
  - 实现 `createLoggingAdapter`，使用 Proxy 统一拦截所有 DnsAdapter 方法调用
  - 自动记录 providerRequest / providerResponse / providerError 日志
  - 集中管理日志格式和行为，减少适配器重复代码

### 🔧 改进与优化

#### 安全与认证
- **Cookie 协议自适应**
  - Cookie `secure` 标志自动适配 HTTP/HTTPS 协议
  - 生产环境 HTTP 下不设置 secure，HTTPS 下自动启用
  - 保证 HTTP 和 HTTPS 可共同使用 Cookie

- **反向代理信任增强**
  - 生产环境 `trust proxy` 默认信任内网（10.x / 172.16-31.x / 192.168.x）
  - `getClientIP()` 自动信任内网代理 IP
  - 添加 `trustProxyIps` 白名单配置支持

- **CORS 智能配置**
  - 默认允许所有来源（`Access-Control-Allow-Origin: *`）
  - 前端自动携带 `withCredentials`，后端按来源自适应
  - 移除手动 CORS 配置需求，简化部署

- **前端路由鉴权完善**
  - 401 拦截跳转排除公开展示页 `/`
  - 有有效 Cookie 时登录页自动跳转到 `/dash`
  - 路由守卫（ProtectedRoute）覆盖所有仪表盘子路由

- **环境配置样板**
  - 完善 `.env.example` 配置样板，覆盖所有可选环境变量
  - 添加 `TRUST_PROXY_IPS`、`COOKIE_DOMAIN`、`CORS_ORIGINS` 等新配置项
  - 补充配置注释说明

#### 表单系统重构（RecordForm）
- **彻底修复编辑记录数据不回显问题**
  - 移除 TDesign FormItem 组件（其会克隆子组件并覆盖 `value`/`onChange`）
  - 改用独立 `useState` 管理每个字段 + 自定义 div 布局
  - `useEffect` 完整依赖数组确保数据同步
  - `formKey`（基于 `initial?.id`）作为依赖，编辑不同记录时状态正确重置
  - `lineOptions` 的 `value` 改为 `String(line.id)` 确保类型匹配

- **预填充默认值**
  - 添加域名解析时预填充默认值（类型=A, TTL=600, 线路=默认）
  - 编辑记录时主机记录、类型、记录值、TTL、线路、备注完整回显
  - 修复安全设置（登录限制 & 审计告警）默认值预填充
  - 修复 API 令牌编辑时域名勾选在前端显示

#### Gcore DNS 提供商优化
- **API 认证修复**
  - 修正认证头格式：`apikey` → `APIKey`（Gcore API 区分大小写）
  - 使用 `requestJson` 替代原生 `fetch`，支持代理和超时

- **响应格式兼容**
  - 支持 `zones` / `rrsets` / `total_amount` 字段解析
  - 适配器 `check()` 正确调用 `/zones?limit=1`

- **线路列表实现**
  - `getRecordLines()` 调用 Locations API 获取真实地理线路
  - 支持洲（continent）/ 国家（country）/ 地区（region）三级线路

- **日志层级优化**
  - 移除冗余的 providerResponse 日志（由 `createLoggingAdapter` 统一处理）
  - 保持与其他适配器一致的日志行为

#### NS 监测修复
- **路由顺序修复**
  - `/available-domains` 静态路由移到 `/:id` 动态路由之前，解决 404 错误
  - 完善 `GET /:id` 处理函数实现并正确闭合

- **字段统一**
  - 使用 `domain_name` 替代 `domain_id` 作为标识符
  - 修复前端监测配置域名列表展示问题
  - 自动获取结果直接填充到编辑栏

- **冗余路由清理**
  - 移除 `/api/ns-monitor/:id/check` 路由
  - 提取 `performNsCheck` 共享函数

#### 前端页面优化
- 系统 > 安全 Tab：登录限制 & 审计告警默认值预填充，移除未使用的 `loginLimitQuery` 变量
- API 令牌编辑：域名列表正确显示已勾选状态
- 域名解析列表：点击域名跳转到解析列表而非 `/`
- 添加域名解析：默认值预填充（类型=A, TTL=600, 线路=默认）

### 🐛 Bug 修复

- **TDesign Alert 弃用警告**
  - `close` → `closeBtn`，消除控制台弃用警告

- **crypto.subtle 不可用错误**
  - `rsaEncrypt.ts` 添加 `window.crypto?.subtle` 存在性检查
  - HTTP 环境下抛出清晰错误而非静默失败

- **TypeScript 编译错误**
  - 修复 `weight` 变量隐式 `any` 类型和声明前使用问题
  - 修复未使用的 `loginLimitQuery` 变量
  - 修复 Docker 构建中的 TS 错误（`tsc -b` 阶段）

- **Docker CI 超时**
  - `docker-build.yml` 中 `build-amd64` 和 `build-arm64` 添加 `timeout-minutes: 15`

### 📦 技术细节

#### 修改文件统计
- **后端核心**：DnsHelper.ts（日志包装器）、Gcore 适配器、ns-monitor 路由
- **前端页面**：Landing.tsx / Landing.css（全屏滚动 + 流水线图）、RecordForm.tsx、SecurityTab.tsx
- **安全认证**：Cookie 中间件、CORS 配置、trust proxy、路由守卫
- **配置文档**：.env.example、CHANGELOG.md、root.ai.md
- **CI/CD**：docker-build.yml（超时限制）

#### 版本升级说明
- 版本号：1.5.1 → **1.6.0**
- 201 次提交（2 周开发周期）
- 完全向后兼容

### ⚠️ 注意事项
- HTTP 与 HTTPS 混合部署时 Cookie 自动适配，无需手动配置
- 反向代理场景建议检查 `TRUST_PROXY_IPS` 环境变量配置
- 新 `.env.example` 为可选配置样板，现有部署无需修改

---

## [1.5.1] - 2026-05-17

### ✨ 新增功能

#### DNS 提供商图标系统
- **动态图标加载**
  - 实现从后端 API 动态加载提供商图标
  - 支持多种图标格式优先级：SVG > PNG > ICO > JPG
  - 添加详细的图标加载日志，便于调试
  
- **图标管理优化**
  - 将所有提供商图标移动到各自的提供商文件夹
  - 统一图标命名为 `icon.{ext}` 格式
  - 添加构建时图标复制脚本
  - 支持从 src 和 dist 目录加载图标

#### 新增 DNS 提供商
- **Gcore DNS 支持**
  - 添加 Gcore DNS 提供商适配器
  - 使用官方 favicon 作为图标
  - 集成到提供商注册表

### 🔧 改进与优化

#### 文档完善
- **README 更新**
  - 更新许可证为 GPL-3.0
  - 添加 Telegram 群组链接
  - 完善项目介绍和社区信息

#### 测试与工作流
- **测试脚本优化**
  - 更新测试脚本使用 vitest
  - 改进工作流错误处理
  - 提升 CI/CD 稳定性

### 🐛 Bug 修复

#### 图标相关问题
- **图标格式修复**
  - 修复 HiDNS 图标格式（使用正确的 favicon.ico）
  - 移除错误的 favicon.svg，只保留 favicon.ico
  - 替换 CaihongDNS 图标为官方 favicon.ico
  - 替换 VPS8 图标为官方 favicon.ico (vps8.zz.cd)
  - 更新 Gcore 图标为官方 favicon
  
- **类型错误修复**
  - 修复 Gcore 适配器在注册表中的类型错误
  - 确保所有提供商适配器类型一致

#### 路由调试
- **Provider 图标路由**
  - 为 provider 图标路由添加调试日志
  - 支持从 src 和 dist 目录加载图标
  - 改进错误处理和日志输出

### 📦 技术细节

#### 修改文件统计
- **后端**：提供商图标路由、Gcore 适配器、registry 注册表
- **前端**：动态图标加载组件
- **资源**：所有提供商图标文件重组
- **文档**：README 更新、许可证信息
- **CI/CD**：测试脚本优化、构建流程

---

## [1.5.0] - 2026-05-17

### ✨ 重大功能

#### 项目品牌升级
- **项目名称变更**
  - 项目从 DNSMgr 正式更名为 HiDNS
  - 所有文档、配置文件和代码标识统一更新为 HiDNS
  - Docker 镜像标签和发布文件名更新为 HiDNS
  - CI/CD 工作流配置同步更新

#### 前端架构重构
- **TDesign 组件库迁移**
  - 全面将 TailwindCSS 前端迁移到腾讯 TDesign 组件库
  - 使用 TDesign 组件重构所有 UI 组件
  - 提升 UI 一致性和用户体验
  
- **新增全局搜索功能**
  - 添加全局搜索功能和 UI 缩放支持
  - 优化用户操作体验
  
- **开源引用页面**
  - 添加开源引用页面展示前端技术栈信息
  - 透明化技术选型

#### WHOIS/RDAP 架构重构
- **集中化 WHOIS 架构**
  - 完全集中化 WHOIS 架构，职责分明
  - 删除分散的 whoisJob.ts，功能分散到 whois/模块
  - providers 只返回原始数据，data-parser 升格为解析中心
  - 只调用已注册 WHOIS 适配器的提供商
  
- **WHOIS 状态存储**
  - 添加 WHOIS 状态数据库存储和多语言支持
  - RDAP API 返回中添加 status 字段
  - 首次查询时正确提取并保存 WHOIS 状态
  - 改进缓存状态解析，支持 RDAP JSON 和 WHOIS 文本
  - 使用专用函数解析 WHOIS 状态，避免正则滥用
  
- **查询策略优化**
  - 公开 RDAP 路由根据查询类型智能处理
  - 公开 RDAP 路由禁用平级查询
  - 恢复完整的内部分层查询架构
  - DNS 提供商查询优先于缓存
  - DNS 提供商查询使用精确域名匹配
  - 明确公开 RDAP 路由不查询 DNS 提供商的原因
  
- **缓存优化**
  - WHOIS 缓存有效期改为 3 小时（从 1 小时调整）
  - 添加 forceRefresh 参数支持强制刷新
  - 优化数据库迁移逻辑，避免重复字段错误

#### 国际化域名 (IDN) 支持
- **全面 IDN 支持**
  - 添加中文域名 (IDN) 支持
  - 前端 CNAME 和记录表单支持国际化域名 (IDN)
  - RDAP 支持国际化域名 (IDN)
  - WHOIS/RDAP 域名续期查询支持国际化域名 (IDN)
  - NS 监测支持国际化域名 (IDN) 和 Punycode
  - 从提供商同步域名支持国际化域名 (IDN)
  - 支持下划线开头的 DNS 记录名称和值
  - 添加 xn-- 前缀边界情况测试
  - 添加国际化域名 (IDN) 测试用例

#### 安全增强
- **安全问题修复**
  - 修复明文安全问题
  - 修复多个安全漏洞
  - 进一步修复数据填充问题
  - 安全解析 account.config，兼容字符串和对象类型

### 🔧 核心优化

#### 表单系统重构
- **RecordForm 重写**
  - 使用非受控模式重写 RecordForm，使用 defaultValue
  - 修复 SRV 记录编辑时字段不回显问题
  - 使用递增 key 确保 RecordForm 每次都重新挂载
  - 简化编辑记录的 initial 传递逻辑
  - 优化 RecordForm 默认值和回显逻辑
  - 修复表单状态初始化和输入值更新问题
  
- **useFormSync Hook 优化**
  - 优化 useFormSync Hook 的初始状态设置逻辑
  - 优化表单同步 Hook 的日志记录和调试功能
  - 修复表单同步 Hook 中的调试日志和加载状态问题
  - 解决表单输入值类型不匹配问题
  
- **账户页面重构**
  - 重构账户页面表单状态管理
  - 优化账户管理页面的数据转换逻辑
  - 修复前端编辑表单数据展示问题 (P0)

#### 系统稳定性
- **启动优化**
  - 添加启动横幅显示项目信息
  - 在启动横幅中添加 GitHub 仓库地址
  - 添加彩色日志输出支持
  - 关闭时跳过数据库健康检查，避免 ERROR 日志
  
- **WebSocket 优化**
  - 优化 WebSocket 日志输出，减少噪音
  
- **登录页优化**
  - 登录页动态显示 OAuth 提供商，移除硬编码 Logto 按钮

#### 多语言支持
- **国际化完善**
  - 添加多语言支持并优化国际化功能
  - 补全所有语言的翻译
  - 修复 release.yml 乱码

### 🐛 Bug 修复

#### 关键 Bug 修复
- **表单回显问题**
  - 修复域名解析记录编辑无法正确回显的问题（持续调试中）
  - 修复安全设置页面表单默认值回显问题
  - 使用 placeholderData 确保表单默认值立即显示
  
- **主机名通配符支持**
  - ✅ 新增 DNS 记录主机名通配符 (*) 支持
  - 允许创建通配符 DNS 记录（如 `*.example.com`）
  - 通配符只能作为独立值或第一个标签使用
  - 拒绝无效的通配符位置（如 `sub.*.example.com`）
  - 前后端验证逻辑保持一致
  
- **WHOIS 相关**
  - 修复 DNSHE WHOIS 字段映射错误
  - 修复 WHOIS 状态缓存问题
  - 修复 WHOIS 查询和 TypeScript 类型错误
  - 修复 WHOIS 缓存保存原始数据格式
  
- **数据库迁移**
  - 优化 SQLite 迁移日志，避免重复列 ERROR
  - 移除 IF NOT EXISTS from SQLite migration
  - 从缓存的 raw_data 中解析 WHOIS 状态

#### 其他修复
- 移除未使用的 useEffect 导入
- 移除未使用的 domainRenewalApi 导入
- 修复 Settings.tsx 未使用导入
- 删除快捷操作卡片（未实现功能）
- 删除未实现的快捷操作翻译

### 📦 修改文件统计
- **后端核心**：WHOIS 架构重构、RDAP 路由优化、数据库迁移
- **前端组件**：RecordForm 重写、TDesign 迁移、表单系统优化
- **国际化**：IDN 支持、多语言补全
- **安全**：多处安全问题修复
- **CI/CD**：品牌更新、工作流优化

### ⚠️ 已知问题
- **域名解析记录编辑回显异常**：部分情况下编辑记录时字段无法正确回显，正在持续调试中
- **系统安全子页部分模块回显异常**：安全设置页面部分表单字段回显存在问题

---

## [1.4.3] - 2026-05-03

### 🐛 Bug修复

#### 日志系统
- **修复 `[object Object]` 输出问题**
  - `logger.ts`: 改进 `formatError` 方法，正确处理普通对象类型错误
  - 现在会显示对象内容而不是 `[object Object]`

#### SQLite 迁移
- **修复 `IF NOT EXISTS` 语法错误**
  - `schema.ts`: 添加 `checkSQLiteColumnExists()` 函数，使用 `PRAGMA table_info()` 检查列是否存在
  - `schema.ts`: 添加 `addSQLiteColumn()` 函数，带存在检查的列添加
  - `schema.ts`: 添加 `handleSQLiteMigrations()` 函数，处理所有 SQLite 特定迁移
  - `sqlite.ts`: 移除不支持的 `ALTER TABLE ADD COLUMN IF NOT EXISTS` SQL 语句

#### 数据库架构
- **修复架构违规问题**
  - `business-adapter.ts`: 添加 `DomainOperations.getAllForSuperAdmin()` 专用方法
  - `business-adapter.ts`: 删除暴露内部实现的 `queryInternal` 方法
  - `domains.ts`: 路由现在使用专用方法而不是直接调用内部函数

#### 初始化流程
- **修复 Windows 环境下初始化路由 500 错误**
  - `init.ts`: 修复 `/admin` 路由，添加 try-catch 处理数据库未连接的情况
  - `init.ts`: 增强 `/test-db` 和 `/status` 路由的日志记录
  - `business-adapter.ts`: `testSqliteConnection` 添加 Windows 路径处理（统一使用正斜杠）

#### 用户偏好设置
- **修复 `getPinnedDomains` 错误**
  - `business-adapter.ts`: 添加 try-catch，当表或字段不存在时返回空数组

#### Express 中间件
- **修复 `req.ip` 只读属性错误**
  - `clientIP.ts`: 移除设置 `req.ip` 的代码，只设置 `req.clientIP`
  - `errorHandler.ts`: 使用 `getRequestIP()` 替代 `req.ip`

#### 错误处理
- **增强错误日志记录**
  - `errorHandler.ts`: 添加错误堆栈信息、请求路径、方法、IP 地址
  - `init.ts`: 改进数据库连接测试的错误日志

### 📦 修改文件
- `server/src/lib/logger.ts`
- `server/src/middleware/errorHandler.ts`
- `server/src/middleware/clientIP.ts`
- `server/src/db/schema.ts`
- `server/src/db/schemas/sqlite.ts`
- `server/src/db/business-adapter.ts`
- `server/src/routes/init.ts`
- `server/src/routes/domains.ts`

### 🔧 兼容性
- ✅ 完全向后兼容
- ✅ 支持旧版本 SQLite (< 3.2.0)
- ✅ 修复 Windows 路径分隔符问题

---

## [1.4.2] - 2026-05-04

### ✨ 核心改进

#### DNS线路系统全面优化
- **统一线路ID规范**
  - 统一所有DNS提供商默认线路ID为 `'0'`
  - 修复 11+ 个提供商适配器的 fallback 值
  - 确保前后端线路ID完全一致
  
- **前端显示优化**
  - Records.tsx：支持 `'0'` 和 `'default'` 都显示为"默认"
  - RecordForm.tsx：统一表单初始化默认值为 `'0'`
  - 单线路和多线路提供商行为一致
  
- **阿里云适配器修复**
  - normalizeLine 函数保留 `'0'` 不转换
  - mapRecord 使用 normalizeLine 处理线路ID
  - 添加/更新/查询记录的线路ID保持一致

#### DNSHE功能增强
- **CNAME拉平支持**
  - 支持根域CNAME记录（@记录）
  - registry.ts 设置 `cnameFlattening: true`
  - 前端不再显示CNAME冲突错误
  
- **NS监测优化**
  - NSMonitorTab.tsx 前端过滤已添加的域名
  - 避免用户选择后提交遇到重复错误
  - 与续期域名的去重逻辑保持一致

### 🔧 CI/CD优化

#### Telegram通知集成
- **工作流整合**
  - 将 release-tg.yml 集成到 release.yml
  - Telegram通知作为发布流程的最后一步
  - 删除独立的 release-tg.yml 文件
  
- **配置修复**
  - 使用 `topic: 14` 参数（而非 message_thread_id）
  - 使用 Markdown 格式（而非 HTML）
  - 所有消息标签转换为 Markdown 语法

### 🌐 网络层优化

#### WebSocket真实IP获取
- **反向代理支持**
  - websocket.ts 使用 getClientIP 函数
  - 支持 X-Forwarded-For 和 X-Real-IP 头部
  - 日志正确记录真实客户端IP
  
- **TypeScript修复**
  - 添加 getClientIP 导入语句
  - 解决编译错误

### 📦 技术细节

#### 修改文件统计
- **后端适配器**（11个）
  - dnshe, vps8, west, huoshan, baidu, aliyun
  - namesilo, powerdns, spaceship, common, _example
  
- **前端组件**（3个）
  - Records.tsx（线路显示逻辑）
  - RecordForm.tsx（表单初始化和选择器）
  - NSMonitorTab.tsx（NS监测域名过滤）
  
- **CI/CD配置**
  - .github/workflows/release.yml
  
- **中间件**
  - server/src/service/websocket.ts

#### 影响的DNS提供商
阿里云、腾讯云、华为云、火山引擎、京东云、百度云、西部数码、宝塔、DNSHE、VPS8、NameSilo、PowerDNS、Spaceship等

### 🐛 Bug修复
- 修复线路fallback值不一致问题（'default' → '0'）
- 修复前端线路选择器默认值问题（'' → '0'）
- 修复WebSocket IP获取问题（remoteAddress → getClientIP）
- 修复TypeScript编译错误（缺少import）
- 修复阿里云normalizeLine转换问题（'0' → 'default'）

### 🔧 兼容性
- ✅ 完全向后兼容
- ✅ 不影响现有配置和数据
- ✅ 前端同时支持 '0' 和 'default' 显示
- ✅ 自动适配新旧数据格式

---

## [1.4.1] - 2026-05-03

### ✨ 新增功能

#### WebSocket 实时通信系统
- **全系统 WebSocket 支持**
  - 实现单连接复用架构，所有组件共享一个 WS 连接
  - 支持 38 种事件类型，覆盖所有核心功能
  - 后端 12 个路由文件，45+ 个推送点
  - 前端 15 个页面已集成实时数据支持
  
- **优雅降级机制**
  - WebSocket 3 秒超时后自动降级到 React Query 轮询
  - 不同页面有不同的轮询间隔（60秒 ~ 5分钟）
  - 确保在网络不稳定时仍能正常刷新数据
  
- **事件推送覆盖**
  - **域名管理**：`domain_created`/`updated`/`deleted`/`renewed`
  - **账号管理**：`account_created`/`updated`/`deleted`
  - **DNS 记录**：`record_created`/`updated`/`deleted`/`status_changed`
  - **用户管理**：`user_created`/`updated`/`deleted`
  - **团队管理**：`team_created`/`updated`/`deleted`/`member_added`/`removed`
  - **Token 管理**：`token_created`/`revoked`/`updated`
  - **审计日志**：`audit_log_created`（管理员实时查看）
  - **系统设置**：`smtp_updated`/`oauth_updated`/`config_updated`/`security_config_updated`
  - **安全设置**：`2fa_enabled`/`disabled`/`trusted_device_removed`
  - **NS 监测**：`ns_monitor_created`/`updated`/`deleted`
  - **故障转移**：`failover_config_created`/`updated`/`deleted`
  - **隧道管理**：`tunnel_config_updated`/`deleted`

#### 关于页面增强
- **动态贡献者列表**
  - 从 GitHub API 动态获取真实贡献者
  - 显示贡献者头像、用户名和提交次数
  - 点击可跳转到贡献者 GitHub 主页
  - 24 小时缓存策略，减少 API 调用
  
- **信息完善**
  - 添加 GitHub 仓库链接
  - 显示开源协议（GPL-3.0）
  - 添加 Telegram 社区群组链接
  - 支持多语言翻译（10 种语言）

### 🔧 问题修复

#### 路由冲突修复
- **Express 路由顺序问题**
  - 修复 `/renewable-domains` 被 `/:id` 动态路由拦截的问题
  - 将静态路由移到动态路由之前，确保优先匹配
  - 添加路由顺序警告注释，防止未来再次出现
  
- **WebSocket Token 编码**
  - 对 WebSocket token 进行 URL 编码，避免特殊字符导致连接失败
  - 确保兼容性和安全性

#### 数据库兼容性
- **PostgreSQL 类型修复**
  - 修复 `renewable_domains` boolean 类型比较错误（`TRUE` vs `1`）
  - 修复 SMTP 和 RDAP 缓存 SQL 语法错误
  - 修复 WHOIS 缓存 SQL 语法错误
  
- **WHOIS 缓存回退机制**
  - 修复 try-catch 回退机制导致的 SQL 语法错误

#### 性能优化
- **域名列表查询优化**
  - 超管 Token 域名列表查询：直接执行简单 SQL，避免权限检查
  - Token 认证域名列表查询：使用 ID 列表直接查询，避免复杂子查询
  - Token 认证跳过逐个权限检查，提升查询速度
  
- **DNSHE 域名到期时间**
  - 优先使用数据库缓存，避免重复查询 API
  - 通过 WHOIS 调度器获取，与续期功能保持一致

### 🎨 UI/UX 改进

#### 分页与排序优化
- **置顶域名排序**
  - 置顶域名在分页前排序，确保始终显示在第一页
  - 用户体验提升，重要域名始终可见
  
- **DNSPod 线路获取**
  - 添加详细日志以便调试
  - 提升问题诊断效率

#### 代理状态支持
- **Cloudflare 和 Aliyun ESA**
  - 支持代理状态管理
  - 添加 `GET /domains/:id` 接口以支持代理状态显示

###  国际化

- **多语言翻译完善**
  - 补全所有语言的关于页面翻译
  - 添加 `renew_domain` 操作类型的多语言翻译
  - 补全域名续期页 i18n 翻译
  - 优化账号显示格式

### 📚 文档

- **WebSocket 实施文档**
  - 添加 WebSocket 后端推送实施指南
  - 添加 WebSocket 实时数据集成指南
  - 添加快速开始文档
  - 更新实施进度报告（100% 完成）

- **开源协议变更**
  - 更新开源协议为 GPL-3.0
  - 更新 LICENSE 文件

### 🧹 代码清理

- **废弃代码移除**
  - 删除已废弃的旧版 NSMonitor.tsx 页面（692 行）
  - 保持代码库整洁

- **自动续期优化**
  - 自动续期添加数据库更新
  - 移除审计日志（自动任务无需审计）

### 🔒 安全增强

- **Nginx 反向代理支持**
  - 正确获取客户端真实 IP
  - 优化客户端 IP 获取逻辑，自动信任内网 IP 段

### 📊 统计数据

- **提交数量**：50+ commits
- **新增文件**：8 个
- **修改文件**：35+ 个
- **删除文件**：1 个（废弃代码）
- **代码变更**：+3,500 / -1,200 行

---

## [1.4.0] - 2026-04-30

### ✨ 新增功能

#### 域名续期系统重构
- **独立续期域名管理表** (`renewable_domains`)
  - 创建独立的 `renewable_domains` 表，实现续期域名的独立管理
  - 支持多数据库（SQLite/MySQL/PostgreSQL）自动迁移
  - 续期域名与核心域名表解耦，提升数据隔离性
  
- **范式化续期架构**
  - 将域名续期页面改为范式实现，使用通用续期调度器架构
  - 续期域名列表从数据库查询，使用 `domains` 表的 `expires_at` 字段
  - 支持批量添加续期域名到列表
  
- **两步式添加续期域名对话框**
  - 第一步：选择账号
  - 第二步：选择子域名（分页式选择器）
  - 过滤已添加的续期域名，只显示未添加的域名供选择
  - 显式设置 `enabled=1`，修复启用状态问题
  
- **续期权限验证增强**
  - 修复域名续期权限验证逻辑
  - 增强权限检查日志，便于诊断问题
  - 支持多账号权限隔离

#### WHOIS 缓存数据库化
- **WHOIS 缓存改用数据库存储**
  - 创建 `whois_cache` 表，支持 SQLite/MySQL/PostgreSQL
  - 完全接入任务管理器，后台定时刷新
  - 补全 `WhoisResult` 类型所需的 `domain` 和 `raw` 字段
  
- **自动迁移支持**
  - 添加 `whois_cache` 表自动迁移
  - 根据数据库类型选择正确的 SQL 语法
  - PostgreSQL 和 SQLite 支持 `pinned_domains` 字段迁移

#### 任务管理器优化
- **优先级插队机制**
  - 任务管理器支持优先级插队
  - 域名缓存刷新使用高优先级
  - 域名续期和故障转移任务接入任务管理器
  
- **NS 监测并发控制**
  - 引入任务管理器并优化 NS 监测并发控制
  - 防止大量并发请求导致超时

#### 用户置顶域名功能
- **后端实现**
  - 添加用户置顶域名功能（后端+API）
  - 创建 `user_preferences` 表，支持 MySQL JSON 类型
  - 为 PostgreSQL 和 SQLite 添加 `pinned_domains` 字段迁移
  
- **前端 UI**
  - 完成用户置顶域名功能前端 UI
  - 支持用户自定义域名排序

#### DNS 提供商模块化重构
- **DNS 提供商完全模块化**
  - 将 `_template.ts` 转换为 `_example` 示例文件夹
  - 统一 DNS 提供商接口规范
  - 支持 VPS8 等新提供商
  
- **VPS8 支持**
  - 添加 VPS8 提供商支持
  - 修复 record ID 类型转换问题
  - 添加详细操作日志

### 🎨 UI/UX 改进

#### 分页式域名选择器
- **API 令牌域名选择**
  - 为 API 令牌域名选择添加分页支持
  - 完善搜索和过滤功能
  - 每页显示 20 个域名
  
- **NS 监测域名选择**
  - NS 监测添加域名对话框使用分页式选择器
  - 将 `<select>` 下拉框改为单选按钮列表样式
  - 添加搜索功能和分页控件
  - 样式与 API 令牌完全一致
  
- **故障转移页面**
  - 为故障转移页面添加前端分页功能
  - 支持大数据量场景

#### 分页底栏常驻显示
- **统一分页体验**
  - 所有涉及分页的页面，分页底栏常驻显示
  - 即使只有一页数据也显示分页控件
  - 保持界面一致性，避免布局跳动
  - 影响页面：DomainListTab, FailoverTab, Tokens, Records

#### 确认对话框优化
- **文本长度限制**
  - 限制确认对话框文本最多 3 行
  - 超出显示省略号（使用 `line-clamp-3`）
  - 避免长文本破坏布局

### 🌍 国际化 (i18n)

#### 全面补全翻译
- **10 种语言完整翻译**
  - 补全所有语言的域名续期 Tab 翻译（AR, DE, ES, FR, JA, KO, PT, RU, ZH-CN, Mesugaki）
  - 补全所有语言的 NS 监测翻译键
  - 补全雌小鬼语言翻译（超有味的杂鱼风格）
  - 削弱了雌小鬼语言的干扰，保持趣味性但不过度
  
- **翻译键补充**
  - 添加 `common.deselectAll` 翻译键
  - 修复 `common.search` 在 Mesugaki 版本中未翻译的问题
  - 补全英文 i18n 翻译（domainRenewal 和 common.deselectAll）

#### 翻译质量优化
- **人工修复缩进**
  - 肉编模式：人工修复 i18n 缩进
  - 确保 JSON 格式正确
  
- **调试支持**
  - 添加 i18n 调试日志
  - 便于诊断翻译加载问题

### 🔧 技术优化

#### 域名查询优化
- **记录数缓存机制**
  - 实现域名记录数缓存机制
  - 后台定时刷新避免请求阻塞
  - 提升域名列表加载速度
  
- **pageSize 优化**
  - 修复多个页面域名列表只显示第一页的问题
  - 设置 `pageSize=1000`，支持大数据量场景
  
- **accountId 参数支持**
  - 优化域名查询逻辑，支持 `accountId` 参数
  - 添加权限回退机制

#### DNSHE 适配器优化
- **域名拼接逻辑修复**
  - 修复 DNSHE 适配器域名拼接逻辑
  - 使用 API 返回的完整域名（`full_domain`）
  - 避免域名重复问题（如 `xxx.xxx.example.com`）
  
- **恢复使用 full_domain**
  - 从 subdomain 和 rootdomain 重新构建 full_domain
  - 优先使用 API 返回的 `full_domain` 字段
  - 不手动拼接，减少错误

#### Cloudflare 修复
- **zoneId 优先级修复**
  - 修复 Cloudflare zoneId 优先级错误导致无法获取解析记录
  - 修复授权头重复设置问题
  
- **配置字段匹配**
  - 修复 `zoneId` 与 `domainId` 不匹配问题

#### 路由顺序修复
- **动态路由拦截问题**
  - 修复路由顺序问题
  - 将 `/renewable-domains` 移到 `/:id` 之前
  - 避免被动态路由拦截

#### TypeScript 类型修复
- **多处类型错误修复**
  - 修复 DomainListTab TypeScript 错误
  - 修复 business-adapter.ts 中的 TypeScript 类型错误
  - 修复 UserPreferencesOperations 导入问题
  - 修复 RenewableDomainOperations.add 返回值类型错误
  - 修复 filteredDomains TypeScript 类型错误
  - 修复 getByAccountIdAndName 重复定义和类型转换错误

#### 数据库兼容性
- **PostgreSQL boolean 类型**
  - 修复 PostgreSQL boolean 类型比较错误
  - 统一使用 TRUE/FALSE
  
- **remark 字段统一**
  - 统一三种数据库 `renewable_domains` 表 remark 字段定义（允许 NULL）
  - 修复 PostgreSQL renewable_domains 表 remark 字段不能有默认值的问题
  - 修复 MySQL renewable_domains 表 remark 字段不能有默认值的问题

### 🐛 Bug 修复

#### NS 监测修复
- **误报问题修复**
  - 修复 NS 监测误报问题
  - 修复 NS 监测页面超时导致失去登录状态
  
- **PostgreSQL 类型错误**
  - 修复 PostgreSQL NS monitor enabled field type error

#### DNSHE 修复
- **域名格式重复**
  - 修复 DNSHE 域名格式重复问题
  - 添加账号名称唯一性验证
  
- **API 文档对齐**
  - 根据 DNSHE API 文档修复域名列表获取逻辑
  - 移除 `expires_at` 字段，对所有子域名尝试续期

#### 其他修复
- **JSON 语法错误**
  - 修复 zh-CN.json JSON 语法错误
  - 删除 zh-CN.json 中重复的 title 和 subtitle 键
  
- **if 语句块缺失**
  - 修复 domains.ts 中 if 语句块缺少闭合大括号的语法错误
  
- **未使用的导入**
  - 移除未使用的 Calendar 导入以修复 Docker 构建
  - 移除未使用的 RefreshCw 导入以修复 Docker 构建
  - 移除未使用的 selectedAccountId 状态
  - 删除未使用的 handleAddDomain 函数
  - 删除未使用的 dnsheListSubdomains 导入

### 🗑️ 清理和优化

#### 废弃代码清理
- **旧 API 删除**
  - 删除废弃的 `/dnshe-subdomains` API
  - 标记 `/dnshe-subdomains` 为 deprecated
  
- **旧页面删除**
  - 删除旧的 DomainRenewal.tsx 页面和相关路由
  - 删除旧的添加域名表单代码
  - 删除临时脚本文件

#### 通用 API 替代
- **providers API**
  - 前端改用通用 providers API 获取可续期域名
  - 创建通用 providers 路由用于获取可续期域名列表
  - 不再依赖 DNSHE 特定 API

### 📝 文档更新

- **架构文档更新**
  - 更新架构文档，添加 WHOIS 和续期调度器说明
  - 添加任务管理器使用文档
  - 更新文档版本号为 v1.3.2
  
- **提供商文档**
  - 更新文档添加 VPS8 提供商支持
  
- **Tab 文案优化**
  - 修正域名页各 Tab 的标题和简介文案

### 🚀 性能优化

- **代理超时优化**
  - 代理超时缩短为 10 秒
  - 添加性能监控日志
  
- **后台刷新机制**
  - 域名记录数后台定时刷新
  - WHOIS 缓存后台定时刷新
  - 避免前端请求阻塞

---

## [1.3.2] - 2026-04-28

### ✨ 新增功能

- **WHOIS 查询注册商模式**
  - 实现 WHOIS 调度器注册商模式，支持 DNS 提供商注册 WHOIS 查询能力
  - 新增 `WhoisScheduler` 接口和注册表，统一 WHOIS 查询架构
  - DNSHE 提供商实现 WHOIS 调度器
  - 应用启动时自动初始化所有 WHOIS 调度器

- **RDAP 路由查询策略优化**
  - `/api/rdap` 公开路由采用简化查询策略
  - 顶域查询：顶域 > 第三方
  - 子域查询：仅查询子域，失败则放弃（不查询父域）
  - 适用于 NS 托管子域名场景（如 xxx.baidu.com）

- **禁用父域查询选项**
  - `whoisService.query()` 新增 `skipParentFallback` 选项
  - 支持禁用父域 fallback 查询
  - 新增 `querySubdomainOnly()` 私有方法
  - 子域查询顺序：子域 > 平级 > 第三方（仅子域）

### 🔧 架构优化

- **代理请求性能优化**
  - 代理超时从 30 秒缩短为 10 秒
  - 添加详细的性能监控日志
  - 记录代理请求和直连请求的耗时
  - 更快回退到直连，提升用户体验

- **DNSHE API URL 规范化**
  - 修正 DNSHE API 基础 URL 格式
  - baseUrl 改为纯净路径：`https://api005.dnshe.com/index.php`
  - 动态构建完整 URL，代码结构更清晰

### 🐛 Bug 修复

- **DNSHE 凭证检查改进**
  - 添加 Content-Type 检查，避免 JSON 解析 HTML 错误页面
  - 改进错误日志，显示响应预览（前 200 字符）
  - 便于诊断 API 连接问题

- **DNSHE WHOIS 类型修复**
  - 将 DNSHE WHOIS status 字符串转换为数组以符合接口规范
  - 修复类型不匹配导致的运行时错误

- **代码冗余清理**
  - 移除 scheduler.ts 中重复的 result 展开操作
  - 移除 whoisScheduler.ts 中重复的 result 展开操作
  - 避免字段冲突和覆盖

- **域名续期逻辑优化**
  - 根据 DNSHE API 文档修复域名列表获取逻辑
  - 移除 expires_at 字段（API 不返回此字段）
  - 对所有子域名尝试续期，让 API 服务端判断是否过期
  - 移除续期日志中对 expires_at 的引用

### 🎨 UI 改进

- **隐藏域名续期 Tab**
  - 暂时隐藏域名管理页面的续期 Tab
  - 保留后端功能和独立路由，未来可重新启用

## [1.3.1] - 2026-04-26

### ✨ 新增功能

- **域名管理页面重构**
  - 支持域名页面 tabs 结构（域名列表、故障转移、NS 监测）
  - DNSHE 提供商支持根域 CNAME 记录

### 🔧 架构优化

- **DNS 提供商模块化重构**
  - DNS 提供商完全模块化重构，提升代码可维护性
  - 将 _template.ts 转换为 _example 示例文件夹
  - 修复 dnsmgr 被 gitignore 忽略问题
  - 清理 DNSHE 文档文件

### 🐛 Bug 修复

- **Cloudflare 授权修复**
  - 修复 Cloudflare 授权头重复设置问题
  - 修复 Cloudflare zoneId 优先级错误导致无法获取解析记录
  - 确保使用正确的 Zone ID 调用 Cloudflare API

- **NS 监测功能修复**
  - 修复 NS 监测误报问题（DNS 污染检测优化）
  - 修复 NS 监测页面超时导致失去登录状态
  - 优化 React Query 重试策略（retry: 1, staleTime: 30s）

- **VPS8 提供商修复**
  - VPS8 解析记录操作添加详细日志
  - 修复 VPS8 record ID 类型转换问题

- **数据库兼容性修复**
  - 修复 PostgreSQL NS monitor enabled 字段类型错误

- **国际化完善**
  - 补全所有语言 i18n 翻译（英文、中文简体、雌小鬼、日语、韩语、法语、德语、西班牙语、葡萄牙语、俄语、阿拉伯语等）
  - 优化 NS 监测 UI 翻译

- **记录表单线路选择修复**
  - 修复 A、AAAA、CNAME 等记录类型缺少线路选择的问题
  - 确保所有非代理模式的提供商始终显示线路选择器
  - 修复线路表头翻译错误（显示"线路"而非"默认"）
  - 优化 `canSelectProxy` 逻辑，提升用户体验

## [1.3.0] - 2026-04-26

### ✨ 新增功能

- **VPS8 DNS 提供商支持**
  - 添加 VPS8 (vps8.zz.cd) DNS 提供商适配器
  - 支持 HTTP Basic Auth 认证（固定用户名 "client"）
  - 支持域名列表查询和到期时间获取
  - 支持代理配置（fetchWithFallback）
  - 简化配置，仅需 API Key

- **开放的 RDAP 查询服务**
  - 新增 `/api/rdap/domain/{domain}` 公开查询接口
  - 无需鉴权，完全开放访问
  - 符合 RFC 7483 国际标准格式
  - 直接调用 WHOIS/RDAP 系统，不走数据库
  - 支持 CORS 跨域访问
  - 返回标准 RDAP JSON 格式（application/rdap+json）

- **智能到期时间获取策略**
  - 根据域名类型动态调整优先级：
    - 顶域：顶域 WHOIS > DNS 提供商 API > 第三方 WHOIS
    - 子域：DNS 提供商 API > 顶域 WHOIS > 第三方 WHOIS
  - 始终执行 WHOIS 多元查询，确保获取完整信息
  - 保留顶域到期时间（apexExpiryDate）用于显示
  - 排除不准确的提供商（彩虹聚合DNS、DnsMgr）

- **RDAP 服务器列表管理**
  - 集成 IANA 官方 RDAP 服务器列表
  - 从文件缓存迁移到数据库存储
  - 自动刷新 RDAP 服务器列表
  - 支持所有域名后缀的 RDAP 查询

- **DNS 解析模块**
  - 内置 DNS 解析功能
  - 使用 Node.js http/https 模块替代 fetch
  - 加密 DNS 优先（DoH/DoT），降级明文查询
  - 改进错误处理和详细日志

- **NS 监测架构重构**
  - 重新设计 NS 监测为账号级独立设置
  - 用户级独立邮箱通知
  - 限制通知渠道权限
  - 添加 DNS 污染检测功能
  - 双重查询结果展示（加密 DNS + 普通 DNS）
  - NS 记录自动获取（加密 DNS 优先）

### 🔧 架构优化

- **WHOIS 查询策略升级**
  - 重构为分层并行竞速策略
  - 三层并发架构：
    1. 批量处理层：asyncPool 控制并发度（默认 3）
    2. 模块并发层：顶域和子域模块独立并发执行
    3. 提供商竞速层：每个模块内多个提供商并行竞速
  - 子域支持平级查询（无视域名后缀匹配）
  - 第三方查询同时查询根域名和子域名

- **数据库架构优化**
  - 修复 MySQL 迁移 IF NOT EXISTS 语法不支持问题
  - 使用 SHOW COLUMNS 检查字段存在性，消除 ERROR 日志
  - 修复 conn.execute 错误处理
  - 添加详细的数据库迁移日志
  - 修复审计日志表名不一致问题
  - 修复 MySQL 迁移函数提前返回问题

- **安全增强**
  - 加强 API 令牌授权安全限制
  - 修复 API 令牌域名操作权限控制
  - 添加权限修改功能
  - 修复令牌更新时 start_time 空字符串导致 MySQL 错误
  - 防止顶域/子域查询商注册空 suffixes 数组

### 🐛 问题修复

- **NS 监测修复**
  - 修复 NS 监测前端多个问题
  - 修复更新 NS 监测配置接口调用错误
  - 修复仪表盘 NS 监测显示问题
  - 修复 DNS 污染检测误报问题

- **域名管理修复**
  - 修复域名同步和子域判断逻辑
  - 修复子域名使用顶域到期时间时 apexExpiryDate 未定义
  - 修复子域名到期时间显示问题
  - 修复其他页面使用 domainsApi.list 的类型错误
  - 域名列表添加分页功能

- **WHOIS/RDAP 修复**
  - 修复 RDAP 查询 fetch failed 错误
  - 修复 RDAP 查询 403 错误（DigitalPlat）
  - 修复 WHOIS 模块中重复变量声明
  - 添加 .today 域名支持并修复 rdap-box URL
  - 修复第三方 RDAP 查询商匹配逻辑

- **数据库修复**
  - 修复 MySQL 迁移时重复列错误处理
  - 修复 MySQL 迁移脚本存储过程兼容性问题
  - 修复 2FA 数据库表结构和查询逻辑
  - 修复普通用户无法更改邮件通知设置的问题

- **其他修复**
  - 修复 Teams.tsx 语法错误
  - 修复 MX 记录显示优先级
  - 修复网络信息服务代理配置
  - DNS 告警邮件改为纯文本格式
  - 优化 MySQL 迁移日志级别，避免误导性 ERROR 输出

### 📝 文档更新

- 更新 CHANGELOG.md 添加 1.2.0 版本变更日志
- 添加数据库禁忌事项备注（MySQL/PostgreSQL/SQLite）
- 更新多语言国际化文件
- 优化 WHOIS 服务日志和查询逻辑说明

---

## [1.2.0] - 2026-04-24

### ✨ 新增功能

- **NS 记录监控**
  - 监测域名的 NS 记录变更
  - 自动检测 NS 劫持和配置异常
  - 支持邮件和通知渠道告警
  - 支持手动和自动检查

- **网络连通性测试**
  - 测试与 Baidu、Google、Apple、Cloudflare 的连接状态
  - 支持代理模式下的连通性测试
  - 显示各服务的延迟数据

- **团队域名权限管理**
  - 支持为团队成员分配域名权限
  - 支持子域名级别的权限控制
  - 支持读取和编辑权限设置

- **审计日志增强**
  - 添加团队操作审计（创建/更新/删除团队）
  - 添加团队成员操作审计（添加/移除成员）
  - 添加域名权限操作审计
  - 添加 DNS 账号操作审计
  - 添加 WHOIS 更新审计

### 🔧 改进

- **CI/CD 优化**
  - Docker 构建支持并行多架构构建（ARM64/AMD64）
  - 优化构建流程，提高构建效率

- **代理配置优化**
  - 支持 SOCKS5 和 HTTP(S) 代理
  - 代理配置持久化存储
  - 网络信息服务支持代理访问

- **翻译完善**
  - 补全所有语言的 NS 监控相关翻译
  - 补全团队管理相关翻译
  - 补全网络信息相关翻译
  - 添加 Mesugaki 语言特殊表达

### 🐛 问题修复

- **团队管理修复**
  - 修复团队成员角色数据截断问题（添加 `admin` 角色支持）
  - 修复添加成员时 user_id 参数缺失问题
  - 修复域名权限 API 路径不匹配问题
  - 修复成员域名权限保存失败问题
  - 修复超管角色显示为 admin 的问题

- **用户管理修复**
  - 修复用户列表角色显示问题

- **数据库修复**
  - 添加 team_members 表 role 字段迁移脚本
  - 支持 MySQL/PostgreSQL/SQLite 的 ALTER TABLE 迁移

- **其他修复**
  - 修复令牌删除确认对话框（使用自定义悬浮窗口）
  - 修复审计日志操作类型翻译缺失问题
  - 修复 JSON 格式错误

---

## [1.1.4] - 2026-04-19

### 🐛 问题修复

- **Cloudflare 适配器修复**
  - 修复记录停用/启用时 `_cloud_paused` 后缀处理逻辑
  - 简化暂停状态检测，统一使用 `_cloud_paused` 后缀
  - 修复启用记录时 `_cloud` 后缀残留导致前端显示异常的问题

---

## [1.1.3] - 2026-04-18

### 🐛 问题修复

- **WHOIS 域名支持扩展**
  - 新增 `.top` 域名 WHOIS 支持
  - 新增 `.ci` (科特迪瓦)、`.cd` (刚果民主共和国) 等国别域名支持
  - 新增 `.today`、`.tokyo`、`.tools` 等新顶级域名支持
  - 新增欧洲、非洲、亚洲多个国家域名 WHOIS 服务器配置
  - 修复 WHOIS 服务器映射表中的重复键问题

- **WHOIS 日志增强**
  - 增强 WHOIS 查询日志记录，便于诊断域名到期时间获取失败问题
  - 添加详细的错误诊断信息，包括响应预览和日期相关行提取

### 🔧 改进

- **代码质量**
  - 修复 WHOIS_SERVERS 对象中的重复键定义
  - 优化日志级别设置，关键信息使用 info 级别

---

## [1.1.2] - 2026-04-18

### 🐛 问题修复

- **CaihongDns 适配器修复**
  - 修复 `zoneId` 参数支持（DnsHelper 传递的是 zoneId 而非 domainId）
  - 修复 MX 字段类型错误（`number | undefined` → `number`）
  - 修复 baseUrl 拼接逻辑（自动处理带 `/api` 后缀的 URL）
  - 修复 API 路径以匹配官方文档（`/domain`, `/record/data/{id}` 等）
  - 修复非 JSON 响应处理（如 HTML 错误页面）

- **DnsMgr 适配器修复**
  - 修复 baseUrl 拼接逻辑（与 CaihongDns 保持一致）

- **数据库初始化修复**
  - 修复跳过初始化时的数据库连接建立问题
  - 修复现有连接未断开导致的新连接失败问题
  - 添加 `disconnect()` 调用以清理连接管理器状态

### 🔧 改进

- **类型安全**
  - 改进 CaihongDns 响应类型定义（`code` 字段改为可选）
  - 统一错误处理逻辑

---

## [1.1.1] - 2026-04-17

### 🐛 问题修复

- **数据库系统重构**
  - 统一数据库连接系统到 `db/core/connection.ts`
  - 移除旧的 `db/database.ts` 直接调用
  - 修复 PostgreSQL 触发器语法错误 (`CREATE TRIGGER IF NOT EXISTS` 不支持)
  - 修复 MySQL/SQLite/PostgreSQL schema 兼容性问题

- **2FA 功能完善**
  - 修复 2FA 设置/启用/禁用 API 路由缺失问题
  - 添加前端安全页面 (`/security`)
  - 完善 2FA 启用/禁用流程
  - 添加禁用 2FA 的确认流程

### 🔧 新增工具

- **CLI 管理工具** (`npm run cli`)
  - `disable-2fa` - 禁用指定用户的 2FA
  - `reset-db-config` - 重置数据库连接配置
  - `list-users` - 列出所有用户
  - `reset-password` - 重置用户密码

### 📝 文档更新

- 更新 API 文档，添加 2FA 相关接口
- 添加 CLI 工具使用说明

---

## [1.1.0] - 2026-04-16

### ✨ 新增功能

- **API Token 认证系统 (SOK)**
  - 支持创建和管理 API Token
  - Token 权限继承创建者用户权限
  - 支持域名级别的访问控制
  - 支持设置生效时间和过期时间
  - 完整的 Python/Node.js/cURL 示例代码

- **域名到期提醒**
  - WHOIS 自动查询域名到期时间
  - 每小时自动刷新 WHOIS 信息
  - 可配置到期前通知阈值
  - 支持邮件/Webhook 通知
  - 使用原生 Node.js 实现，兼容 pkg 打包

- **Cloudflare Tunnels 管理**
  - 在侧边栏显示 Tunnels 入口
  - 支持添加、编辑、删除 Tunnel 配置
  - 支持查看 Tunnel 状态和凭证

- **自定义背景图**
  - 支持设置登录页自定义背景图
  - 支持任意图片 URL
  - 支持 jpg/png/gif/webp 格式

- **全局 2FA 强制**
  - 管理员可强制所有用户启用 2FA
  - 支持按用户强制启用 2FA
  - 安全策略配置面板

### 🔧 架构改进

- **数据库架构优化**
  - 新增 MySQL/PostgreSQL/SQLite 独立 schema 文件
  - 自动字段迁移机制
  - 修复 `key`/`value` 保留关键字问题

- **业务适配器层完善**
  - 所有数据库操作通过业务适配器层
  - SQL 语句集中管理
  - 类型安全的 TypeScript 支持

### 🐛 问题修复

- 修复 i18n 多语言翻译完整性问题
  - 补全 ja/ko/fr/de/es/pt/ru/ar 语言文件
  - 补全 zh-CN-Mesugaki 特殊语言文件
- 修复数据库初始化时字段缺失问题
- 修复 MySQL 保留关键字冲突
- 修复 WHOIS 查询失败时的错误处理

### 📝 文档更新

- 新增完整的 API 参考文档
- 新增 API Token 使用指南
- 新增第三方对接示例 (Python/Node.js/cURL)
- 优化文档展示样式 (Docsify)

---

## [1.0.0] - 2024-12-20

### 🎉 初始版本发布

- **DNS 服务商支持**
  - 阿里云 DNS
  - 腾讯云 DNSPod
  - 华为云 DNS
  - Cloudflare
  - GoDaddy
  - 等 18+ 服务商

- **核心功能**
  - 多 DNS 账号管理
  - 域名管理
  - DNS 解析记录管理
  - 团队权限管理
  - 审计日志

- **安全特性**
  - JWT 认证
  - 双因素认证 (2FA/TOTP)
  - Passkeys 支持
  - OAuth2/OIDC 登录
  - RBAC 权限控制

- **系统特性**
  - 多数据库支持 (SQLite/MySQL/PostgreSQL)
  - 多语言支持 (10+ 语言)
  - 响应式 Web UI
  - 邮件通知 (SMTP)
  - Webhook/Telegram/DingTalk 通知

---

## 版本说明

版本号格式: `主版本号.次版本号.修订号`

- **主版本号**: 重大架构变更或不兼容更新
- **次版本号**: 新功能添加，向下兼容
- **修订号**: 问题修复，向下兼容
