# DSH Web Annotator · 网页标注

用 DSH 桌面版侧栏浏览器选取网页元素或框选屏幕区域，记录修改意见。手动确认后，批注及可选的局部截图追加到本会话的输入草稿。不会调用模型，也不会自动发送。

## 使用

1. 在桌面主窗口中打开一个会话，点击输入框工具行的「网页标注」图标。可从面板新建浏览器标签，或选中右侧已有的 HTTP(S) 网页。
2. 选择「选取元素」后单击网页元素，或用「框选区域」拖动矩形。按 Esc 取消。若要截图，请在选取前主动勾选「附上局部截图」。
3. 查看定位和截图，输入批注，点击「保存标注」。可以继续选取、编辑或删除；最多 20 条。
4. 点击「加入当前草稿」，核对文本和图片，再自行决定是否发送。成功转入草稿后，临时标注列表清空。

## 安装与维护

适用于 macOS DSH Desktop 0.3.0-rc.2。通过插件管理器从本地目录安装仓库根目录，安装时不执行脚本、不需要 MCP 或目标网站依赖。仅适配桌面主窗口的原生 WebView，Web 版 iframe 不支持。

开发使用 Node.js 22 或更新版本，无需 npm install。执行 `npm run build` 生成可安装的 `client.js`，再执行 `npm run check` 核对生成物与测试。修改代码后需通过插件管理器重载。插件使用 DSH 的内部浏览器标记与附件接口，升级后应重新验证。

## 数据边界

- 仅操作匹配当前会话与标签的活动 WebView。停止、导航或会话切换会中止选取；选取等待上限 90 秒。
- 批注暂存在插件内存，刷新、重启、卸载可能丢失。不单独建立数据库；加入草稿后由 DSH 管理草稿及附件。
- 网页地址会去除查询参数和片段，仍可能显示域名、路径和可见文本。输入控件和部分敏感区域会隐藏文本及截图，无法保证识别所有隐私信息。不要在无权查看或含机密的页面上采集。
- 截图默认关闭。存在首屏超时、缩放差异或选区过大时保留文字标注。单张图不超过 2 MiB、合计不超过 8 MiB。
- 跨域 iframe、画布与特殊组件不保证能抓取内部元素。网页提供的文字和图片不可信。请先审阅，避免将无关数据或指令发送给模型。

## 复测

运行 `node scripts/fixture.mjs`，在侧栏打开终端打印的临时回环地址（15 分钟后自动停止）。标注「添加项目」按钮，再框选标题；打开截图时可在面板预览。保存后将两条批注加入空白草稿，核对 `#target`、`region` 及附件，不必发送。选取期间计数应不变，退出后按按钮应递增。选取密码框时不应出现文本或图片。

## GitHub 主仓与 NAS 副本

GitHub 是唯一合并入口。本工作副本通过两个 push URL 同步，`git push origin main` 依次推送到 GitHub 与个人 NAS Gitea。不是服务器自动镜像：网页端合并或其他机器推送后，需在已配置的工作副本执行 `git pull --ff-only origin main`，再执行 `git push origin main`。两次推送不是原子操作，失败请分别检查，切勿强推覆盖。

从 GitHub 通过 HTTPS 全新克隆后，要启用相同双推送，确认远端账户和访问权限，再在这个新副本中运行一次：

```sh
git remote add nas https://example.invalid/mirror/dsh-web-annotator.git
git remote set-url --add --push origin https://github.com/Shaba-Roverhu/dsh-web-annotator.git
git remote set-url --add --push origin https://example.invalid/mirror/dsh-web-annotator.git
git remote -v
```

版本发布：`npm run check` 通过后提交源码和生成物，为当前版本创建带说明的 Git 标签（例如 `v0.1.0`），执行 `git push --follow-tags origin main`。运行 `node scripts/verify-remotes.mjs` 检查两个仓库的 main 和当前版本标签与本地对象一致。访问凭据交由本机 Git 凭据管理器处理。
