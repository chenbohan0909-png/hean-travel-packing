# 赫安行囊 · 第一阶段后端 V1.2

依据飞书 [16 数据库设计](https://tcnyhs6n65cc.feishu.cn/wiki/Tkakw46S7ia2nCkxY5FcX9RinOk)、[17 API 设计](https://tcnyhs6n65cc.feishu.cn/wiki/F9iewrpCaitJA0kmxWycfSSpnvf)、[18 工程规范](https://tcnyhs6n65cc.feishu.cn/wiki/HWbWw78kvimdFSkfIXvcUWaHnfc)。单个 Fastify 服务，PostgreSQL 负责持久化、幂等、版本、操作队列和审计。客户端使用 /v1，模型契约为 v1.3。Demo 以 App 为主端，微信作为邀请接入口。现有接口包括游客会话、邀请预览和本人昵称修改。全部 31 个接口见 [OpenAPI](openapi/manual.json)。

## 本地验证

Node.js 22 或兼容版本，开发验证用 Node.js 26。以下命令在 backend 执行。

```sh
npm ci
npm run typecheck
npm test
npm run openapi
npm run smoke
```

测试自动构建，使用独立的临时 PostgreSQL、模拟登录、固定 JSON 和 HTTP 替身。不读取业务库连接，不使用真实微信、天气或模型。集成测试覆盖并发与持久化，未评估模型回答质量。OpenAPI 从路由和响应声明生成并校验，构建、启动和测试均不启动模型复测。

npm run smoke 单独启动临时 PostgreSQL 和编译后的服务进程。脚本连续执行两次迁移，让两位独立游客通过 HTTP 修改目的地并操作同一旅行，在最后一次装包前重启服务，并核对退出重入、解散、注销、事件数量及零模型调用。运行结束自动清理临时库。脚本不继承外部服务凭证及业务数据库连接。

## 启动开发服务

准备独立的空 PostgreSQL 库 travel_dev。将 .env.example 复制为 .env，按本机账号修改 DATABASE_URL。用下列第一条命令生成随机值，填入 TOKEN_KEY，保存在本地，跨重启保持不变。示例使用 Node 原生环境文件加载。

```sh
node -p "require('node:crypto').randomBytes(32).toString('hex')"
npm run build
node --env-file=.env dist/server.js --migrate
node --env-file=.env dist/server.js
```

已经通过 shell 注入配置时也可以用 npm run migrate 和 npm start。监听 127.0.0.1:3000。没有模型配置仍能完成手动流程。

### Demo 游客会话

首次使用时调用 `POST /v1/sessions/guest`，请求体为 `{}` 或仅含 `display_name`。不需要微信授权、会话令牌或幂等键。服务端为每次请求创建独立的游客身份，返回 `user`、`session_token` 和 `expires_at`。游客可以使用相同昵称，不能通过昵称取回其他人的行程。每位游客应保存并复用自己的令牌，重启服务不会清除会话。令牌丢失、过期或注销后，当前版本无法找回游客身份。正式 App 登录和账号互通暂缓。

示例配置使用 `DEMO_GUEST=true`。未配置时仅在 `NODE_ENV=development` 且关闭外部调用的环境默认启用。显式设为 false 可关闭入口，关闭时返回 503。保留的 `LOCAL_LOGIN=true` 仅供离线开发通过 code 模拟微信授权，两者独立。不要将本地模拟授权服务代理至公网。

```sh
curl -s http://127.0.0.1:3000/v1/sessions/guest \
  -H 'Content-Type: application/json' -d '{"display_name":"小李"}'
```

## 客户端接入

获取会话后携带 `Authorization: Bearer <session_token>`。业务写请求附 Idempotency-Key，按用户、操作和资源隔离。同一意图重发沿用原键，变更意图换新键。可传非敏感 X-Request-Id 关联日志，日志仅保留其 SHA-256 摘要，响应 request_id 由服务端生成。默认按 IP 每分钟 120 次。会话默认 168 小时，邀请默认 24 小时，未设次数上限时仍受计划名额限制。解散凭证 5 分钟，分享提案 24 小时。这些是开发默认值。

1. 演示协作时分别创建两个游客会话。POST /v1/drafts 手填下方请求，或传 text 和 timezone 调用 P。地点缺失单独提示一次，已问或跳过后不再追加个性化问题。支持 ISO 日期、今天、明天、后天及周几等常见表达，含糊日期由界面补全。修订草稿带 expected_revision。草稿正在解析时确认旅行会返回 409 DRAFT_PROCESSING。P 失败可用 error.draft_id 继续手填。
2. 第 02 屏用 `POST /v1/trips` 提交 `generate=true` 生成私人清单草稿。第 03 屏确认时再次调用该接口，提交所选物品并使用新的幂等键。正式创建成功后才可以邀请。生成不可用时保留草稿和手动入口。邀请使用 POST /v1/trips/{id}/invites，加入使用 POST /v1/invites/join，凭证放请求体并传 confirm=true。撤销用 If-Match。
3. 通过 checklist 获取 ETag 和 revision。changes 原子提交 operations。共同物品使用 claim 认领、release 撤销，bring_self 单独计入本人。set_state 的 last 仍未完成。设置 audience_member_ids 可限制个人项的受众，必须包含本人和当前在队成员。重入需要重新授权。可选共用行用 selected_by_me 表示本人是否选择，取消本人选择会保留队友选择和已有认领。
4. 转共用前双方分别 confirm 并用 set_profile 填写本人 use、spec、usage_group 和 willing 意愿。当前只接受同一规范名或已知同义物、同单位且用途规格使用组一致的两份 planned 个人责任。提案不代替投票。双方 accept 后原子转换，认领可为 0。其他成员和其他行不受影响。
5. 退出前管理人先转让。退出释放认领，不修改计划人数。解散和单人删除均先创建 closure-intents，再用原版本、确认凭证和 confirm=true 提交 dissolve。已删除旅行禁止正常读取。
6. G/C 接单后通常返回 202 和 poll_url。GET /v1/operations/{op_id} 查询结果，POST 末尾 /cancel 取消。任务只允许本人当前周期查看。初次生成从 result_ref.items 读取候选物品。正式创建后再生成或检查时使用 result_ref.url 或 run_id。检查不会改变清单版本。已有清单生成需 preview_only=true。并发清单编辑触发差异预览，仅提交勾选的 additions，遇到 PREVIEW_CONFLICT 重新 GET 同一预览。
7. 逐条建议提交 decisions。accept 接受新增物品，数量建议对应本人补认领。modify 传 changes 修改名称、单位、范围或数量，数量补认领仅可改 target_qty。ignore 和 substitute 按当前条件生效，后者提供本人已确认携带或已有团队认领的 substitute_item_id。重复物品只能核对，不能通过采纳强制合并。提交旧版本时服务端单独复核该条依赖。其他写入遇到 409 先刷新再确认。

```json
{"timezone":"Asia/Shanghai","trip":{"city":"杭州","start_date":"2027-01-01","end_date":"2027-01-02","planned_people":2,"activities":["温泉"]}}
```

## 雾蓝珍珠白设计稿接入

### 第 02 屏 · 确认行程时显示天气

`POST /v1/drafts` 和 `PATCH /v1/drafts/{id}` 支持手填和一句话解析。城市、起止日期齐全时按草稿中的地点和时区查询天气。草稿修订可同时修改顶层 `timezone`。外部天气调用不占用数据库事务。天气未获取仍可继续生成和手动编辑。

| weather.status | 展示方式 |
| --- | --- |
| not_requested | 地点或日期缺失，先补充信息 |
| forecast | 展示实际返回的预报和来源 |
| sample | `weather_note` 明示为样例 |
| unavailable | 未获取到天气，先按行程和人数准备。 |

同一草稿、地点、日期和时区的预报与样例可复用 15 分钟，未获取结果最多复用 1 分钟。修改地点、日期或时区时按新条件查询。重放同一幂等请求返回原回执，显示时注意 `weather_expires_at`。

### 第 03 屏 · 先生成草稿，确认后创建清单

**接口行为变更**　首次 `POST /v1/trips` 传 `generate=true` 时，只返回草稿生成任务。未确认的行程不进入旅行列表，无法创建邀请。以下两步使用不同的幂等键。编号使用上一步的真实返回值。

1. 从第 02 屏生成清单草稿。

```json
{"draft_id":"f01c3193-06a7-453d-803b-818ba518fc38","expected_revision":0,"mode":"group","generate":true}
```

202 时按 `poll_url` 查询任务，成功后在 `result_ref` 读取 `preview_id`、`expires_at` 和 `items`。每项包含 `candidate_id`、`scope`、`quantity`、`priority`、`selected`、`reason` 等字段。清单草稿仅创建者可见。改行程时先修订原草稿，再按新版本生成。旧预览、过期预览和其他用户的预览都不能提交。无生成服务时返回 200 和 `generation_error`，不创建空行程。此时或任务失败后，可用手动添加继续。

2. 点击“确认并创建清单”后，再向 `POST /v1/trips` 提交确认内容。

```json
{
  "draft_id":"f01c3193-06a7-453d-803b-818ba518fc38",
  "expected_revision":0,
  "mode":"group",
  "preview_id":"976411d1-d147-448e-b3e9-8c221c9ad406",
  "selections":[{"candidate_id":"9dc3e116-6622-4124-8148-1beb4a187a30","quantity":2}],
  "additions":[{"name":"眼镜","scope":"personal","quantity":1,"unit":"副","only_me":true}]
}
```

只提交选中行。省略数量沿用原建议，名称、单位和理由由服务端读取。可用 `additions` 手动补录，`only_me` 仅适用于个人项。选中项和新增项合计最多 100 条。手动创建时省略 `preview_id` 和 `selections`，直接传 `additions`。保留原有主动创建空行程的入口。

201 表示行程、成员、物品和创建者的携带计划在同一事务中保存。创建者选中的个人物品为待装包，加入的同行人独立选择。共用数量为全队目标，不自动认领。重复提交使用确认时的原幂等键。

### 第 09 屏 · 更换目的地

管理人调用 `PATCH /v1/trips/{id}`，带 `expected_revision`。可改 `city`、`place_id`、`timezone`。换城市未传地点编号时会清空旧编号，也可显式传 null。省略时区时沿用原值，跨时区出行请一起提交 IANA 时区。同行人仍只能追加活动。

```json
{"expected_revision":6,"city":"苏州","timezone":"Asia/Shanghai"}
```

改动地点后，返回的 `changes` 包含实际保存的三个地点字段。旧天气、检查缓存、待处理建议和待应用预览失效，排队或运行中的旧任务取消。原有清单、责任及打包记录保留。下次生成或检查按新地点获取天气，修改本身不发起外部请求。

### 第 11 屏 · 仅本人采纳

使用当前清单的 `me.member_id`。直接采纳与修改后采纳都提交到 `POST /v1/trips/{id}/suggestions/{sid}/decisions`。下列两例分别演示原样加入和改量后加入。

```json
{"expected_revision":8,"action":"accept","audience_member_ids":["f01c3193-06a7-453d-803b-818ba518fc38"]}
```

```json
{"expected_revision":8,"action":"modify","changes":{"scope":"personal","target_qty":2,"audience_member_ids":["f01c3193-06a7-453d-803b-818ba518fc38"]}}
```

受众只能用于新增个人项，必须含本人，且所有成员均在队、无重复。省略受众时仍面向所有成员。仅本人采纳不会给同行人增加个人待办或下发物品内容。全队汇总照常统计。新增物品、成员范围和采纳决定在同一事务中提交。

### 第 06、10、12 屏 · 重检与重复物品

- `POST /v1/trips/{id}/checks` 发起新任务后，读取任务的 `result_ref.new_suggestion_ids`。仅提醒本轮新增且有效的问题。同一 `run_id` 只提醒一次。直接复用成功结果时，响应中 `reused=true` 且 `new_suggestion_ids=[]`。
- `GET /v1/trips/{id}/checks/{run_id}` 的 `suggestions` 为该轮新增记录，处理前检查 `valid`。`pending_suggestions` 是本轮再次发现、仍然有效的旧待办，沿用原 `suggestion_id` 和决策接口。重检不会给它们分配新编号。
- 忽略、替代和待办按行程、本人和本次入队周期区分。判断相关条件时参考所引物品、活动、限制和天气等依据。新增一条无关的行李要求不会重复提醒自备泳衣。改名后采纳也能关联实际物品，删除后同一缺失可再次提示。
- 同名和已知别名按规范名配对。不同成员均确认携带、愿共用且单位一致时，程序可独立提示核对。资料不足时 `needs_profile=true`，由各成员对 `refs` 中的本人份额提交 `set_profile`。用途、规格或适用人群冲突时不提示共用。只有资料齐全且一致才能发起提案，双方分别投票同意后转换。

### 第 16 屏 · 定位共用物品数量缺口

`GET /v1/trips/{id}/checklist`、`POST /v1/trips/{id}/changes` 和 `GET /v1/trips/{id}/checks/{run_id}` 都返回当前完整的 `quantity_gaps` 数组。按 `item_id` 定位原行，使用 `title` 和 `reason` 展示卡片。结构化字段含目标、有效认领、差额、单位以及认领人的编号、昵称和数量。自带份额不抵共用目标。补齐后卡片消失，撤销认领时重新出现。

检查成功时，后端会根据清单生成每个缺口的 `quantity` 建议，包括无人认领的行。相同缺口只生成一条建议。按 `item_ids[0]` 与卡片关联，避免重复展示。忽略建议不改变实际缺口。检查不可用时，清单接口仍提供完整缺口。

### 成员昵称

首次调用 `POST /v1/sessions/wechat` 可以传 `display_name` 作为账号初始昵称，省略时自动分配“旅行者”加编号。后续登录不会覆盖已保存的名字。创建旅行和确认加入时也可传 `display_name`，只对这一趟旅行生效。未指定时从账号昵称初始化，重名自动加序号。已在队的用户重复加入不会改名。退出后重入时重新指定或沿用账号默认值。

`PATCH /v1/trips/{id}/members/me` 用于修改本人昵称，带会话、幂等键及下列请求体。昵称规范化并去掉首尾空白后长度为 1 至 24，不允许控制字符。同一旅行在队成员显式重名返回 409 DISPLAY_NAME_TAKEN。名字实际改变后清单版本加一，成员列表和本人信息都返回 display_name。成员关联仍使用 member_id。

```json
{"expected_revision":3,"display_name":"小王"}
```

### 确认加入前预览

登录后调用 `POST /v1/invites/preview`，只传 `{"token":"邀请凭证"}`。这是只读查询，无需幂等键。每次都校验当前状态，不消耗名额、邀请次数或版本。摘要包含城市、日期、时区、计划与在队人数、管理人和邀请人昵称、有效期、本人是否已加入。邀请人已离队时 inviter_display_name 为空。不返回其他成员详情、清单、行程活动和限制。确认加入时仍需使用 join 接口重新校验。邀请失效返回 410，未入队且已满员返回 409。

### 推荐理由和数量进度

直接生成和应用生成预览均会保存每项的 `reason`。从任务返回的 result_ref.url 获取清单，同行人加入或刷新后仍可见。手动物品和历史上未保存理由的行返回 null。编辑数量保留理由，改变名称或单位清空旧理由。检查建议的证据保留在有权限访问的检查结果中。

清单、旅行列表和批量修改的 `progress` 使用同一套统计。每份有效个人责任、本人共用认领和自带各计 1 项。已装包、已随身计为完成。待确认、待装包和出门前收仍在分母内。未选和明确拒绝均不计数。全队汇总包含成员专属责任，不向其他成员下发其物品内容。

| 字段 | 含义 |
| --- | --- |
| personal_packed / personal_total | 本人已装好与总责任数，如 5/6 |
| personal_remaining / personal_last | 本人剩余数及其中的出门前收数量 |
| team_packed / team_total | 全队已装好与总待办规模。每个尚有缺口的共用行另计 1 项 |
| team_remaining / unclaimed_items | 未完成份额与缺口行合计，后者单列缺口行数。具体欠量看每行的 gap_qty 和 unit |
| waiting_members | 待加入人数，计划人数未定时为空，不计入物品数 |
| personal_complete / team_complete | 完成状态以这两个字段为准。只有未选项、空清单、人数未齐等情形不能仅凭剩余数为零显示全队收齐 |

### 错误和重试

400 INVALID_INPUT 的 error.fields 提供字段路径，例如 `trip.end_date`、`operations.1.item_id`。表单日期倒置时同时标记起止日期。本人退出后可用同一幂等键及原参数重试，仅返回当次释放数量和原版本。重入或旅行删除后不能重放旧退出回执。

普通幂等记录保留 30 天。请求到达时检查过期，后台每轮最多清理 100 条。排队中、运行中及结果未知的关联记录不清理。过期后再次使用同一个键按新请求校验，仍须通过版本与权限检查。禁止自动重发结果未知的收费请求。

## 外部服务与费用

- 外部调用默认关闭。真实联调需关闭 LOCAL_LOGIN，独立配置 ALLOW_EXTERNAL。微信身份适配器需要 WECHAT_APP_ID 和 WECHAT_SECRET。只能使用当前应用的凭据。
- FREE_WEATHER 控制 [Open-Meteo 地点检索](https://open-meteo.com/en/docs/geocoding-api)和[天气预报](https://open-meteo.com/en/docs)。需先核实使用场景及免费额度。以目的地当地时区为准，获取当前气温及完整行程内每天的最低温度、最高温度和最大降水概率。优先按 place_id 匹配，未提供时优先选唯一同名行政城市。无法消除歧义、超出从当地今天起 16 天的预报范围、限流或请求失败时均降级为 unavailable。预报有效期为 15 分钟。
- 模型另需 ALLOW_PAID、MODEL_ENDPOINT、MODEL_API_KEY、BUDGET_BATCH 和正整数 BUDGET_MAX_CALLS。端点为兼容 [Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion) 的完整 HTTPS URL。沿用项目模型标识 deepseek-v4.1-flash-1214。本机在线联调已通过 AIHubMix 验证此标识。每批操作单独确认预算，调用上限按请求次数计算，不能作为金额保证。缺少任一条件不会发送。分发前在数据库原子占用一次额度，失败和取消不自动归还。
- Worker 在数据库事务外调用工具，每个任务最多一次模型请求。C 只发送匿名行号、成员号和正数份额，对应差额由程序计算。缺口、查重异常终止检查。知识检索异常回退基础提示并标记降级。降级结果不作为成功缓存。无降级的相同检查最多复用 5 分钟。
- 任务期限暂设 3 分钟，租约最长 110 秒。进程重启仅重领可确定未发出的任务。已发出而结果未知的任务进入 uncertain，需先核实供应商记录，不自动重发。日志仅记录请求关联、路由、状态与耗时。ai_runs 保存版本、命中、耗时、用量和失败阶段，队列终态清除输入，不持久化模型原答。

## 升级与验收

001 为原有手动流程。002 增加受众、资料、提案和投票。003 增加队列、天气、运行、建议、决策、预览与复用。004 增加来源和天气失效约束。005 在提交时校验管理人与成员关系。006 按成员和入队周期记录共用可选项，按最近一次行程调整使旧预览失效。启动时会检查迁移是否齐全。按文件名依次迁移，校验历史摘要。先备份已有库，在独立库验证后执行。失败整批回滚，已提交的变更追加前向修复，必要时恢复备份。回退应用时先停止任务领取，保留不确定任务以便核对。

[007 迁移](db/migrations/007_checklist_and_members.sql) 补齐昵称、推荐理由字段和幂等清理索引。按当期选择与有效责任重算共用可选项。转共用后保留原有其他责任，不再给新成员复制来源份额。修复历史残留行时每趟受影响的旅行只增加一次版本，保留原事件和拒绝历史。上线前先备份数据库并暂停旧服务，构建后执行 npm run migrate 再启动。旧客户端升级后首次读取清单应获取完整快照。

[008 迁移](db/migrations/008_recheck.sql) 关联多轮检查和原建议，记录采纳后新增的物品。已有数据库升级前先备份，停止旧服务后运行迁移，再启动新服务。历史决定和清单不会被删除。

[009 迁移](db/migrations/009_draft_generation.sql) 允许初次生成任务与天气快照直接关联私人草稿。升级时执行前向迁移，不会将旧版已经发布的旅行改回草稿。

- [第 02、03、16 屏双游客 HTTP 验证](tests/design-flow.mjs) 覆盖天气、预览权限和过期、并发确认、数量定位和补齐。
- [游客与四项设计稿回归](tests/demo.mjs) 覆盖换城及迟到结果、仅本人采纳、重检、同名复核及双方投票。
- [设计稿与六项问题回归](tests/readiness.mjs) 覆盖昵称、预览、转共用、成员重入、进度、错误字段和幂等过期。
- [V1.2 边界回归](tests/audit.mjs) 和 [独立进程 HTTP 验收](scripts/smoke.mjs) 覆盖权限复核、数据完整性、版本冲突和重启恢复。
- [手动协作](tests/manual.mjs) 覆盖两人抢最后一瓶、批量回滚、邀请、退出与解散。
- [协作和任务](tests/phase.mjs) 覆盖澄清、双方投票、重入、并发预览、结果复用、逐条决策、租约过期与取消。
- [同义物复核](tests/concurrency.mjs) 覆盖匿名引用、条件变化和精确忽略。
- [异常和成本](tests/limits.mjs) 覆盖适配器替身、降级、限流、跨旅行隔离、超时和批次上限。

本轮未部署公网服务或迁移真实业务库。上线前还需确认域名与 HTTPS、真实凭据与额度、备份及数据保留期限，完成微信和客户端真机联调。模型复测独立安排。
