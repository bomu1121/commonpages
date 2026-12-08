# 常用页（CommonPages）

[![CI](https://github.com/bomu1121/commonpages/actions/workflows/ci.yml/badge.svg)](https://github.com/bomu1121/commonpages/actions/workflows/ci.yml)

文溯的**独立仓库插件**：收藏夹 + 分组搜索 + 宿主页边浏览器入口。主仓库只保留通用插件宿主、`storage:readwrite` 私有存储和 `/common` 工作区壳，不包含这里的收藏 UI 或数据表。

## 能力

- 收藏 `http/https` 网址，保存标题、分组、创建/更新时间和最近打开时间。
- 按分组或最近打开排序，搜索标题、网址、分组。
- 点击在文溯现有的单视图页边浏览器中打开；不新建 WebView，不提供多标签。
- 收藏存在宿主按插件隔离的本机存储，最多 1 MiB，不参与同步。
- 不抓正文、不下载 favicon、不直接联网。

## 开发与构建

```powershell
cd D:\Develop\commonpages
npm install
npm run verify
npm run install:local
```

产物：

- `plugin/plugin.json`：manifest，id `commonpages.workbench`
- `plugin/main.js`：不注册命令、定时器或后台监听
- `site/`：Preact 面板站点

面板使用宿主的 `workbench` 上下文和 `pane:` 协议，能力列表保持为空；收藏存储和浏览器打开仍走通用 `host:storage-*` / `host:browser-open` 消息。

`npm run install:local` 会先构建，再删除并重写本机安装目录：

```text
%APPDATA%\com.yebian.notes\plugins\commonpages.workbench\
```

然后在文溯「插件」页重新扫描，启用并授予：

- `browser:open`：在页边浏览器打开 http/https 链接
- `storage:readwrite`：保存插件私有数据

## 打包与发布

```powershell
npm run verify
npm run package
```

产物在 `dist/`：

- `commonpages.workbench-<version>.zip`
- `commonpages.workbench-<version>.zip.sha256`
- `registry.json`

`registry.json` 由打包脚本按版本、ZIP 地址和 SHA256 生成；宿主插件页「检查更新」读取它，只显示版本差，不会自动下载或安装。插件仓库独立发布：`package.json` 与 `plugin.json` 必须同版本。提交后打 `v<version>` 标签并推送，GitHub Release workflow 会重新跑 verify、打包并上传 ZIP、SHA256 与 registry。

```powershell
git tag v0.2.0
git push origin v0.2.0
```

## 数据格式

宿主单值上限 256 KiB，插件总量上限 1 MiB，因此收藏不是一个大数组直接落盘：

- `bookmarks.v1`：索引，例如 `{"version":2,"chunks":5,"count":5000}`
- `bookmarks.v2.000`、`bookmarks.v2.001`……：每块目标不超过 180 KiB 的收藏数组
- 兼容旧版单数组 `bookmarks.v1`；首次编辑后自动迁移为分块格式

删除后多余块写回 `[]`，避免旧块残留占用总量。存储文件位于：

```text
%APPDATA%\com.yebian.notes\plugins\.storage\commonpages.workbench.json
```

## 性能

2026-12-08，Windows dev WebView2 + CDP，面板 1531×995、列表可视高 935px。列表使用固定行高虚拟滚动，只挂载视口上下约 480px 的行。

| 条数 | 首载/重进入 | 挂载行 | DOM 节点 | iframe JS heap | 搜索到 1 条 |
| --- | --- | --- | --- | --- | --- |
| 1000 | 184–187ms | 28–33 | 575–660 | 4.2–4.6MB | 3.0ms |
| 5000 | 275–280ms | 28–45 | 575–864 | 8.4–10.0MB | 5.1ms |

对照：早期非虚拟化版本的 5000 条全量渲染为 **834–875ms / 80,113 DOM / 22–46MB heap**。当前虚拟化后滚动总高度约 **215,182px**，滚到底可看到最后一组的最后一行。

这些是 dev/Vite/WebView2 数字，不等于 release 安装包稳态；JS heap 包含整个 iframe 会话。插件只在 `/common` 挂载，关闭页面后 iframe 与会话 DOM 一起卸载；没有后台 Worker 常驻。

## 诚实边界

- 只有一个宿主原生浏览器视图，没有多标签、下载管理、登录态隔离或崩溃恢复。
- 收藏按机器保存，不按笔记库隔离，不参与同步；允许重复 URL。
- 不自动读取网页标题/正文，不缓存 favicon；标题留空时只取域名。
- 插件 UI 遇到宿主缺少 `storage:readwrite` 或 `browser:open` 授权时会明确报错，不会退回 `localStorage` 持久化。
- 没有签名、市场、自动更新；安装等同信任本地插件代码。
- 尚未在 release 安装包上复测性能和内存。
