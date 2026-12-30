# Changelog

The **cccrobin/boss-agent** fork's release notes appear above the upstream history.

## [1.7.10] - 2026-12-30

### 新增
- 任务中心支持一次用 AI 扩展搜索词和筛选词。填一个岗位，点击后保留原词并最多补充 9 个搜索词。两组词均可增删，核对后按最终列表逐组搜索。
- 岗位筛选和任务中心新增「不筛选」。城市和关键词只用于搜索，异地、低薪、跨方向或命中「不投哪些」的岗位也可能投递。确认页会提醒，岗位与招聘者核验、去重、数量和平台限制仍生效。

### 优化
- 配置模型后新任务默认推荐「AI 扩展搜索词和筛选词」，点击扩展才会调用模型。默认用本地宽松规则判断岗位。未配置模型时继续用程序提取。
- 新任务取消同公司限投 1 岗的规则。同公司不同招聘者可以分别联系，同一岗位或同一位招聘者仍会去重。已暂停的旧任务继续遵守原先确认的范围。
- 使用说明和 README 补充 12 月 28 日至 30 日真实测试记录，区分实际沟通、人工干预、只读复核与新版预览。

### 修复
- 同时明确写有校招和实习的岗位可匹配两种招聘类型。只写实习并带有「在校/应届」通用经验标签的岗位仍按实习识别。

## [1.7.9] - 2026-12-30

### 新增
- 投递工作台同步中断或取消时，如果有已核实的新岗位，可以选择「导入已核实岗位」或「放弃本次结果」。选择前不会写入投递记录，重启管理台后仍能处理已暂存的结果。

### 修复
- 读取历史投递时，会话列表最多等待 30 秒。单条聊天历史超时或出现临时网络故障时，复核页面和账号后跳过该条，继续同步其他岗位。日志会记录出错的步骤、页码和会话序号。

### 优化
- 保留快速同步。每次重新读取各页会话列表，跳过本地已有岗位的聊天历史，补查未核实的会话。导入前再次去重，保留原有进度、备注和归档状态。

## [1.7.8] - 2026-12-30

### 新增
- 投递工作台新增「同步 BOSS 历史投递」。登录后点「开始同步」，只补录能确认由你先发起沟通的岗位。可以查看进度、取消同步，或在刷新后继续查看结果。同步不会发送消息，也无需 AI。
- 新记录的渠道为「BOSS 自动导入」，初始进度为「已投递」。可按来源筛选、导出，点「更新进度」补充岗位信息、登记面试和 Offer。

### 优化
- 重复同步保留本地记录，已有进度、备注和归档状态不会被覆盖。同步完成后显示新增、本地已有、HR 先发、无法核实和重复的数量。遇到问题可直接查看本次日志。

## [1.7.7] - 2026-12-30

### 新增
- 管理台新增更新进度条。手动和自动更新时，可以查看检查版本、检查环境、下载更新、校验安装、重启服务这五个步骤和已用时间。Git 提供下载进度时，还会显示已接收的百分比。
- 关闭「版本与更新」窗口后，点顶栏版本号可继续查看进度。升级到 v1.7.7 并刷新页面后，下次更新就能看到新进度条。

### 优化
- 管理台重新连上新版服务后才会提示更新完成。更新失败时，可以查看停在哪一步，按提示重试，或点击「查看日志」排查原因。

## [1.7.6] - 2026-12-29

### 新增
- 在「招呼语设置」和自定义招呼的投递确认窗口，可一键关闭 BOSS 自动招呼。助手会先检查开关，已关闭就不操作。点击后会重新打开设置页核实，不会启动投递。
- 关闭会影响当前 BOSS 账号的手动沟通，任务结束后仍保持关闭。要恢复，请在 BOSS 网页端打开「头像 → 消息通知 → 设置打招呼语」。
- 管理台顶栏新增 Gitee 和 GitHub 仓库入口。点击可在新标签页查看源码，欢迎点个 Star。

### 修复
- 修复长页面滚动时顶部状态栏消失的问题。版本、登录状态和异常设置保持可见，错误提示、招呼语预览和 HR 跟进面板会避开顶栏。

## [1.7.5] - 2026-12-29

### 修复
- 修复部分 Node.js 20、21 电脑上专用浏览器能打开，扫码后管理台仍显示「登录 BOSS」、HR 会话同步失败的问题。升级后请先等任务结束，关闭管理台的黑色启动窗口，再双击「一键启动」一次。
- 修复从 Edge 点击「登录 BOSS」却打开 Chrome 的问题。现在优先打开与管理台同款的专用浏览器，已登录时保留原连接。弹窗和登录状态会显示实际连接的浏览器名称。

