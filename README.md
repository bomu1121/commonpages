# 常用页（CommonPages）

[![CI](https://github.com/bomu1121/commonpages/actions/workflows/ci.yml/badge.svg)](https://github.com/bomu1121/commonpages/actions/workflows/ci.yml)

文溯的**独立仓库插件**：收藏夹 + 常驻固定页栏 + Chrome 式标签浏览。主仓库只保留通用插件宿主、`storage:readwrite` 私有存储、`favicon:read` 图标窄桥、多 WebView 标签壳和 `/common` 工作区，不包含这里的收藏 UI 或数据表。

## 能力

- 常驻固定页栏：浏览器书签式单行列表，16px 站点图标 + 标题；默认只显示标题栏和列表，超过 12 条才出现搜索框，图标读取失败时回退首字母。
- 添加、编辑固定页直接在列表内展开为两行块：第一行网址，第二行标题和取消/保存；新增时插在顶部，编辑时替换原行。
- 固定页和普通网页都按普通标签打开，可以同时存在多个；左侧固定页入口始终保留。
- 顶部标签栏、地址栏、后退/前进/刷新和“在系统浏览器打开”由宿主绘制，不占用插件的数据权限。
- 收藏 `http/https` 网址，保存标题、创建/更新时间和最近打开时间。
- 固定页保持单列表，新增项置顶；超过 12 条时显示搜索，匹配标题和网址。
- 点击固定页在右侧打开或复用已有标签；当前活动标签对应的固定页显示为选中行，不再重复触发打开，也不跟随 hover 加深。左侧只高亮当前活动标签对应的固定页（按页面地址匹配，同域不同页面不会一起高亮）。选中态只用中性灰底，标题的字体、字色和字重保持不变，不用蓝色底或选中加粗；打开新页期间也不再压暗整行，避免标题跟着闪一下。
- 收藏存在宿主按插件隔离的本机存储，最多 1 MiB，不参与同步。
- 站点图标经宿主 `favicon:read` 读取：先读页面声明的 `icon` / `apple-touch-icon`，再回退 `/favicon.ico`、`/favicon.png`；只返回小尺寸 `data:` URL，不返回正文。
- 站点图标按主机缓存在宿主插件私有存储，插件在首帧渲染前读取缓存；冷缓存时最多等 1.2s 再画固定页栏，避免字母占位逐个换成图标。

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

面板使用宿主的 `workbench` 上下文和 `pane:` 协议，能力列表保持为空；收藏存储、浏览器打开和图标读取仍走通用 `host:storage-*` / `host:browser-open` / `host:favicon-get` 消息。

`npm run install:local` 会先构建，再删除并重写本机安装目录：

```text
%APPDATA%\com.yebian.notes\plugins\commonpages.workbench\
```

然后在文溯「插件」页重新扫描，启用并授予：

- `browser:open`：在页边浏览器打开 http/https 链接
- `storage:readwrite`：保存插件私有数据
- `favicon:read`：按 http/https 页面 URL 读取站点图标（含内网地址）；宿主只返回受支持的小尺寸图片，不返回页面正文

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
git tag v0.4.0
git push origin v0.4.0
```

## 数据格式

宿主单值上限 256 KiB，插件总量上限 1 MiB，因此收藏不是一个大数组直接落盘：

- `bookmarks.v1`：索引，例如 `{"version":2,"chunks":5,"count":5000}`
- `bookmarks.v2.000`、`bookmarks.v2.001`……：每块目标不超过 180 KiB 的收藏数组
- 兼容旧版单数组 `bookmarks.v1`；首次编辑后自动迁移为分块格式
- 旧记录里的 `group` 字段读取时忽略，不删除原数据；下一次保存后不再写回

删除后多余块写回 `[]`，避免旧块残留占用总量。存储文件位于：

```text
%APPDATA%\com.yebian.notes\plugins\.storage\commonpages.workbench.json
```

## 性能

2026-12-08，Windows dev WebView2 + CDP，面板 1531×995、列表可视高 935px。列表使用固定行高虚拟滚动，只挂载视口上下约 480px 的行。

> 下表是 **旧卡片布局（96px 行高）** 的实测。2026-12-09 改成常驻固定页栏（当前 34px 行高、无分组头）后沿用同一套虚拟滚动与分块存储；本轮没有重新跑 1000 / 5000 条基准，所以不要把旧数字当成新布局的精确值。

| 条数 | 首载/重进入 | 挂载行 | DOM 节点 | iframe JS heap | 搜索到 1 条 |
| --- | --- | --- | --- | --- | --- |
| 1000 | 184–187ms | 28–33 | 575–660 | 4.2–4.6MB | 3.0ms |
| 5000 | 275–280ms | 28–45 | 575–864 | 8.4–10.0MB | 5.1ms |

对照：早期非虚拟化版本的 5000 条全量渲染为 **834–875ms / 80,113 DOM / 22–46MB heap**。当前虚拟化后滚动总高度约 **215,182px**，滚到底可看到最后一组的最后一行。

这些是 dev/Vite/WebView2 数字，不等于 release 安装包稳态；JS heap 包含整个 iframe 会话。插件只在 `/common` 挂载，关闭页面后 iframe 与会话 DOM 一起卸载；没有后台 Worker 常驻。

## 诚实边界

- 每个标签有独立宿主原生 WebView，但没有下载管理、标签会话恢复、登录态隔离或崩溃恢复；关闭标签会关闭对应视图。
- 收藏按机器保存，不按笔记库隔离，不参与同步；允许重复 URL。
- 不自动读取网页标题/正文；标题留空时只取域名。
- favicon 只在宿主内存缓存（成功 24 小时、失败 10 分钟，最多 256 个源），插件不落盘；读取失败、返回 HTML 或超过 512 KiB 时显示首字母。
- `favicon:read` 会让宿主访问目标页面和内网地址来读图标，这是读取内网站点图标所需；它不是通用网络代理，只返回图片 `data:` URL，不返回正文、Cookie 或响应头。
- 图标缓存上限 192 KiB / 64 个主机，单个图标超过 48 KiB 不落盘；冷缓存首次安装或清空缓存后，超过 1.2s 仍未返回的图标会先显示首字母，返回后再替换。
- 部分站点把图标放在登录之后、用脚本生成，或返回不支持的格式；这些站点会稳定回退首字母。
- 插件 UI 遇到宿主缺少 `storage:readwrite` 或 `browser:open` 授权时会明确报错，不会退回 `localStorage` 持久化。
- 没有签名、市场、自动更新；安装等同信任本地插件代码。
- 尚未在 release 安装包上复测性能和内存。
