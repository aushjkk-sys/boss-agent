# boss-agent · BOSS 直聘求职助手

> **项目来源**　本仓库 [cccrobin/boss-agent](https://gitee.com/cccrobin/boss-agent) 基于原作者 **大肥鱼（[gro83j](https://github.com/gro83j)）** 的开源项目 [boss-job-agent](https://github.com/gro83j/boss-job-agent) 进行二次开发。
>
> 初始版本为上游 [v0.8.1](https://github.com/gro83j/boss-job-agent/tree/v0.8.1)（提交 [`b621a04`](https://github.com/gro83j/boss-job-agent/commit/b621a04bf141a1d2fe64590a455ac0e9c832654a)）。本仓库保留原始提交历史、版权声明和 [MIT 许可证](LICENSE)。
>
> 下方徽章及 `npx dsh-boss-job` 命令指向上游项目。要运行本仓库的代码，请在仓库根目录执行 `node src/cli.mjs --help`。

[![CI](https://github.com/gro83j/boss-job-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/gro83j/boss-job-agent/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/dsh-boss-job.svg)](https://www.npmjs.com/package/dsh-boss-job)
[![license](https://img.shields.io/npm/l/dsh-boss-job.svg)](LICENSE)
[![M8ven Live](https://m8ven.ai/badge/mcp/gro83j-dsh-boss-job-k7gna2)](https://m8ven.ai/mcp/gro83j/dsh-boss-job)

> [English README](README.en.md) · [更新日志 CHANGELOG](CHANGELOG.md) · npm 包与 DSH 插件名保留为 `dsh-boss-job`（无缝兼容已安装用户与 DSH 插件市场）

面向中国求职者的 Boss 直聘全流程开源 AI Agent——原生支持 **Claude Code / Cursor / Codex / DSH**，也可独立作为 CLI 使用。

![boss-job-agent 架构与五阶段工作流](assets/workflow.svg)

- **求职迷茫先摸底**：内置中国职场常识与避坑知识库，先做 4 类人群处境诊断与渠道校验，再直接抓 Boss 实时岗位出《真实行情对比表》（薪资中位数、经验学历门槛、HR 活跃占比、外包/销售风险信号）。
- **筛岗 + 简历对齐 + 交互式网页报告**：偏好访谈 + 本地 `resume.md` / `qa.json` → 真实 Chrome/Edge 每日增量采集 → 硬筛 + 简历感知打分 + 定制开场白 → 输出双击可打开的单文件 `report.html`。
- **可控自动打招呼 + AI 辅助跟 HR 沟通（默认预演，显式开启）**：支持按评分阈值或确认清单批量打招呼，以及读取 Boss 聊天收件箱由 AI 辅助回复；批量投递随机间隔 8～15 秒，保留**防重复投递、验证码熔断，以及面试/谈薪/隐私强制人工接管**。

## 本地 Web 管理台

在本仓库根目录使用 Node.js 20 或更新版本运行以下命令，无需安装额外依赖。

```sh
npm run web
```

打开 [本地管理台](http://127.0.0.1:3721/)。服务只监听本机回环地址。切换端口可运行 `node src/cli.mjs web --port 3722`，按 Ctrl+C 停止。

- **岗位筛选**　输入岗位方向和城市后按回车，可添加多个。招聘类型多选时，符合任意一项即可。修改条件会立即重筛当前批次，只有点击「保存偏好」才会写入 `preferences.json`。
- **月薪范围**　以 K 为单位，12 表示每月 12,000 元。默认按起薪筛选，含最低值、不含最高值。在「更多筛选」切换到「区间有交集」后，10–15K 也能匹配最低 12K，交集含端点。面议保留。
- **本地回测与搜索**　列表可切换最近 20 批本地搜索和报告。已有海投报告复用方向与类型标注。没有保存过偏好时，最新批次的方向和城市只用作初始草稿。回测不访问在线岗位。
- **搜索岗位**　登录专用浏览器后点击「搜索岗位」。默认使用岗位方向作为搜索词，可在更多筛选中改写。每组城市与搜索词默认读取一页，可改为 2～3 页，最多 12 组。可选「仅看未浏览过的岗位」，按本机历史去重。搜索和查看岗位不会调用 AI、投递简历或发送消息。
- **本机数据**　偏好、简历、搜索历史和投递记录沿用 `~/.dsh-boss-job/` 或 `BOSS_JOB_HOME`。简历支持 UTF-8 编码的 TXT、Markdown 和粘贴文本。收藏保存在当前浏览器的本地存储中，换端口或浏览器不会同步。导出 CSV 时，已勾选岗位优先，未勾选时导出当前标签页的全部结果。

### 任务中心 · 后台海投

1. 在专用浏览器登录 BOSS，打开 [任务中心](http://127.0.0.1:3721/#tasks)。填写工作城市和搜索关键词，多个值用逗号分隔。也可以点击「带入筛选条件」，然后单独修改任务。比如城市填「杭州，上海」，关键词填「Java 后端，Java 开发」，会按顺序搜索 4 组。
2. 按需选择招聘类型、月薪和招呼语。「更多筛选」可以单独设置岗位方向、起薪或区间交集、经验上限、活跃时间及排除词。默认使用本地规则，根据标题、标签和经验字段判断方向与招聘类型。没有选择招聘类型时接受所有类型，选择校招时也接受春招和秋招。投递前重新读取 JD 并核对岗位、公司、招聘者及筛选条件。
3. 「每组搜索页数」留空会自动翻页，遇到末页、空页或重复页切换到下一组。「本次投递数量」按发起沟通的尝试次数计算，跳过的岗位不计入。留空则运行到全部搜索结束、手动停止或平台叫停。投递间隔随机 8～15 秒，无本地每日上限。
4. 点击「核对并启动」查看范围和招呼语。**点击「确认启动海投」后，会在已确认的范围内自动搜索并联系真实招聘者，无需逐批确认。** 只发起首次沟通，不发送简历附件。平台默认模式不追加文案。随机模板、组合发送和 AI 招呼语要求 BOSS 自动招呼已关闭。任务中的选择不会覆盖全局招呼语设置。
5. 关闭管理台网页后，任务仍由本机 Node.js 服务执行。请保持电脑、服务和专用浏览器运行。在任务中心查看统计和最近 100 条记录，或点击「暂停」「继续投递」「停止」。暂停时已开始的沟通可能完成。停止后可以「复用条件」新建任务。

任务进度保存在本机数据目录的 `tasks/`。重启服务后需手动确认继续，登录会话和相关配置必须与原任务一致。任务会跳过已处理的岗位和已联系的招聘者。遇到 BOSS 沟通上限、验证、登录变化或无法核实结果时停止。结果不明的岗位保留「待核实」，程序不会自动补发。同一数据目录同时只运行一个海投任务，其他需要操作专用浏览器的功能请在暂停后使用。

**AI 可选。** 配置服务端环境变量 `DEEPSEEK_API_KEY` 后，可单独启用 AI 判断或 AI 招呼语。AI 判断会将岗位方向、标题、经验字段和去除联系方式后的 JD 片段发送给 DeepSeek，仅判断方向和招聘类型，判断失败会停止。AI 招呼语还会发送本地简历片段，生成失败时使用备用模板。外部调用可能产生费用。使用本地规则和平台默认或模板招呼语无需密钥。

任务中心和一键海投都会跳过无法核实实际雇主的匿名代招岗位，在执行记录中注明原因，继续处理下一岗。跳过时不会联系招聘者，也不计入投递尝试次数。若岗位、招聘者或具名公司的信息不一致，仍会停止并提示核对。

### 一键海投

1. 在「岗位筛选」选择 BOSS 搜索批次或真实筛选报告。打开管理台时优先选择最新的非回测批次。搜索卡片按当前条件初筛，不要求 AI 或简历评分。已分析报告会复用之前的判断。
2. 在「符合条件」中勾选岗位，可跨页选择。不勾选时按当前排序使用这一批全部符合条件的结果。点击「一键海投」预览。「本次最多」留空会处理名单中全部可投岗位，填写正整数可缩小本次范围。展开「跳过或暂缓」查看已投递、同一招聘者等原因。
3. 核对名单、公司、薪资和招呼语后点击「确认投递」。这会在 BOSS 上真实发起首次沟通，不发送简历附件。回测数据只能预演。默认使用平台招呼，也可提前配置模板、组合或 AI。选择 DeepSeek 时预览展示备用模板，确认后才会使用简历和实时 JD 片段生成文案。
4. 保持页面打开，查看逐岗记录。每个岗位处理完随机等待 8～15 秒再核对下一岗。BOSS 提示沟通上限、操作频繁或安全验证时，整批停止。暂停或离开页面后不再启动下一岗，刷新后需手动继续。停止后不会自动重试，已经发出的消息无法撤回。结果不明时请先到 BOSS 核实。

本地只统计今日尝试次数，旧的每日上限设置会被忽略。预览有效期为 10 分钟，确认后连续空闲 30 分钟或跨本地自然日需重新预览。切换账号、修改招呼语、遇到登录失效或平台安全提示时需要重新核对。不会自动把预览外的岗位补入名单。

### HR 跟进

打开 [HR 跟进](http://127.0.0.1:3721/#followups)，使用已登录的专用浏览器。跟进只针对已有会话，无需切换 BOSS 首次招呼语开关。

1. 点击「同步会话」读取 BOSS 最近一页，最多 50 位。默认选择范围为我方发出消息后已等待 24 小时且 HR 未回复的会话。将小时数改为 0 可取消等待。已读的普通回复需手动开启选择，面试、薪资、简历请求、未读消息等留给本人处理。
2. 按 HR、公司或岗位搜索并勾选，或点击「全选可跟进」。「未回复」表示最后一条消息由我发出。「从未回复」还会核对双方沟通状态和分页聊天历史，排除曾回复过的 HR 和历史无法核实的会话。平台自动插入的职位卡片和竞争者 PK 提示不算回复。首次进入该筛选会重新同步，请在核对完成后勾选，等待时长仍然生效。固定模板只发第一条，随机模板为每位 HR 选择一条，组合发送按顺序分条发送 2～3 条。模板支持 `{岗位}`、`{公司}` 和 `{城市}`。点击「保存方案」才会写入本机 `followups.json`。
3. 点击「预览跟进消息」核对收件人、原消息、文案和跳过原因。AI 定制需要 `DEEPSEEK_API_KEY`，点击「生成并预览」会将岗位名称、公司和城市发送给 DeepSeek，可能产生费用。简历和聊天记录留在本机。
4. 点击「确认发送」才会逐条发出真实消息。跟进消息默认至少间隔 10 秒，可设为 3～60 秒。跟进和聊天回复合并统计，不设本地每日上限。可暂停、继续或停止，已经点击发送的消息无法撤销。切换管理页面会暂停，关闭页面后不会在后台继续推进。

发送前重新检查登录账号、招聘者、岗位、最新消息和草稿。「从未回复」名单每条发送前还会再次核对回复历史。已有相同文案或出现新回复时跳过。点击前在 `chats/followups/` 记录文案摘要，只有聊天页回执与会话列表一致才标为成功。结果不明时停止并保留「待核实」，请在 BOSS 原会话检查，程序不会自动补发。

### 招呼语设置

打开 [个人管理 · 招呼语设置](http://127.0.0.1:3721/#greetings)，或从岗位详情进入预览。保存后，使用相同数据目录的 CLI 批量投递和 MCP 逐岗沟通会在下一轮读取 `greetings.json`。管理台的预览、检测和保存都不会联系招聘者。

| 模式 | 首次沟通时的行为 |
| --- | --- |
| 平台默认 | 初始选项。只点击一次「立即沟通」，由 BOSS 当前设置决定是否发送招呼语。旧报告中的文案不会再发一次。 |
| 模板随机 | 从 1–20 条模板中选一条。每条限 200 字，支持 `{岗位}`、`{公司}`、`{城市}`。岗位和模板库不变时，预览和执行的选择一致。 |
| 组合发送 | 勾选 2～3 条不同的模板，按勾选顺序分条发送。用上下箭头调整顺序，最短间隔可设为 3～60 秒，默认 5 秒。右侧按实际顺序预览。 |
| AI 智能 | 默认由当前 Agent 根据本地简历和 JD 写一条。管理台可预览本地报告中的已有文案。无可用文案时，在发送前改用一条备用模板。 |

模板、组合和 AI 模式需要先到 BOSS 网页端「头像 → 消息通知 → 设置打招呼语」关闭「启用招呼语」。管理台可只读检测开关，不会代改。每次执行前重新确认，开关开启或状态未知时停止。仅在确认是原岗位的空白首聊框时才会发送自定义文案。已有消息、页面跳转或发送结果不明时停止，不补发。

组合模式可以使用「添加并选用两条组合示例」快速起草。每次首聊仅计一个岗位，要求搜索记录可识别招聘者。程序会校验变量替换后的全部消息，逐条记录发送尝试并核对回执。每条确认后至少等待设定的间隔，核对账号、开关、原会话和最近消息后才继续。遇到回复、输入框已有草稿、设置变化或无法核实的状态时停止，不补发。投递记录会保留已确认条数。预演结果的 `greetingMessages` 按发送顺序排列，`intervalSeconds` 为最短间隔。

各投递入口共用进程锁。点击前按岗位和可识别的招聘者记录首次尝试，结果不明会保留 `pending`。导入旧状态或切换模式不会清除 `first-contacts/` 里的记录。请按账号分开设置 `BOSS_JOB_HOME`。

如需独立生成，可在启动进程的环境中配置 `DEEPSEEK_API_KEY`，再在 AI 模式选择 DeepSeek API。可用 `BOSS_JOB_DEEPSEEK_MODEL` 指定模型。只有主动点击「生成预览」或使用该来源授权实投时，才会将简历片段、职位名称和 JD 片段发给外部服务，可能产生费用。常规预演不调用外部模型。请先检查简历中的隐私信息。

## 核心特性

- **多宿主开箱即用**：一套零依赖核心，同时提供 **Skill**、**MCP Server（19 个工具）** 和 **CLI**，支持 Claude Code、Cursor、Codex、DSH 与任意 MCP 客户端。
- **零第三方依赖 & Chrome/Edge 通吃**：纯 Node.js ESM（≥ 20），不装 Playwright / Puppeteer，不依赖额外大模型 API Key。
- **中国特色求职诊断 + 行情统计**：内置城市产业带对照、国央企/考公渠道分流、招聘黑话避坑表，配合 `market` / `marketSummary` 用实时数据帮用户拍板。
- **简历感知打分 + 单文件交互式 HTML 报告**：离线打开 `report.html` 即可筛选、排序、展开 JD、一键复制定制开场白并标记「已投/忽略」；支持 `--only-new` 每日增量去重。
- **安全可控的自动打招呼（`apply` / `boss_apply_*`）**：默认只读预演，传 `--confirm` / `confirm: true` 才执行；自动跳过本地已投和页面显示「继续沟通」的岗位，投递随机间隔 8～15 秒，遇安全验证或平台上限立刻停止。
- **带“人工接管闸门”的 AI 陪聊（`chat` / `boss_chat_*`）**：读取收件箱后自动把 HR 消息分成「常规寒暄 / 索要简历 / 需人工接管」三类；**凡涉及约面试、谈薪资、要微信/电话、确认单休外包或不合适，代码层自动拦截发消息，绝不替你乱拍板**。

## 海投筛选

本地 Skill 默认按海投处理筛岗请求。可以直接说「帮我筛杭州 Java 后端，实习、校招、社招都看，只回测」。仅按方向、指定的招聘类型和明确限制筛选。除非你要求，否则院校、年限、届别、英语、出差、外包和简历分数都不拦截。只指定搜索城市时按列表城市筛选。可以另行限定实际常驻地。

宿主 Agent 读完整 JD 后提供分类。将 `matching` 设为 `{"mode":"broad","directions":["Java 后端"],"jobTypes":[]}`，传给 `boss_filter`、`boss_export` 与 `boss_auto_start`。空类型表示不限，多选取并集。校招包含春招、秋招。详情见 [海投规则与判断示例](skills/boss-job/references/flows/broad.md)。

命令行复用已有分类文件。下列命令只生成回测报告与预览。

```sh
node src/cli.mjs export --input details.json --evaluation eval.json --mode broad --directions Java后端 --simulation-only --out ./tmp/preview
node src/cli.mjs apply --input ./tmp/preview/report.json --limit 30 --json
```

`eval.json` 以岗位 ID 为键。每项含 `matchedDirections`、`jobTypes`、`shouldApply` 和 `reason`。按需加 `--job-types 实习,校招`。海投中的 `experienceMonths` 只记候选人经历，用户明确限制岗位要求年限时才设置 `maxRequiredMonths`。报告显示全部符合项，预览另列符合数和受本次指定数量影响的暂缓数。回测报告不允许真实执行。

旧清单与未传模式的底层调用沿用原来的精准评分方式。逐岗海投使用同样的授权和安全检查，将下文的最低分与风险否决条件替换为本轮的海投规则。

## 本仓库新增功能 · 逐岗自动沟通

让宿主 Agent 对照简历逐条评估完整 JD。你可以先说「用这份 details.json 做预演，4 分起，最多 5 个岗位，只看结果，别联系 HR」。预演不会打开岗位页面、点击按钮或增加投递次数。

1. 将宿主的 MCP 启动命令设为 `node`，唯一参数填本仓库 `src/mcp.mjs` 的绝对路径，加载 [本地 Skill](skills/boss-job/SKILL.md)。下方上游 npm 安装命令不含此改动。AI 判断由宿主提供，单独启动 Node.js 只会等待调用。
2. 在仓库根目录用 `node src/cli.mjs resume import --file resume.md` 导入你同意用于匹配的简历，核对偏好。用 `boss_detail` 取得含完整 JD 的清单。真实沟通还要先执行 `node src/cli.mjs login` 并扫码登录。
3. 宿主用 `boss_auto_start` 锁定一份清单、最低分和总上限，默认预演。只有你明确授权本轮直接联系时，宿主才能在开始时传 `confirm: true`。服务端信任宿主传来的授权，无法独立核验你的原话。预演不能中途升级。
4. 宿主对每条 JD 调用 `boss_auto_decide`。精准模式要求 AI 明确同意、达到分数线、提供理由且风险列表为空。海投沿用本轮方向和招聘类型。通过本地筛选、去重和页面核对后，按清单顺序联系符合条件的岗位。若 `needsGreeting` 为真，宿主可在判断时附带一条 `greeting`。首次沟通使用已保存的招呼语设置，不追加回复或附件。

任务只在同一个 MCP 进程中有效，最长 30 分钟，跨日、达到上限或异常时停止。使用 `boss_auto_stop` 可取消余下任务，已开始的操作可能完成。点击结果不明时会占用一个名额并标为 `pending`，请人工核实，勿重复联系。详见[调用示例与停止条件](skills/boss-job/references/flows/auto-apply.md)。

## 快速安装

环境要求：**Node.js ≥ 20** + 本机 **Google Chrome** 或 **Microsoft Edge**。

### 1. Claude Code（推荐）

```bash
npx dsh-boss-job setup --host claude
claude mcp add boss-job -- npx -y dsh-boss-job mcp
```

### 2. Cursor / Codex

```bash
npx dsh-boss-job setup --host cursor   # 或 --host codex
```

将打印出的 MCP JSON 加入宿主配置：

```json
{
  "mcpServers": {
    "boss-job": {
      "command": "npx",
      "args": ["-y", "dsh-boss-job", "mcp"]
    }
  }
}
```

### 3. DSH（DeepSeek Harness）插件市场一键安装

```bash
dsh plugin --profile desktop add dsh-boss-job
```

### 4. 直接作为 CLI 使用

```bash
npx dsh-boss-job doctor
npx dsh-boss-job login
npx dsh-boss-job resume import --file resume.md
npx dsh-boss-job search --queries "产品经理,AI产品" --cities "杭州,上海" --only-new
npx dsh-boss-job market --input <search.json>
npx dsh-boss-job filter --input <search.json>
npx dsh-boss-job detail --input <filtered.json> --limit 15
npx dsh-boss-job export --input <details.json> --evaluation <eval.json>
npx dsh-boss-job apply --input <report.json> --limit 10           # 只读预演
npx dsh-boss-job apply --input <report.json> --limit 10 --confirm # 确认后执行打招呼
npx dsh-boss-job chat inbox --unread-only                         # 查看未读 HR 与分流提醒
npx dsh-boss-job safety                                           # 查看今日统计和最低投递分
```

## CLI 命令一览

| 命令 | 作用 |
| --- | --- |
| `doctor` | 自检 Node、Chrome/Edge、端口、数据目录与登录态 |
| `login [--timeout 5] [--chrome <path>]` | 启动专用浏览器并等待登录（校验 `wt2` cookie 与页面登录态） |
| `resume [show\|import --file <path>]` | 查看或导入本地简历（`resume.md`）与问答底稿（`qa.json`） |
| `search --queries "A,B" --cities "城A,城B" [--only-new]` | 多城市 × 多关键词搜索，支持每日增量去重 |
| `market --input <search.json> [--json]` | 离线统计各方向薪资中位数、经验/学历门槛、在线占比与风险信号 |
| `filter --input <jobs.json> [--json]` | 按 `preferences.json` 做确定性硬筛 |
| `detail --input <filtered.json> [--limit 15]` | 批量抓 JD 详情（2.5–4.5s 限速，遇风控自动熔断） |
| `export --input <details.json> [--evaluation <eval.json>]` | 同时输出 `report.md`、`report.html` 与 `report.json` |
| `track [--list] [--status applied --ids a,b] [--import <file>]` | 管理本地岗位追踪状态 |
| `apply --input <report.json> [--limit 10] [--confirm]` | 默认预演待投清单；加 `--confirm` 执行可控打招呼投递 |
| `chat <inbox\|read\|reply>` | 读取 Boss 收件箱与消息记录，或发送受人工接管保护的回复 |
| `safety [--min-score 3.5]` | 查看今日统计和投递间隔，可调整最低投递分 |
| `setup [--host claude\|cursor\|codex\|dsh\|auto]` | 安装 Skill 并输出 MCP 接入配置 |
| `mcp` | 以 MCP stdio server 运行 |

## MCP 工具（19 个）

- **环境与登录**：`boss_doctor` · `boss_login`
- **偏好与简历**：`boss_prefs_get` · `boss_prefs_set` · `boss_resume_get` · `boss_resume_set`
- **采集与筛选**：`boss_search` · `boss_filter` · `boss_detail`
- **追踪与报告**：`boss_track` · `boss_export`
- **可控投递**：`boss_apply_plan` · `boss_apply_run`
- **逐岗自动沟通**：`boss_auto_start` · `boss_auto_decide` · `boss_auto_stop`
- **HR 沟通辅助**：`boss_chat_inbox` · `boss_chat_thread` · `boss_chat_reply`

## 数据隐私、风控边界与免责声明

- **本地存储与模型处理**：项目默认将数据保存在 `~/.dsh-boss-job/`（可通过 `BOSS_JOB_HOME` 覆盖）。宿主调用工具读取简历、JD 或聊天记录时，内容可能被送到宿主使用的云端模型。请按需脱敏。
- **默认安全只读，写操作显式可控**：打招呼与发消息默认只做预演，必须由使用者显式确认执行。投递间隔为随机 8～15 秒，组合招呼和 HR 跟进各自使用已保存的间隔。触发安全验证时停止，敏感议题转人工处理。
- **合规提醒**：本项目仅供个人求职辅助使用，请遵守 Boss 直聘用户协议，合理控制频率；因高频或违规自动化操作产生的账号风控风险由使用者自行承担。

## 开发与贡献

```bash
npm test                 # node:test 零依赖单元测试
node src/cli.mjs --help
```

本仓库的改动请在 [Gitee 项目](https://gitee.com/cccrobin/boss-agent) 反馈。原版相关问题请前往 [上游项目](https://github.com/gro83j/boss-job-agent)。

## License & 致谢

- [MIT License](LICENSE)
- 入口分流方法论参考了 MIT 许可的 [career-coach](https://github.com/Jeff-Kazzee/career-coach)。