### 优化
- 专用 Edge 和 Chrome 分开保存登录状态。请在助手提示的专用窗口扫码，并在手机上确认。日常浏览器里的登录状态不会同步到专用窗口。
- 使用 Gitee 官方项目的 HTTPS 地址时，如果 Git 查询失败，管理台会通过 HTTPS 再查一次正式版本，并区分检查失败和下载失败。安装更新仍需 Git 能正常下载。

## [1.7.4] - 2026-12-29

### 修复
- 修复电脑使用较旧的 Git 时，管理台能发现新版本，却提示「无法核对 Git 工作区」、看不到更新说明或无法完成安装的问题。更新前仍会检查本地改动和当前分支。

### 优化
- Windows「一键安装」会检查 Git 版本。原有版本过旧时，优先复用兼容的 Git，找不到时会询问是否为助手单独下载一份，保留原有安装。
- 如果旧版管理台已卡在上述提示，且原来用「一键安装」安装，请等任务结束，关闭启动管理台的黑色窗口，重新下载新版「一键安装.bat」到桌面并双击。按提示准备好工具后，在管理台点「检查更新」和「更新并重启」。桌面上的旧脚本不会随项目更新。

## [1.7.3] - 2026-12-29

### 修复
- 修复在专用窗口扫码成功后，管理台仍显示「登录 BOSS」的问题。切回管理台会自动核对登录状态，确认成功后显示「BOSS 已登录」并关闭登录提示。
- 修复登录按钮已隐藏时仍可能判断为未登录的问题。切回管理台后马上点击登录，也会先检查当前账号是否已登录。

### 优化
- 等待扫码时，管理台在前台每 2 秒检查一次，最长 5 分钟。超时后仍可切回管理台或点击刷新按钮检查。多个标签页同时检查时共享结果，检查不会新开 BOSS 页面，也不会占用投递和跟进所需的操作锁。
- 新手指南补充了扫码后的排查步骤。Windows 没有安装 Chrome 时，助手会自动查找 Edge。请在助手打开的专用窗口扫码，日常浏览器的登录状态与它分开保存。

## [1.7.2] - 2026-12-29

### 修复
- 投递时遇到「工作经历不匹配」且只有「个人中心」按钮的弹窗，程序会复核当前岗位。确认没有开聊成功后，标记为「已忽略」并继续下一岗，保留防重记录，不占投递目标和公司名额，也不追加文字或图片。无法核实的弹窗仍会暂停任务。

### 优化
- Windows 一键安装优先复用已有工具。缺少 Git 或 Node.js 时，在支持的 x64 和 ARM64 电脑上按一次 Y 即可从国内镜像下载便携版，文件通过校验后才会使用，无需手动配置环境变量。
- 下载中断后可以重新双击，脚本会尝试续传。首选地址不可用时自动切换备用镜像，改用 Windows 系统安装前会单独征求同意。
- 已安装的用户可以继续双击「一键启动」打开管理台。以前单独下载到桌面的「一键安装」文件不会随项目更新，转发给新用户时请重新下载。

## [1.7.1] - 2026-12-29

### 新增
- Windows 首次安装只需下载并双击「一键安装.bat」。脚本会检查 Git 和 Node.js，按需征得同意后用 WinGet 安装缺少的软件，再从 Gitee 下载项目并启动管理台。
- 「使用说明 → 快速上手」新增隐私政策和使用风险说明，可查看本机数据保存位置、各项 AI 功能会发送的内容，以及哪些操作会联系真实招聘者。
- 「使用说明 → 排查日志」新增反馈指南和 Gitee Issues 入口。可按安装与更新、功能异常或功能建议选择模板，提交前请移除敏感信息。

### 优化
- 再次双击安装脚本会复用已有项目，保留本地改动和管理台更新设置。已安装的用户可以继续使用「一键启动.bat」，无需重新安装。
- 中英文项目首页新增投递工作台、任务中心和 HR 跟进截图。详细操作与历史实测已整理到独立手册，新手图文教程和离线版同步更新。

## [1.7.0] - 2026-12-28

### 新增
- 管理台右上角的「异常设置」可以分别设置单次任务停止次数和跨任务提醒次数。自动海投、一键海投和 HR 跟进默认在本轮第 3 次可跳过异常时停止，暂停后继续累计。
- 跨任务默认累计 50 次异常未查看时，在启动前和任务结束后提醒。运行中不弹提醒，也不影响新任务启动。两个次数都可以填 0 关闭对应规则，升级会保留已保存的设置。
- 左侧「异常日志」可按时间、任务类型和处理结果筛选近 14 天的记录，也可搜索公司、岗位、招聘者和异常原因。点「详情」可查看操作过程，复制给本机 AI 排查或整理反馈。

