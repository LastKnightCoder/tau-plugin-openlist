# OpenList

[源码仓库](https://github.com/LastKnightCoder/tau-plugin-openlist) · [下载安装包](https://github.com/LastKnightCoder/tau-plugin-openlist/releases)

连接你自托管的 OpenList 服务，在 Tau 中统一浏览其中挂载的阿里云盘、夸克网盘、WebDAV、S3 与 NAS 本地视频和音频，直接添加到笔记、项目树、媒体库、白板和 Notebook。

播放偏好随资料库同步；另一台设备需单独连接服务，本机连接与认证失效状态不会被其他设备替换。

## 主要功能

- **一次连接，视频与音频通用**：支持账号密码（含两步验证）、访问令牌与游客模式，凭据加密保存在本机。
- **多存储目录浏览与加密目录解锁**：统一浏览 OpenList 根目录下的全部挂载，支持强制刷新目录缓存、加密目录内联解锁、分页加载与 Shift 批量多选。
- **智能搜索与直链定位**：支持 OpenList 全站搜索（未开启服务端索引时自动降级为当前目录名称筛选），也支持直接粘贴 OpenList 文件链接一步定位。
- **播放策略与外挂字幕**：支持「直链优先」或「经 OpenList 服务中转」播放策略，视频播放时自动匹配同目录同名 `.srt` / `.vtt` 外挂字幕。

## 使用方式

1. 安装并启用「OpenList」插件（需 Tau 桌面端 0.77.0 或移动端 0.12.18 及以上）。
2. 在「设置 › 插件 › OpenList」填写你的 OpenList 服务地址并选择认证方式完成连接，或直接在添加音视频弹窗内原地完成配置。
3. 在项目树、媒体库、编辑器、白板或 Notebook 的添加入口中选择「OpenList」即可浏览并添加媒体。

## 连接与播放

- 账号密码使用 hash 登录，支持只开放该登录方式的服务；API 令牌和目录密码仅加密保存在本机。
- 已添加的媒体绑定服务地址和账号目录。切换服务或账号后，播放旧媒体需连接回原服务与账号；缺少归属信息的旧配置需重新连接，旧媒体需重新添加。
- 需要 Cookie、Referer 等请求头的存储，请先在 OpenList 后台为挂载启用网页代理，再选择「经 OpenList 服务中转」。该选项不会绕过服务端代理权限。
- 外挂字幕支持 UTF-8、带 BOM 的 UTF-16 和 GBK 编码；未返回关联字幕的服务会分页检查完整目录。

## 开发与发布

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm build
```

发布前同步 `package.json` 与 `manifest.json` 的版本，并在 `CHANGELOG.md` 中补充对应版本的说明。推送 `v<版本>` 标签后，GitHub Actions 自动执行冻结安装、测试与构建，将 `dist/openlist-<版本>.zip` 上传到同名 GitHub Release。
