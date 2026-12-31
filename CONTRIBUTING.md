# 参与 Boss Agent

欢迎改进新手教程、补充测试、报告问题或提交代码。这个版本由 [cccrobin/boss-agent](https://gitee.com/cccrobin/boss-agent) 维护。上游是大肥鱼（gro83j）的 [boss-job-agent v0.8.1](https://github.com/gro83j/boss-job-agent/tree/v0.8.1)。涉及本仓库的 Web 管理台、安装脚本或行为变化，请在本仓库反馈。

## 报告问题或提出建议

先在 [Gitee Issues](https://gitee.com/cccrobin/boss-agent/issues) 搜索相似问题。如果没有相同记录，新建 Issue 并选择对应模板。

| 模板 | 建议提供 |
| --- | --- |
| [安装、启动与更新](.github/ISSUE_TEMPLATE/installation.md) | Windows 版本、安装方式、卡在哪一步、去除私人路径后的最后一条提示 |
| [功能异常](.github/ISSUE_TEMPLATE/bug_report.md) | 管理台右上角版本号、操作入口、最少复现步骤、预期和实际结果 |
| [功能建议](.github/ISSUE_TEMPLATE/feature_request.md) | 遇到的具体困难、希望改变的操作、怎样判断改好了 |

没有看到模板时，可打开上表中的文件，复制正文填写。遇到投递或跟进回执不明，先去原会话核对，**不要为了复现再次联系招聘者**。从「异常日志」或「使用说明 → 排查日志」提取必要的错误摘要即可。

**公开提交之前**，请把真实公司、姓名和路径换成示例。不要粘贴整段原始日志、聊天原文、手机号、邮箱、简历、Cookie、令牌、API 密钥、二维码或浏览器资料。截图请检查地址栏、头像、路径和背景中的其他窗口。「复制反馈详情」也需要自己检查。

**疑似泄露或安全漏洞**，请先停止受影响的操作，撤销已泄露的密钥或登录会话。请通过[维护者的 Gitee 主页](https://gitee.com/cccrobin)尝试私信联系。若私信不可用，只在 Issue 中请求私下沟通，避免公开敏感细节、利用步骤或真实样本。

## 本地开发与测试

1. 在 Gitee 上 Fork 仓库，克隆自己的副本。推荐使用 Node.js 24 以覆盖内置 SQLite。用 Node.js 20.10 及更高的 20.x 版本检查旧 JSON 模式。项目运行和测试无需安装第三方 npm 依赖。
2. 在项目根目录新建分支，先运行测试。下面的示例使用 PowerShell。

```powershell
git switch -c fix/short-description
node --version
node --test
npm.cmd run test:compat
```

   兼容性检查只使用临时目录，核对工作台历史、待核实记录、重复消息保护和旧文件内容。电脑上有多个 Node 时，可以在项目根目录运行 `node scripts/check-compat.mjs "D:\node20\node.exe" "D:\node22\node.exe"`，把示例路径换成实际文件。脚本会同时使用当前 Node。只有旧版本时会明确提示哪些迁移检查已跳过。

3. 手动查看管理台时，使用独立的数据目录和端口。下面的环境变量只对当前窗口及其子进程生效。按 `Ctrl+C` 停止服务，关闭该窗口前记下临时目录位置，便于自行清理。

```powershell
$env:BOSS_JOB_HOME = Join-Path $env:TEMP ("boss-agent-dev-" + [guid]::NewGuid().ToString("N"))
Write-Output $env:BOSS_JOB_HOME
node src/cli.mjs web --port 3722
```

打开 [127.0.0.1:3722](http://127.0.0.1:3722/)，用「使用说明」里的本地示例或手动添加的虚构数据检查页面。目录隔离只改变数据位置，不会关闭联网和实际发送能力。请勿登录真实账号、调用付费服务或使用真实招聘者作为测试对象。需要模拟收件箱、模型、Git 或 WinGet 时，参照 `test/` 中的测试替身。

## 提交 Pull Request

- 每个分支聚焦一个问题。说明用户会看到什么变化、如何复现、如何验证，以及哪些情况还没测试。涉及界面时，附上使用示例数据的前后截图。
- 修改发送逻辑时，覆盖预览、拒绝确认、重复操作、会话变化和回执不明。修改存储时，覆盖旧数据迁移与失败恢复。修改 Windows 安装脚本后，在 Windows 运行 `node --test test/installer.test.mjs`，保持下载文件为无 BOM 的 UTF-8 和 CRLF 换行。
- 在提交前运行 `node --test` 和 `git diff --check`，检查 `git diff --cached` 中没有夹带个人资料或无关文件。仅文档修改也请核对链接、按钮名称和示例命令。教程同时维护 [Markdown](docs/新手使用说明.md) 与[离线版](新手使用说明.html)。
- 将分支推到自己的 Fork，向 `cccrobin/boss-agent` 的 `master` 提交 Pull Request。普通改动无需修改版本号或创建发布标签。

本仓库采用 [MIT 许可证](LICENSE)。请只贡献你有权按 MIT 发布的内容，保留原作者署名和许可声明。引用其他项目时请注明来源并核对其许可。

[项目首页](README.md) · [隐私政策](PRIVACY.md) · [使用风险说明](RISKS.md)