### 优化
- 单个岗位或会话遇到可跳过的异常时，未达到停止次数就继续处理下一项。正常筛除、去重和 HR 已回复不计入异常。登录失效、平台验证、收件人不明等情况仍会立即停下。
- 消息或图片回执不完整时保留待核实记录，不自动补发。图片异常不会抹去已经确认的沟通。只有复核账号和原会话安全后，才会按异常次数决定是否继续。
- 一键海投运行中查看异常日志会另开标签页。标为已查看只确认页面显示的累计次数，保留原日志、防重记录和随后新增的异常。

## [1.6.1] - 2026-12-28

### 新增
- Windows 用户可以双击项目目录中的「一键启动.bat」打开管理台。已有服务运行时会复用该服务。

### 修复
- 独立聊天页与列表的消息编号、收发方向和身份一致，仅摘要或时间有差异时，会只读补查服务器原文。确认后可继续组合文字和图片，补查不会重复发送。
- 任务中心和一键海投会单独保留回执不完整的岗位。复核账号、浏览器和原会话正常后，跳过本岗剩余文字和图片，按原间隔处理下一岗。待核实占用名额，不计入成功。
- 同一轮投递固定使用原 BOSS 标签页。切到其他标签页不会改变投递目标。原页关闭、聊天对象变化或出现草稿时会拦截后续发送。遇到安全验证、登录变化或平台上限仍会停止。

### 优化
- 「排查日志」显示具体回执差异和服务器核对结果。本机日志会记录消息编号、招聘者编号、摘要长度和时间偏差，便于定位异常。

## [1.6.0] - 2026-12-28

### 新增
- 「投递工作台」汇总本机 BOSS 投递记录，也可手动添加官网、内推、猎头和其他渠道的岗位。手动添加只保存记录，不会联系招聘者。
- 可记录笔试、各轮面试、谈薪和 Offer，填写下次安排、未通过的环节与原因，在时间线回看进度和复盘。支持归档、按条件统计和导出 CSV。
- 「使用说明 → 排查日志」可查看本机存储方式、升级时导入的记录数和异常处理建议。

### 优化
- HR 批量跟进会在同步、预览和发送前核对工作台进度，跳过已进入测评、笔试、面试、等待结果、谈薪或 Offer 阶段的岗位，以及已结束或已归档的岗位。
- 支持内置 SQLite 的 Node.js 会自动将投递记录、海投任务、HR 跟进进度和发送防重记录迁入本机数据库。原文件保留为迁移时的副本，设置和日志沿用原格式。
- 升级前建议关闭旧版服务和 Agent，备份完整数据目录。未迁移的用户仍可在旧环境中使用 JSON。迁移后请让管理台和 Agent 都使用支持 SQLite 的 Node.js，推荐 Node.js 24。

## [1.5.0] - 2026-12-28

### 新增
- 「HR 跟进」可按第一轮、第二轮、第三轮、第四轮及以上筛选。首次招呼不计入跟进，同一次任务中的文字和图片全部发送成功后合计一轮。
- 可为每轮单独设置等待时间、发送方式和文案。选择「全部」时，每位 HR 仍按对应轮次使用方案。每次发送前都需要预览并确认名单。
- 支持排除本机已跟进的 HR、本轮每家公司限选 1 位，以及跨页选取符合条件的前几位。切换筛选时会清除不再显示的勾选。

### 优化
- 同步时根据本机保留的回执恢复历史轮次。部分发送、回执不明或旧记录不完整的会话归到「待核实」，不会自动补发。
- 专用浏览器刚启动时，同步会等待页面加载并显示进度，最长等待 60 秒。

### 修复
- 修复部分 HR 索要附件简历或请求交换联系方式时，因会话摘要为空而无法识别回复的问题。核实后标为「已回复」，交由本人处理。

## [1.4.0] - 2026-12-28

### 新增
- 在「岗位筛选」和「任务中心」展开「不投哪些」，可按关键词、公司、工作地点和行业排除岗位。可以保存为长期偏好，也可以只改本次任务。默认留空，沿用原有筛选设置。
- 搜索时先检查岗位卡片，开聊前再核对详情。命中任一排除条件就跳过，不占用本次投递名额。无需开启 AI，开启后也会遵守排除条件。
- 在「已筛除」和任务日志中可查看命中原因和具体词语，方便调整排除范围。例如，排除「外包」也会匹配「非外包」。

