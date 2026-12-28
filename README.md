# 赫安行囊

**[在线体验赫安行囊 ↗](https://hean-travel-packing.vercel.app/)**　·　[下载源码 ZIP](https://github.com/chenbohan0909-png/hean-travel-packing/archive/refs/heads/main.zip)

用一句话描述行程，结合目的地天气生成打包清单。和朋友出行时，可以分担共用物品、分栏查看彼此的公开清单，也可以把个人物品设为私密。

手机和电脑都能打开同一个体验链接，无需安装。试着输入「下周六和小王去杭州两天，酒店有泳池」，确认日期后生成清单，再通过「分享邀请链接」让同行人加入。**一起编辑同一份清单时，请分享行程邀请链接。** 首页链接只会打开应用。

> 在线体验共用有限的 AI 调用额度。请用虚构行程试用，避免输入证件号码等敏感信息。下载源码不会获得线上数据库、用户数据或模型密钥。

| 你想做什么 | 从哪里开始 |
| --- | --- |
| 在浏览器里直接用 | [打开线上版](https://hean-travel-packing.vercel.app/) |
| 在本机跑通界面和协作，不申请密钥 | 第 1 步 → 方案 A |
| 用自己的数据库保存行程，接入真实 AI 和天气 | 第 1 步 → 方案 B |
| 部署自己的公网版本 | 先完成方案 B 的数据库和 AI 准备，再看方案 C |

## 第 1 步 · 下载项目并安装依赖

安装 [Node.js](https://nodejs.org/) 和随附的 npm。本项目使用 Node.js 26 验证。打开终端检查版本。

```sh
node -v
npm -v
```

已安装 Git 的用户建议先轻量下载，跳过体积较大的设计稿。运行前后端只需要下面这些目录。

```sh
git clone --depth 1 --filter=blob:none --sparse https://github.com/chenbohan0909-png/hean-travel-packing.git
cd hean-travel-packing
git sparse-checkout set frontend backend
```

要运行完整测试、查看设计稿或部署 Vercel，请先在轻量副本根目录运行 `git sparse-checkout disable`，补齐包括 `api/` 在内的全部文件。

使用 ZIP 的用户请先解压，再在解压后的项目文件夹中打开终端。看到 `frontend` 和 `backend` 两个目录，就说明位置正确。以下命令均从这个**项目根目录**开始，除非步骤中另有说明。

```sh
npm --prefix backend ci
npm --prefix frontend ci
```

## 方案 A · 快速演示

```sh
npm --prefix frontend run demo:offline
```

1. 等待终端打印 `Local` 地址，复制完整地址到浏览器。每次启动的端口可能不同。
2. 手动填写目的地、起止日期和人数，创建一份清单。要体验协作，请选 2 人，用另一个浏览器或无痕窗口打开邀请链接。
3. 保持终端运行。体验结束按 Ctrl+C 停止服务。

此模式自动启动临时 PostgreSQL，使用本地规则生成示例结果，不调用付费模型或实时天气。**正常退出后，临时行程会被清除。** 要长期保存数据，请使用方案 B。

## 方案 B · 独立运行，使用自己的数据库和 AI

### 1. 创建 PostgreSQL 数据库

以下任选一种。请使用独立空库，首次迁移会创建业务表、函数和触发器。

- **Neon 云数据库**：登录 [Neon 控制台](https://console.neon.tech/)，创建项目，选择离后端较近的区域。在项目中点击 **Connect**，选择数据库和拥有建表权限的角色。先复制关闭连接池的直连地址供迁移使用，保留连接串中的 SSL 参数。迁移完成后，运行服务可以换成同一数据库的池化地址，主机名一般含 `-pooler`。
- **本机 PostgreSQL**：安装并启动 [PostgreSQL](https://www.postgresql.org/download/)，用有建库权限的账号运行 `createdb travel_dev`，或在数据库管理工具里创建 `travel_dev`。连接串格式为 `postgresql://用户名:密码@127.0.0.1:5432/travel_dev`。密码中的特殊字符需要做 URL 编码。

### 2. 创建后端配置文件

复制 [backend/.env.example](backend/.env.example) 为同目录的 `backend/.env`。以下命令在文件已存在时会停止，避免覆盖原配置。

```sh
node -e "const fs=require('node:fs');fs.copyFileSync('backend/.env.example','backend/.env',fs.constants.COPYFILE_EXCL)"
node -p "require('node:crypto').randomBytes(32).toString('hex')"
```

第二条命令会输出随机密钥。用编辑器打开 `backend/.env`，把数据库连接串和随机密钥分别填入对应字段，保留其他默认值。

```dotenv
DATABASE_URL="替换为上一步复制的 PostgreSQL 连接串"
TOKEN_KEY="替换为刚生成的随机密钥"
NODE_ENV=development
PORT=3000
DEMO_GUEST=true
LOCAL_LOGIN=false
```

同一个环境重启时请沿用原来的 `TOKEN_KEY`。不要把真实配置提交到 GitHub、写进前端代码或放进 `VITE_` 变量。

### 3. 开启真实 AI 和实时天气

1. 在 [AIHubMix](https://aihubmix.com/) 创建自己的 API Key，确认账户有可用额度，并能调用项目使用的模型 `deepseek-v4.1-flash-1214`。模型标识见 [后端路由](backend/src/checks/route.ts)。
2. 在同一份 `backend/.env` 中修改以下字段。带 `#` 的配置要去掉行首注释，每个字段只保留一行。

```dotenv
ALLOW_EXTERNAL=true
FREE_WEATHER=true
ALLOW_PAID=true
MODEL_ENDPOINT=https://aihubmix.com/v1/chat/completions
MODEL_API_KEY="替换为自己的 API Key"
MODEL_TIMEOUT_MS=85000
BUDGET_BATCH=local-trial-1
BUDGET_MAX_CALLS=24
```

3. 保存文件。真实 AI 会将相关行程、清单信息发送给模型服务，天气查询使用 [Open-Meteo](https://open-meteo.com/)。只需要天气和手动清单时，设置 `ALLOW_PAID=false` 并留空 `MODEL_API_KEY`。

**预算如何计算？** 示例将同一批次限制为 24 次模型请求，由所有访客共用。整理行程、生成清单和检查遗漏可分别消耗次数。数据库会记录用量，服务重启不会清零。更换批次会开启新的计数，实际费用按服务商计费规则计算。

### 4. 编译后端并初始化数据库

在终端一执行，以下命令会进入 `backend` 目录。

```sh
cd backend
npm run build
node --env-file=.env dist/server.js --migrate
```

看到 `数据库迁移完成` 后，终端会回到命令提示符。连接中断时可用同一条命令重试。对 Neon 地址，启动脚本会把 `sslmode=require` 按 `verify-full` 处理，验证证书和主机名。使用 Neon 时，现在可以将 `.env` 的 `DATABASE_URL` 换成同一分支、数据库和角色的池化地址。继续在终端一执行以下命令并保持运行。

```sh
node --env-file=.env dist/server.js
```

看到 `后端已启动` 后，检查 AI 和天气是否显示「已配置」。这只说明配置已加载，实际调用还要按第 6 步验证。

### 5. 启动前端

新开终端二，在**项目根目录**执行以下命令。

```sh
npm --prefix frontend run dev
```

打开终端打印的 `Local` 地址，通常是 [http://localhost:5173](http://localhost:5173)。前端默认把 `/v1` 请求转发给 `http://127.0.0.1:3000`。修改过后端端口时，需要同步设置前端启动环境变量 `API_TARGET`。

如果打开的是旧项目，停止刚启动的前端，改用 `npm --prefix frontend run dev -- --port 5177 --strictPort`，再访问终端显示的新地址。

### 6. 验证配置

- **数据库**：创建行程，刷新后从「我的行程」重新进入。用同一浏览器重启服务后再次查看，确认数据仍在。
- **AI 和天气**：输入「明天去杭州两天，两个人」，点「AI 整理行囊」，确认日期和天气，再点「生成清单」。创建清单后补充游泳活动，点「AI 检查」查看结果。
- **协作与隐私**：用另一个浏览器打开双人行程的邀请链接。分别装包，切换到「分栏」查看进度。把某件个人物品转为私密，确认同行人的公开清单不再展示你的这条记录。

#### 可选 · 用 Chrome 自动验证双人流程

仅在自己的测试库和测试密钥上执行。保持前后端运行，安装 Google Chrome，在第三个终端从项目根目录执行。把端口换成上一步实际显示的端口。

```sh
cd frontend
node live-flow.mjs --live --port=5173
```

脚本会创建两个访客和测试行程，调用真实 AI（可能计费），检查天气、邀请、装包和刷新后的状态。跨区域连接可能需要数分钟。天气暂时不可用时脚本会等约一分钟再试一次。最终应看到「联调成功」，截图保存在 `frontend/previews/live/`，请勿公开含邀请信息的截图。

如果想核对真实调用，可在自己的测试库中运行下面两条只读 SQL。第一条按任务类型统计状态，`P`、`G`、`C` 分别对应行程解析、清单生成和清单检查，三类都应出现 `succeeded`。第二条查看调用预算使用量。对照运行前后的变化和模型平台的调用记录排查，重试会影响次数。

```sql
SELECT module, status, COUNT(*) FROM operations GROUP BY module, status;
SELECT used FROM provider_budget;
```

## 方案 C · 部署到自己的 Vercel 和 Neon

1. 将仓库 Fork 到自己的 GitHub 账号，准备独立的 Neon 项目。建议先按方案 B 完成数据库迁移。
2. 在 [Vercel](https://vercel.com/) 创建项目并导入你的仓库。根目录选仓库根目录，框架选 **Other**，使用仓库的 [vercel.json](vercel.json) 安装和构建配置。
3. 在项目的 **Settings → Environment Variables** 中为 Production 添加以下三个服务端变量。粘贴实际值时无需添加引号。

| 变量 | 值 |
| --- | --- |
| `DATABASE_URL` | Neon 的池化连接串，保留 SSL 参数 |
| `TOKEN_KEY` | 为生产环境单独生成的随机密钥 |
| `MODEL_API_KEY` | 自己的 AIHubMix API Key |

4. 部署到 Production。若先部署后添加变量，需要重新部署。打开分配的 HTTPS 域名，在未登录 Vercel 的浏览器中按方案 B 第 6 步验收。
5. 发布给他人前检查调用预算。[云端入口](api/index.js) 当前固定使用 AIHubMix、批次 `hean-public-1` 和上限 24 次。要修改云端额度，请调整该文件并重新部署。本地 `backend/.env` 不会同步到云端。

云端入口会在冷启动时检查并应用待执行的数据库迁移。前端、API 和模型调用都在云端运行，访客不需要连接开发者的 Wi-Fi。

## 常见问题

- **修改配置没生效**：重启后端。系统中已有的同名环境变量会优先于 `--env-file`，请检查终端是否预设了旧的 `DATABASE_URL` 或 `MODEL_API_KEY`。排查时不要公开连接串或密钥。
- **AI 任务显示失败**：先看上面的任务状态。若数据库已经显示 `succeeded`，说明结果已写入。前端遇到暂时的网络错误或 `INTERNAL_ERROR` 时，会对同一任务额外查询最多两次。查询不会重新提交生成请求。
- **数据库连接慢或超时**：确认网络允许访问数据库端口，检查 Neon 项目区域和连接地址。首次唤醒后可重试迁移。创建行程或装包遇到超时，先刷新确认写入结果，再决定是否重试。

| 现象 | 排查方法 |
| --- | --- |
| 配了 `.env`，重启后数据仍丢失 | 确认使用方案 B 的两个终端启动。桌面启动器和 `npm run demo` 使用临时数据库。 |
| AI 按钮不可用，或只能手动添加 | 检查外部请求、付费开关、完整接口地址、密钥、批次和剩余额度。修改 `.env` 后重启后端。 |
| 后端提示启动失败 | 检查当前目录是否为 `backend`、数据库是否可连接、是否已编译并迁移，以及 3000 端口是否被占用。 |
| 手机打不开电脑上的 localhost | 手机上的 localhost 指向手机自身。跨网络体验请使用顶部的公网链接或自己的 HTTPS 域名。 |
| 天气显示未获取 | 检查城市、出发日期、预报覆盖范围和后端网络。天气不可用时仍可手动整理清单。 |

## 测试与项目资料

在项目根目录运行。前端自动化测试需要本机安装 Chrome。

```sh
npm --prefix backend test
npm --prefix backend run smoke
npm --prefix frontend run test:all
```

- [前端、移动端打包和临时预览](frontend/README.md)
- [后端配置与接口说明](backend/README.md) · [OpenAPI](backend/openapi/manual.json)
- [产品文档](产品文档) · [雾蓝珍珠白设计稿](设计稿/第三版-赫安行囊-雾蓝珍珠白)
