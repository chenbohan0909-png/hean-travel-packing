# 赫安行囊

面向个人和多人出行的旅行打包清单。支持 AI 整理行程、天气查询、生成与检查清单、邀请同行人、分担共用物品、设置私密物品和分栏查看打包进度。

## 本地预览

使用 Node.js 26，在项目根目录执行以下命令。

```sh
npm --prefix backend ci
npm --prefix frontend ci
npm --prefix frontend run demo:offline
```

离线演示使用本地规则。在线预览可在 Mac 上双击「打开APP预览.command」。真实 AI 功能需要单独配置服务凭据，详情见[前端说明](frontend/README.md)和[后端说明](backend/README.md)。预览使用临时数据库，关闭服务会清除临时行程。

## 项目目录

- [前端和移动端工程](frontend)
- [后端、数据库迁移和接口测试](backend)
- [产品文档](产品文档)
- [当前设计稿](设计稿/第三版-赫安行囊-雾蓝珍珠白)

## 测试

```sh
npm --prefix backend test
npm --prefix frontend run test:all
```

前端浏览器测试使用本机 Chrome。真实 AI 联调需要单独启动在线预览并消耗模型额度。