## [1.3.3] - 2026-12-28

### 修复
- 首聊列表偶尔缺少公司名。现在会核对已选中的会话、岗位与招聘者编号、完整页头、服务器公司名和历史记录。核对通过才允许发送，已有待核实记录不会自动补发。
- 岗位筛选页、CLI 和 MCP 普通搜索遇到安全验证、登录失效或当日沟通上限时立即停止，不再继续读取页面卡片或翻页。普通网络错误仍可在核对页面后读取卡片。

## [1.3.2] - 2026-12-28

### 新增
- 在「版本与更新」中可选「空闲时自动更新」。本地服务每 5 分钟检查一次，关闭网页仍会检查。发现新版后等投递、跟进和其他操作结束，再自动安装并重启服务。
- 保留原来的启动时安装、仅提醒和手动检查模式。已有设置不会自动改变。空闲更新完成后，编辑过的网页会保留内容，保存后再刷新即可。

### 修复
- 修复部分直招岗位因详情页未展示工商全称而被跳过的问题。搜索卡、公司栏和招聘者栏的完整品牌需一致，点击前会再次核对。匿名代招、品牌截断或信息不一致时仍会跳过。

## [1.3.1] - 2026-12-28

### 修复
- 切换到自动更新或新版提醒时立即检查，避免旧缓存导致必须手动点「检查更新」才能看到新版。
- 页面保持可见时每 5 分钟检查一次。切回窗口时，距上次检查满 1 分钟就重新检查。连接失败后约 1 分钟重试。

### 优化
- 滚过页面顶部时，发现新版会在底部提醒一次。多个页面同时检查时只查询一次 Gitee。
- 自动模式仍在下次启动本地服务时安装，使用中只提醒，避免中断投递或丢失未保存的内容。

## [1.3.0] - 2026-12-28

### 新增
- 在「版本与更新」里预览新版功能、优化和修复。跨版本升级时，可以一次看完中间各版的变化。
- 管理台更新完成后，首次打开会显示本次更新说明。以后可在「版本历史」里随时回看。

### 优化
- 本机已有的版本记录支持离线查看。读取新版说明沿用现有 Git 权限，无需另配令牌。
- 更新说明暂时无法获取时，仍可检查版本并按原流程安装。

## [1.2.1] - 2026-12-28

### 新增
- 可以在管理台配置并测试自定义 AI 接口，支持 DeepSeek、兼容服务和本机模型。
- 通过 Git 安装的用户可以检查正式版、手动更新，或选择在下次启动时自动更新。
- 增加零基础图文教程和离线使用说明。

### 优化
- 招聘类型默认宽松筛选，也可选择严格、智能补判或不限制。
- 桌面报错保持在可见位置，支持定位出错字段、查看本次日志和核对发送进度。

### 修复
- 修复全国搜索范围不一致，以及部分首聊弹窗延迟导致组合招呼中断的问题。
- 分开显示文字和图片回执，区分图片未启动、发送失败和待核实，避免误判后重复发送。
- 修复海投占用时仍可同步跟进会话的问题，补充断连和会话失效提示。

## [1.2.0] - 2026-12-27

### 新增
- HR 跟进可读取全部会话，自动翻页、按招聘者去重，支持查看进度和取消。也可以只看最近 50 位。
- 确认名单后由本地服务执行跟进。关掉网页或跨过午夜仍可继续，管理台显示进度和预计剩余时间。

### 优化
- 每条消息都保存进度，服务重启后由你确认继续。回执不明确时停止，不自动重发。
- 发送前定位较早的会话，再次核对收件人和最新消息。

### 修复
- 修复消息中特殊符号和岗位名连续空格导致的误跳过，保留会话和消息编号校验。

## [1.1.0] - 2026-12-27

### 新增
- 可按谁先打招呼筛选 HR，支持与「从未回复」组合使用，并保存到跟进方案。
- 任务可选择每家公司只联系一人。识别 BOSS 已知提醒，并单独显示平台报告的数量和时间。

### 优化
- 翻页核对最早的有效消息，排除系统卡片。发起人不明时不纳入指定名单，发送每条文字或图片前再次检查。
- 按已确认联系的岗位统计进度。遇到平台上限会停止，遇到未知弹窗会暂停并在本机保留 14 天的排查记录。

