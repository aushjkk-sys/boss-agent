# Boss Agent · BOSS 直聘求职助手

在自己的电脑上筛选岗位、核对投递、分轮跟进 HR，把 BOSS 直聘、官网和内推的面试进度记在同一张表里。**基础功能可以不用 AI，无需安装浏览器插件。**

[Windows 一键安装](一键安装.bat) · [新手图文教程](docs/新手使用说明.md) · [功能与实测](docs/reference.md) · [更新日志](CHANGELOG.md) · [问题反馈](https://gitee.com/cccrobin/boss-agent/issues) · [English](README.en.md)

> **先试用，再决定是否连接平台。** 无需登录即可手动记录投递、练习关键词提取。平台对第三方自动化访问有限制，确认投递或跟进会联系真实招聘者。使用前请阅读[使用风险说明](RISKS.md)和[隐私政策](PRIVACY.md)。

![投递工作台，可同时查看官网、内推、招聘会等渠道的岗位、面试轮次、下次安排和 Offer](docs/images/workbench.png)

*图为本地管理台。本文截图中的公司、岗位、会话和进度均为演示数据。*

## 可以用它做什么

| 你的需求 | 在管理台里这样做 |
| --- | --- |
| 找岗位，排除不想投的公司 | 在「岗位筛选」设置城市、薪资、招聘类型和 HR 活跃度。用「不投哪些」排除公司、地点、行业或关键词。 |
| 先看名单，或按条件连续投递 | 「一键海投」先预览名单。「任务中心」支持多城市、多关键词、自动翻页、去重和暂停，确认一次后按计划执行。 |
| 只跟进自己先打招呼、对方从未回复的会话 | 在「HR 跟进」组合这两个条件，设置等待时间和轮次，预览名单与文案。支持固定、随机、组合和 AI 文案，可选图片简历。 |
| 记录面试和结果 | 在「投递工作台」点「同步 BOSS 历史投递」，补录你主动沟通过的岗位，保留已有进度。取消或中断后可选择导入已核实岗位或放弃本次结果。也可以手动添加其他渠道，记录面试、Offer 和未通过原因，按渠道分析或导出 CSV。 |
| 只让 AI 帮一部分忙 | 先用本地规则，按需开启 AI 扩词、逐岗读 JD 或生成招呼语。提取后的筛选词可以自己增删。支持 DeepSeek、兼容接口、本机模型和外部 Agent。 |

| [任务中心 · 查看大图](docs/images/task-plan.png) | [HR 跟进 · 查看大图](docs/images/followups.png) |
| --- | --- |
| ![不用 AI，按三座城市、Java 校招和起薪核对执行计划](docs/images/task-plan.png) | ![按发起人、回复状态和轮次筛选会话，并核对跟进文案](docs/images/followups.png) |

## 快速开始

### Windows 首次安装

1. 准备好 Edge 或 Chrome，下载[一键安装.bat](一键安装.bat)。如果收到的是压缩包，先右键选「全部解压缩」。
2. 双击「一键安装」。看到「按一下键盘上的 Y 继续」时，按一次 **Y**，不用按回车。没有提示就直接等。
3. 浏览器打开管理台就成功了。黑色窗口可以最小化，使用期间别关。下次仍然双击「一键安装」。
4. 点右上角「登录 BOSS」。用 Edge 打开管理台时优先启动专用 Edge，用 Chrome 时优先启动专用 Chrome。请在提示的专用窗口扫码并在手机上确认，切回管理台核对「BOSS 已登录」和浏览器名称。专用窗口与日常浏览器的登录状态分开保存。

**不用自己装 Git 和 Node.js。** 在支持的 Windows 10/11 x64 和 ARM64 电脑上，脚本优先复用已有工具，缺什么就从国内镜像下载什么，校验后放在 `%LOCALAPPDATA%\BossAgentTools`。项目从 Gitee 下载到 `%LOCALAPPDATA%\BossAgent`，支持自动更新。下载中断可以重新双击，脚本会尝试续传。备用的 Windows 系统安装方式会单独征求同意。

已有完整项目时，直接双击根目录的 [一键启动.bat](一键启动.bat)。Git 安装支持在右上角查看更新和选择自动更新方式。源码 ZIP 需要手动更换版本。详细步骤见[新手使用说明](docs/新手使用说明.md)，下载完整项目后也能双击[离线图文版](新手使用说明.html)。

### 已有 Git 和 Node.js

推荐 Node.js 24，最低支持 20。无需运行 `npm install`。在终端中执行以下命令，已有仓库时只需在项目目录执行最后一行。

```sh
git clone https://gitee.com/cccrobin/boss-agent.git
cd boss-agent
npm run web
```

打开[本地管理台](http://127.0.0.1:3721/)。端口被占用时运行 `node src/cli.mjs web --port 3722`。先停止后台任务，再按 `Ctrl+C` 关闭服务。

### 第一次打开，先做两个本地练习

- 点「使用说明 → 快速上手 → 试试关键词提取」，选择 `agent实习`。本地规则会拆出方向 `agent` 和类型「实习」。同义词可以手填，也可以配置模型后让 AI 建议。
- 点「投递工作台 → 手动添加」，录入一个示例岗位，再点「更新进度」填下一次面试时间。回到「有安排」就能看到它。手动记录不会触发发送。

**使用在线功能前**，请先确认平台允许相关操作。核对账号、在线简历、招呼方式和图片。「核对并启动」只展示计划，点击「确认启动海投」后会按计划自动联系招聘者。**关闭网页不会停止后台任务。** 回执不明时先查原会话，切勿重复发送。

## 数据、实测与项目来源

- **数据位置**　默认在 `~/.dsh-boss-job/`，可用 `BOSS_JOB_HOME` 更改。支持内置 SQLite 的环境会自动迁移旧记录并保留原文件。网页保存的 API 密钥为本机明文，云端 AI 可能收到职位或简历片段。详见[隐私政策](PRIVACY.md)。
- **历史实测**　[功能手册](docs/reference.md#tests)保留了不同模式的耗时、人工干预、失败和重试记录，区分真实沟通与离线回放。历史结果不保证当前效果。
- **原版已有**　大肥鱼（[gro83j](https://github.com/gro83j)）的 [boss-job-agent v0.8.1](https://github.com/gro83j/boss-job-agent/tree/v0.8.1) 提供专用浏览器、岗位采集、简历与报告、批量沟通、聊天辅助、CLI、Skill 和 16 个 MCP 工具。
- **本仓库二次开发**　[cccrobin/boss-agent](https://gitee.com/cccrobin/boss-agent) 从 [`b621a04`](https://github.com/gro83j/boss-job-agent/commit/b621a04bf141a1d2fe64590a455ac0e9c832654a) 继续开发，增加 Web 管理台、后台任务、分轮跟进、投递工作台、分环节 AI、异常日志、安装更新和 3 个逐岗决策工具。`npx dsh-boss-job` 获取的是上游 npm 包，使用本版请运行仓库源码。

[贡献指南](CONTRIBUTING.md) · [报告问题或建议](https://gitee.com/cccrobin/boss-agent/issues) · [MIT 许可证](LICENSE) · [本地 Skill](skills/boss-job/SKILL.md)

保留上游提交历史和版权声明。求职诊断流程参考了 [career-coach](https://github.com/Jeff-Kazzee/career-coach)（MIT）。公开反馈前请移除个人资料、密钥和原始日志。
