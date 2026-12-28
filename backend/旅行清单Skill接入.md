# 旅行清单 Skill 1.0 接入

在 backend 中执行 npm ci 和 npm run build，加载 dist/demo.js 导出的 createPackingRouter。无第三方 Skill 运行时、在线知识检索或向量库。Node.js 22+，现有依赖 Ajv 8。业务服务使用 TypeScript 入口，SKILL.md 供人工审阅或兼容 Skill 客户端读取。

```ts
import { createPackingRouter } from "./src/demo"
const dispatch = createPackingRouter({
  G: { readConfirmedTrip, getWeather, stillAuthorized, complete },
  C: { readChecklist, getWeather, stillAuthorized, complete }
})
const { response, trace } = await dispatch(request)
```

以上标识符由宿主服务提供。请求含服务端认证的 actor、tripId、request_id、revision、now、timezone。action=generate 或 check。需求理解 P 沿用原流程。只把 response 发给用户。trace 含模型原文和命中规则编号，只在授权的评测环境保留，不能直接公开。

- readConfirmedTrip 先验证身份和版本，返回已确认行程与 revision。地点模糊时拒绝生成。getWeather 仅使用可信地点和覆盖行程的预报，日期未知不查。
- readChecklist 按当前成员权限返回 Facts。profiles 由可信数据提供，缺少用途、规格或使用组则不补报重复。排除记录严格按原成员和条件匹配。
- complete(model, system, user) 由宿主接入已授权的 DeepSeek 服务，返回最终原文字符串。不得将 API Key 放入用户上下文。stillAuthorized 必须重查版本和权限。详见 src/demo.ts 和 src/checks/route.ts。
- references/rules.json 是唯一运行时知识卡来源，按命中注入系统提示词，不修改请求体。规则检索依据关键词，否定、混合条件和冷门装备仍可能漏判。先核对授权输入，场景标签本身不能证明用户必须携带某件物品。
- Demo 默认启用 1.0。历史 C-r2 专用脚本显式使用 frozen-r2，避免混用实验结果。比较新版时须另建结果目录并记录 trace.skill 和 trace.retrieved。
- 本次只做静态检查与编译。此包不含账户、凭证、运行记录、数据库、HTTP 服务及外部供应商适配器。