### 修复
- 直接打开跟进页时先等登录检查完成，避免与会话同步争用浏览器。
- 等待页面就绪并核对延迟回执，恢复时检查原会话，避免重复招呼。

1.0.1 为未单独打标签的中间版本，相关变动已合并到 1.1.0 的发布说明中。

## [1.0.0] - 2026-12-27

### 新增
- 首次发布本地 Web 管理台，支持投递任务、AI 扩词后手动编辑、逐岗筛选、招呼模板、图片简历和 HR 跟进。

本标签沿用上游软件包版本，二开包从 1.0.1 开始单独编号。

# Upstream boss-job-agent

## [0.8.1] - 2026-11-29

### Docs & Community
- Added clean SVG architecture & workflow diagram (`assets/workflow.svg`) to both Chinese and English READMEs.
- Added `CHANGELOG.md` and structured GitHub Issue templates (Bug report & Feature/Platform request).
- Synced npm release (`dsh-boss-job@0.8.1`), GitHub Release, and DSH plugin marketplace entry.

## [0.8.0] - 2026-11-29

### Added
- **Safeguarded auto-greeting (`apply` / `boss_apply_plan` / `boss_apply_run`)**:
  - Dry-run preview by default; explicit `--confirm` / `confirm: true` required to click "立即沟通".
  - Automatic deduplication against `tracker.json` and page `data-isfriend` / "继续沟通" state.
  - Built-in daily cap (`safety.json`, default 30, hard max 50), 8–15s randomized delays, and instant circuit-breaker on CAPTCHA, platform daily limit, or session expiry.
- **AI-assisted HR recruiter chat (`chat inbox|read|reply` / `boss_chat_inbox` / `boss_chat_thread` / `boss_chat_reply`)**:
  - Same-origin inbox API + DOM fallback with automatic message triage.
  - Code-enforced **human-handoff gate**: hard-blocks automated replies whenever an HR asks about interviews, salary negotiation, WeChat/phone exchange, schedule/contract bottom lines, or rejection (unless explicitly overridden via `confirmHandoff`).
  - Append-only reply audit log (`~/.dsh-boss-job/chats/reply-log.jsonl`).
- **Safety quota command (`safety`)** to inspect and tune daily greet/reply caps and minimum apply score.
- Expanded `search.mjs` to preserve `securityId`, `lid`, and `encryptBossId` from the same-origin joblist API.
- Added `skills/boss-job/references/flows/phase5-apply-chat.md` and expanded MCP toolset to **16 tools**.

## [0.7.0] - 2026-11-29

### Added
- **Local candidate profile (`resume` / `boss_resume_get` / `boss_resume_set`)**: stores `resume.md` and structured `qa.json` strictly on local disk for resume-aware JD scoring and tailored opening messages.
- **Zero-dependency single-file interactive HTML report (`report.html`)**: offline filtering, search, sorting by score/salary/recruiter activity, expandable JD viewer, one-click greeting copy, and local applied/ignored marking with JSON export.
- **Daily incremental deduplication & tracker (`track` / `boss_track` / `--only-new`)**: persists seen/applied/ignored/interview statuses in `tracker.json`.

## [0.6.5] - 2026-11-29

### Added
- **China job-market career diagnosis (`phase05-career.md` + `references/knowledge/cn-job-market.md`)**: 4-persona triage (students/grads, 1–3 yr switchers, 3+ yr/gap, cross-city movers), city industry-cluster reference, hiring-channel guidance, and common hiring red-flag patterns.
- **Deterministic market stats engine (`market` / `boss_search.marketSummary`)**: computes salary medians, recruiter online ratio, experience/degree distributions, and risk signals (outsourcing, sales-like, trainee, wide salary spread, schedule risks) from live Boss Zhipin listings.

## [0.6.0] - 2026-11-29

### Changed & Fixed
- Renamed GitHub repository to `gro83j/boss-job-agent` while preserving npm package name `dsh-boss-job` for backwards compatibility with DSH and existing users.
- Added **Microsoft Edge** fallback alongside Google Chrome and wired up `CHROME_PATH`, `--chrome`, and `BOSS_JOB_PORT`.
- Fixed CLI/docs parity (`detail --input --limit`, `export --evaluation`) and dynamic `activeDays` filtering.
- Added `boss_filter` MCP tool and converted MCP pipeline (`boss_search` → `boss_filter` → `boss_detail` → `boss_export`) to file-backed path chaining to reduce LLM token usage.

## [0.5.1] - 2026-11-26

- Initial public release with zero-dependency CDP core, Skill + CLI + 7 MCP tools, and DSH bundle support.
