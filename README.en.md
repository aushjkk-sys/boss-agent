# boss-agent · Job search assistant for BOSS Zhipin

> **Project origin**　[cccrobin/boss-agent](https://gitee.com/cccrobin/boss-agent) is a fork of [boss-job-agent](https://github.com/gro83j/boss-job-agent), originally created by **大肥鱼 ([gro83j](https://github.com/gro83j))**.
>
> This fork started from upstream [v0.8.1](https://github.com/gro83j/boss-job-agent/tree/v0.8.1) at commit [`b621a04`](https://github.com/gro83j/boss-job-agent/commit/b621a04bf141a1d2fe64590a455ac0e9c832654a). It retains the original commit history, copyright notice, and [MIT license](LICENSE).

[中文文档](README.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)

## Run this fork

**First install on Windows**　Ask the person sharing the project for [一键安装.bat](一键安装.bat). This is the only file you need. Extract it first if it came in a ZIP. For a private repository, accept your Gitee invitation before running the script.

1. Double-click `一键安装.bat`. If Git or Node.js is missing, press `Y` when prompted to install it with WinGet. If WinGet is unavailable, use the download address in the console, then run the script again.
2. If Git prompts you to sign in, use a Gitee account with repository access. The script clones `master` into `%LOCALAPPDATA%\BossAgent` and runs `一键启动.bat`. Keep the console open while using the dashboard.
3. Double-click the same installer again to reuse that checkout. The version menu in the dashboard controls updates. If you already have a project folder, use the launcher below.

We recommend Node.js 24 and Chrome or Edge. Node.js 20 can still use an existing JSON profile.

**Windows**　Double-click `一键启动.bat` in the cloned or extracted project folder. The default browser opens when the dashboard is ready. Keep the terminal open while using the dashboard. Double-click again to reopen the same running dashboard. For desktop access, create a shortcut and leave the script in the project folder.

**Command line**　If you already cloned the source, run the last command from the repository root. Use `node src/cli.mjs web --open` to open the browser automatically.

```sh
git clone https://gitee.com/cccrobin/boss-agent.git
cd boss-agent
npm run web
```

Open the [guide](http://127.0.0.1:3721/#guide) or the [task center](http://127.0.0.1:3721/#tasks). Sign in with the dedicated browser and check your online profile. For bulk applications, we recommend **AI 只提关键词** (AI keyword extraction only). Open [AI settings](http://127.0.0.1:3721/#ai) first, then click **用 AI 提取一次** in the task center and check the suggested roles and hiring types. Choose **不用 AI** to use local rules without a model. Preview one job with a platform greeting before scaling up. Confirming the plan contacts real recruiters. The dashboard can run without an AI host.

## Local storage in this fork

The dashboard, CLI and MCP share the data directory at `~/.dsh-boss-job/` or `BOSS_JOB_HOME`. Use a separate directory for each account. With built-in SQLite available, the first read of old records or the first save automatically migrates tracked jobs, delivery receipts, manual applications, interview timelines, tasks, follow-up history and duplicate-send protection to `boss-agent.sqlite`. Settings, résumé files, snapshots, reports and logs keep their existing formats.

Close older instances before upgrading. Check **使用说明 → 排查日志** for the active storage mode and initial import counts. Original files remain as an unchanged snapshot. Runtimes without SQLite can continue using an unmigrated JSON profile. After migration, use a SQLite-capable runtime for every entry point. The program blocks operations if an existing database becomes unavailable.

For a backup or a move, stop the service, agent and dedicated browser, then copy the entire data directory including `boss-agent.sqlite.ready`. Before resuming, reconcile any messages sent since the backup. Avoid running pre-migration versions against that directory.

## Features inherited from boss-job-agent v0.8.1

The [original release](https://github.com/gro83j/boss-job-agent/tree/v0.8.1) by 大肥鱼 (gro83j) provides the CLI, Skill, 16 MCP tools, a dedicated browser session, market analysis, multi-city search, profile and résumé management, filtering by days since recruiter activity, host-assisted scoring, and offline reports. It also provides previewed batch greetings, 8–15 second randomized delays, daily limits, deduplication, chat assistance, and manual review of sensitive topics.

![boss-job-agent architecture and workflow](assets/workflow.svg)

## Changes in cccrobin/boss-agent

This fork adds the Web dashboard, broader matching, an optional salary overlap filter, background tasks, per-step AI controls, custom greeting sequences, batch follow-ups and cross-job recruiter deduplication. It keeps the daily counters and platform safeguards and removes the local daily limits. Three new per-job MCP tools bring the total to 19.

### Update checks in v1.3.1

Selecting automatic updates or notifications checks for a new release immediately. Visible dashboards check every five minutes. Returning to the window triggers another check if at least one minute has passed. Automatic installation still occurs only on service startup, so work in progress is preserved. Manual mode only checks when requested.

### Release notes in v1.3.0

Open the version button and select **版本历史** to browse the fork's Chinese release history offline. **查看更新** previews all changes between the installed version and the new stable tag using your existing Git access. After a dashboard upgrade, the first visit shows the changes once. The v1.2.1 dashboard can show only a version number before installation. Preview is available for future upgrades from v1.3.0.

### Background follow-ups in v1.2.0

Choose **全部会话** to load older conversations. The dashboard reads all available pages, removes duplicate recruiters and lets you review the recipients and messages together. Confirm once to run the approved list in the local Node.js service. Keep the computer, service and dedicated browser running. You can close the dashboard. Open **任务中心** or **HR 跟进** to see progress. After a service restart, check the original account and choose **继续** to resume. The latest plan and progress stay in your local data directory.

The December 27, 2026 live test read 253 conversations across three pages. One launch sent a single message to each of three selected recruiters on pages 2 and 3 in 34.024 seconds. The dashboard was closed after the first confirmation. Server history matched all three messages. A separate accelerated simulation processed 1,000 mock conversations in one run with zero duplicates.

In a second live test on December 27, the dashboard selected the 100 longest-waiting eligible conversations out of 140. The one-time wait was 11 hours, with a minimum 10-second gap. The first run finished in 24 minutes 8 seconds with 95 sends and five skips, without pausing or restarting. One recruiter had already replied. Four checks failed because the page displayed punctuation or consecutive spaces differently from the inbox.

After fixing the comparisons and restarting the local service once, a separate run sent to those four recruiters and the next eligible contact in 1 minute 7 seconds. Total elapsed time including the gap was 28 minutes 3 seconds. Server history confirmed one message per recipient across 100 distinct recruiters. One replied by 13:45:48 China time. Observation times ranged from 14 seconds to about 28 minutes. The dashboard keeps the approved list fixed and does not automatically replace skipped contacts.

### Recruiter follow-ups in v1.1.0

In **HR 跟进**, choose **仅我先发** to exclude conversations started by recruiters. Add **从未回复** to keep only recruiters who have never replied. You can also choose **仅 HR 先发** for conversations started by recruiters. **不限** keeps the original behavior. Click **保存方案** to remember your choice of initiator.

The dashboard checks the earliest message across chat history pages, ignoring platform job cards and PK notices. When you select an initiator, it excludes conversations with incomplete or ambiguous histories and checks the initiator again before each text or image.

### BOSS contact notices in v1.0.1

The dashboard separates local attempts from the most recent count and time shown by BOSS. Attempts on other devices may be missing locally. If no number was displayed, the dashboard shows an unknown count. The worker never infers the remaining allowance from either value.

The worker watches for short-lived alerts before clicking. It can acknowledge a recognized informational reminder, checks the current receipt on a final contact, and stops sending when BOSS reports exhaustion. Unknown dialogs pause the task. Inspect the dedicated browser and the text, buttons and available screenshots in <code>logs/notices/</code> before resuming. Review these files before sharing them. The original click is never retried. A platform greeting interrupted by a dialog can be reconciled with a fresh outgoing message for the same job and recruiter.

### Diagnose a failed action locally

Open **使用说明 → 排查日志** in the dashboard. Select a recent issue to inspect its steps, or switch to **全部操作** for filtering reasons and duplicate counts. A pending send may already have reached the recruiter. Check the original chat and the local delivery record before taking any action. An HTTP 200 upload alone does not confirm delivery.

- **复制给本机 AI** copies read-only instructions with the local directory, trace and task identifiers. The dashboard does not send logs to a model. An assistant that uses a remote model may transmit the data it reads.
- **复制反馈详情** copies the operation timeline, version and error details. Review the text before sharing it. Business names, recruiter information, identifiers, paths and error messages are unmasked. The logger does not collect full network payloads, cookies or résumé files as inputs.
- Files are stored in `~/.dsh-boss-job/logs/` or `$BOSS_JOB_HOME/logs/`. Each `boss-YYYY-MM-DD.jsonl` file uses the local calendar date and contains one JSON event per line with a UTC timestamp. The first write each day keeps the last 14 calendar days of diagnostic files. This does not change delivery records or reconstruct earlier events.

Run these read-only commands from the project root. Substitute a trace prefix or the complete task ID from the page. Both readers scan up to the latest 4 MiB and return at most 250 records. Open the files directly for older events.

```bash
node src/cli.mjs logs --errors --limit 20
node src/cli.mjs logs --trace a1b2c3d4 --json
node src/cli.mjs logs --run 12345678-1234-1234-1234-123456789abc --limit 250
```

### Recruiter activity and résumé images

The fork adds **仅在线** (online now) and **今日活跃** (active today, including online) to the original day-based filter. Open **更多筛选** in job search or the task center to choose a status, 3, 7, 30 or a custom number of days. A missing card badge is checked on the live job page. When a filter is active, unverifiable or out-of-range recruiters are skipped.

Save one PNG or JPEG in **我的简历** (5 MB, 24 megapixels, up to 16,000 pixels per side). The browser re-encodes the image without the original name or EXIF data. The local file `resume-image.bin` is excluded from AI requests. Review personal information before sharing.

For a task or one-click application, opt in to send one picture after a verified new outgoing greeting. If there is no greeting, the recruiter has replied, or the picture control is unavailable, the image is skipped. In **HR 跟进**, append a picture after the text or choose image only without AI. Each image counts as a message. Check the preview and recipients before confirming.

The dedicated Chrome window briefly opens a chat tab. Let the connection settle and leave the conversation and draft untouched while the app selects the approved file through the chat toolbar. A preview or completed upload alone cannot confirm delivery. The app checks the delivery indicator, then matches the message ID, timestamp, sender, recipient and image type against the inbox and server history.

Plans bind to the approved image digest. Replacing or deleting the file invalidates those plans. In one data directory, all three paths share a single attempt per recruiter and image. An uncertain image is never resent. Only an independently verified, unchanged conversation can proceed to the next recipient under the error policy. A confirmed first contact still counts as successful.

### Excluding jobs

Expand **不投哪些** in **岗位筛选** or **任务中心**. All fields start empty. Enter comma-separated terms to exclude employers, locations, industries, or words in job titles, tags and descriptions. For example, search nationwide and enter 上海 under 工作地点 to skip Shanghai. The general keyword field checks the title, tags and job description. Use the title-only field when a term in the description should have no effect.

Any match vetoes an application before AI review or contact. Matching is literal and case-insensitive, so 外包 also matches 非外包. The dashboard checks available search fields first and checks the live posting again before contact. It cannot infer undisclosed details. Review the matched terms under **已筛除** or in the task log. Save preferences on the job list to reuse them. Changes inside a task apply only to that task.

### Hiring type filters

Open **类型筛选** in **岗位筛选** or **任务中心**. Choose **宽松** (default) to keep unclassified listings and reject detected conflicts. **严格** also rejects unknown types. **不限制** ignores hiring type, as does leaving the type selection empty. All other filters and duplicate checks still apply. Selecting **校招** includes spring and autumn campus recruiting. Save preferences on the job list or change the setting for one task. Existing paused tasks retain the previous strict behavior.

**智能补判** sends the title, experience field and a job description excerpt to the configured model only for unknown types after you confirm an application run. It may cost money. An inconclusive result skips the job. A failed request skips that job and counts as one error. Full JD review reuses its own classification. The local-only and keyword-only presets switch this option back to **宽松**. Logs separate conflicting types from missing ones.

### Choosing an AI mode

**AI 只提关键词** is the recommended mode for bulk applications. Each fresh extraction keeps the original role terms after separating hiring types. The selected model receives only your search terms and suggests short aliases, translations or abbreviations. The dashboard removes redundant title variants and keeps any title you explicitly entered, such as `Java后端工程师`. Paging through jobs or reusing a selection does not repeat extraction. Add separate search terms to expand the BOSS query.

Once extraction finishes, **岗位方向筛选词** labels original terms, AI suggestions, locally shortened suggestions and manual additions. Open **查看 AI 原始返回词** to see what the model returned. Click × to remove any term. To add terms, separate them with commas and press Enter or click **添加**. Use + to restore a removed original term. Keep at least one term. **恢复提取结果** restores the initial selection. Reused tasks keep the saved selection, including any deletions. Edits update the plan without another AI request or a change to the BOSS search terms.

With **不用 AI**, fixed rules identify hiring types and use the remaining text as the role. For example, `agent实习` yields the role `agent` and the hiring type `实习` (internship). Add `智能体` manually to match that Chinese term as well.

Choose **AI 逐岗读 JD** when the role or hiring type is only clear in the job description. **全程 AI** adds keyword extraction and résumé-based AI greetings. These steps can be switched independently. Mode changes show data-sharing and greeting reminders without making a model request. Template greetings substitute the complete job title for `{岗位}`.

### Agent internships on December 27, 2026

**Live tests of the contact notices.** Three dashboard runs using the search term `agent实习` made 84 attempts. We verified 82 distinct outgoing messages to 82 recruiters at 78 displayed company names. The first run confirmed 61 contacts with three resumes during development. The second confirmed 17 before a click on a page that had not finished initializing. After adding a page readiness check, the final run confirmed four more and stopped automatically at the platform limit. Two attempts had no verified receipt and remain reserved. BOSS showed 150 contacts while the local counter showed 152 attempts, including 68 recorded before these tests.

On this account, the reminder appeared before starting the next conversation after 120 contacts. Choosing 好 completed that contact without a second click on the job. A new attempt after 150 contacts produced a hard limit.

**Offline Web replay.** We simulated the platform using the observed dialogs. With one contact per company enabled, a single start read 180 listings over six pages, skipped 16 duplicate employer entries and confirmed 150 distinct displayed companies without a pause, resume or repeat send. A separate replay starting with 68 previous contacts acknowledged the 120 reminder and stopped at the 150 limit in a single task. No live run started with the full daily allowance available.

**Updated default.** Three direct DeepSeek calls and one dashboard extraction used only `agent实习` with the revised prompt. All four returned both `agent` and `智能体`. One also returned `AI agent`. None added an engineering title. The software has no built-in translation for this pair, and other results may vary. Replaying the three long terms from the earlier test below produced `agent` and `智能体` after local processing, matching 64 of the same 81 titles, up from 3. These checks made no new recruiter contacts.

#### Live comparison before the change

**Live test of the keyword editor.** Both groups searched nationwide for exactly `agent实习`. One DeepSeek request took 396 ms and returned `agent工程师`, `Agent开发工程师`, `智能体开发工程师` and the internship type. Group A kept all suggestions. For B, the tester reused A’s settings, manually added `agent` with the + button and removed the three suggestions. This made no further model calls.

| Role filter | Listings scanned | Confirmed contacts | Task time | Stop reason |
| --- | --- | --- | --- | --- |
| A · Unedited suggestions | 90 across 3 pages | 3 | 41 s | Reached page limit |
| B · Manually kept only `agent` | 30 on page 1 | 5 | 1 min 31 s | Reached contact limit |

Each task started once in the dashboard with a three-page limit, five attempts, local filtering and the platform greeting. There were no attachments, interruptions or unconfirmed sends. Times exclude extraction. The contact counts differ, so the times do not measure relative speed.

- **Same-title replay.** Filtering the same 81 distinct listings from A by title and internship type produced 3 matches for A and 64 for B. The 61 additional matches included `Agent 应用实习生`. In a separate offline replay, adding `agent` while retaining all three suggestions also matched 64 titles. This measures title coverage only. The replay used no tags, experience fields or job descriptions.
- **Post-run checks.** All five jobs contacted in B appeared in A’s results and were filtered out. All eight conversations had different recruiters. The eight listings were internships with Agent development, product or evaluation work. Two listings from one company had identical titles and descriptions, leaving seven distinct descriptions.

#### Earlier checks and live runs that day

**Single-input dashboard check.** With only `agent实习` entered, local extraction and DeepSeek each returned the role `agent` and the hiring type `实习` on one attempt each. Neither added `智能体`. The AI extraction endpoint took 391 ms. No result was edited and no application task was launched.

**Separate prompt check.** We ran `deepseek-flash` three times per prompt with the same input, `agent实习`. Both the original prompt and a variant requiring common Chinese and English equivalents returned exactly `agent` and `智能体` together once in three attempts. The other two original responses added a development specialization. The other two variant responses returned only `agent`. This small sample does not establish an improvement. These six checks were separate from the dashboard check and live tasks. The default prompt and role-preservation rules changed later.

**Manually expanded inputs in the original live runs.** The tester entered both `Agent 实习` and `智能体 实习` up front. The presence of `智能体` in both results provides no evidence of automatic translation. The same account ran two nationwide tasks. Each took one dashboard launch to complete 30 of 30 first contacts. Neither required a restart or had duplicate skips or unconfirmed sends. Task time includes search, page checks, waiting and contact. AI extraction took place before launch and is timed separately.

| Mode | AI extraction | Task time | Contacts on pages 1 + 2 | Filtered out | Left in queue |
| --- | --- | --- | --- | --- | --- |
| AI off | None | 7 min 37 s | 27 + 3 | 8 | 22 |
| AI keywords only | 1 call, 564 ms | 7 min 51 s | 25 + 5 | 11 | 19 |

- Both runs filtered locally for the roles `Agent` and `智能体` and the internship type. The second run used the model output unchanged. Both runs applied no salary, experience or recruiter activity limits and sent no extra templates, images or attachments.
- Only the first query, `Agent 实习`, ran on BOSS. All 60 contacted titles contained both “Agent” (case-insensitive) and “实习” and passed a title-only recheck with just those terms. Changing the search query could change the search results.
- Both tasks reached their target on page two of the first query. The two sets of 60 listings shared only 15 job IDs. The first run excluded four role mismatches, two missing or mismatched internship labels and two missing company details. The second excluded two, seven and two respectively. Job and recruiter IDs matched 60 distinct conversations, each showing the default BOSS greeting at verification time.
- A post-run review of all 30 job descriptions in the second batch found 26 clear matches (86.7%) across Agent development, product, applications, evaluation and infrastructure. Three had partial relevance. One quantitative finance role used an Agent only as a coding aid. The first batch had only a title review. The different samples preclude an accuracy ranking or attributing the time difference to AI. No platform warnings appeared. Future runs may still trigger verification.

### Observations from December 26, 2026

Each run below ended with 30 verified first contacts. Active time adds the individual tasks. Elapsed time includes investigation and recovery between them.

| Search and method | Greeting | Active | Elapsed | Interruptions |
| --- | --- | --- | --- | --- |
| Hangzhou Java backend, local | Platform | 8 min 04 s | 8 min 04 s | 0 |
| Nationwide Java campus, local | Template | 10 min 56 s | 14 min 29 s | 3 |
| Nationwide Java campus, AI review | Template | 35 min 30 s | 45 min 04 s | 4 |

Search order and the mix of results differed between runs. A separate, read-only replay used the same 137 unique postings reviewed by the AI. Local rules selected 26, with 25 verified matches and one mismatch. AI selected 30, with 28 verified matches and two unresolved. This sample cannot establish accuracy across the platform or recruiter response rates. See [test details](http://127.0.0.1:3721/#guide/results).

### Run a background search and application task

Run `npm run web`, sign in with the dedicated browser and open the [task center](http://127.0.0.1:3721/#tasks). Enter comma-separated cities and keywords, or import the dashboard filters. Each city and keyword pair forms a search group. Choose the hiring types, salary range, greeting mode and any explicit exclusions. Local matching uses the title, tags and experience fields. The worker rechecks the live posting and recruiter before contacting anyone.

Leave the page count blank to turn pages until the last, empty or repeated page of each group. Set a target such as 150 and start once. The progress bar counts confirmed new contacts. Skips do not count. Unverified clicks reserve a slot to prevent exceeding the authorized total. Jobs and recruiters are deduplicated, so multiple recruiters at one company may still be contacted. With both fields blank, the worker goes through all groups until completion, a manual stop or a platform restriction. It waits 8–15 seconds between applications and has no local daily cap.

Select **本次每家公司只投一个岗位** for one contact per company within a task. The dashboard groups displayed names ignoring whitespace, case and character width. Different names for related companies are counted separately. Only an actual contact attempt reserves the company, including when resuming across pages.

Open **异常设置** in the top bar to set two independent thresholds for dashboard applications and HR follow-ups. By default a run skips isolated failures and stops at the third one, even across pauses. After 50 unreviewed exceptions across runs the dashboard suggests checking local logs at preview and completion. The reminder never blocks a start or interrupts a running task. Set either number to zero to disable that rule. Click **标为已查看** to acknowledge the displayed count without deleting logs or delivery records. Account, platform, recipient and storage safeguards still apply immediately.

Open **个人管理 → 异常日志** for one row per counted task exception over the last 14 local calendar days. Filter by date, task type or outcome, search by company, job, recruiter, reason or ID, and click **详情** for the operation log. **全部标为已查看** acknowledges the displayed total across all tasks, including filtered-out rows. The unread count can outlive the logs. Saved thresholds survive updates. Use **全部诊断日志** for older formats and other operations.

Click **核对并启动** to review the search scope and greeting settings. **确认启动海投** authorizes real first contacts for future matches in that scope. Sending a résumé image requires a separate opt-in for that task. Custom greetings require the platform's automatic greeting to be off. Keep Node.js and the dedicated browser running. You can close the dashboard, reopen it to view the latest 100 events, pause, resume or stop. A contact already in progress may finish when paused.

Progress is saved in your local data directory. After a service restart, explicitly resume with the same session and settings. Only one task can run per data directory. Prior contacts are skipped. A platform limit, verification prompt, session change or conflicting receipt stops the worker. Unconfirmed contacts stay pending for manual review and are never retried automatically.

AI is optional. Open **AI 配置** to paste a DeepSeek API key, enter a custom HTTPS base URL, key and model ID, or choose a local service. The endpoint must support non-streaming OpenAI-compatible Chat Completions. Preserve any required path such as `/v1`. Loopback services can use HTTP and omit the key. **测试连接** sends a short test message. Click **保存配置** to apply the settings immediately.

Keys entered in the dashboard are saved in plaintext in `ai-config.json` in your local data directory. Do not share this file. Changing the endpoint never forwards the old key. Clearing the saved settings restores the environment configuration. The server supports `BOSS_JOB_AI_BASE_URL`, `BOSS_JOB_AI_API_KEY` and `BOSS_JOB_AI_MODEL`, with `DEEPSEEK_API_KEY` and `BOSS_JOB_DEEPSEEK_MODEL` retained for the default DeepSeek endpoint.

Job classification sends the requested directions, job title, experience field and a filtered JD excerpt to the configured model. Classification errors skip the affected posting and count toward the run limit. AI greetings also use an excerpt of your local résumé and fall back to a saved template if generation fails. External requests may incur charges.

### Apply from the local dashboard

Run `npm run web`, sign in with the dedicated browser and open **岗位筛选**. Use **更多筛选** to search one to three pages per city and keyword, optionally showing only previously unseen jobs. Select jobs across pages, or leave the selection empty to use all matching rows in their current order. Click **一键海投** to preview the recipients, greeting mode, skipped jobs and send interval. No AI score is required.

Leave the count blank to use all eligible jobs in the preview or enter a smaller number. Click **确认投递** to initiate real first contacts. The dashboard waits a random 8–15 seconds between jobs and stops on a platform limit or security prompt. Daily totals are for reporting only. The queue expires after 30 minutes of inactivity or at local midnight. A résumé image is optional and off by default. Simulations cannot start a live run. Keep the page open and use the progress panel to pause, resume or stop. Reloading does not resume delivery automatically. An uncertain attempt is left pending for manual review.

### Follow up with recruiters

Run `npm run web` and open [HR follow-ups](http://127.0.0.1:3721/#followups) with the dedicated BOSS browser signed in. Choose the latest 50 conversations or all available pages. Select recipients, edit a fixed template, choose one template per recruiter, or send an ordered set of two or three. AI drafting is optional. Explicit generation shares only the role, company and city with the configured model.

The “未回复” tab shows conversations where you sent the most recent message. Choose “从未回复” to check whether the recruiter has ever replied. This refreshes the list, checks the two-way conversation flag and examines history across pages. It excludes unverified conversations and ignores platform-generated job and comparison cards. Each message in this selection requires a fresh check before sending.

By default, follow up after 24 hours without a reply. Set the wait to zero to see recent conversations. Review the exact recipients and messages before confirming. The panel sends one message at a time, with pause and stop controls, a configurable interval of 3–60 seconds (default 10) and no local daily cap. Each send checks the account, thread, previous messages and any existing draft. A missing receipt leaves that recipient pending without retries. Only independently verified, unchanged chats qualify for continuing to another recipient. Only saving the plan changes the local defaults.

### Greeting settings

Use `npm run web` and open [Greeting settings](http://127.0.0.1:3721/#greetings) to choose the platform default, one template per job, an ordered sequence, or an AI draft with a template fallback. Saving and previewing do not contact recruiters. The optional model API sends excerpts of your resume and the JD to the service you selected for explicit generation or authorized live contact. The default Agent setting needs no extra API key.

In sequence mode, select two or three distinct templates and reorder them with the arrows. Each is sent separately to the same identified recruiter. The minimum wait after each receipt is 5 seconds by default, adjustable from 3 to 60 seconds. Replies, changed settings, mismatched conversations and uncertain delivery stop the sequence without retries. The run counts as one initial contact. Dry runs include the ordered `greetingMessages` and `intervalSeconds`.

Custom greetings require the BOSS automatic greeting switch to be verifiably off and an empty first-contact editor for the same job. All application paths record the attempt before clicking and skip previously attempted jobs and identifiable recruiters. Uncertain results remain pending and are never retried automatically.

### Broad matching

The local Skill defaults to broad matching for screening. The host reads each full job description and labels the job direction and recruiting types. Only the requested direction, specified types and explicit preferences determine eligibility. Scores, résumé tenure and job caveats do not veto a match. The report lists every match. The preview shows separate counts for eligible and deferred postings.

Pass `matching: { mode: "broad", directions: ["Java 后端"], jobTypes: [] }` to the filter, export and per-job start tools. An empty type list accepts all types. See the [classification example](skills/boss-job/references/flows/broad.md). Use `simulationOnly: true` on export or CLI `--simulation-only` for a preview-only report. Older calls without a policy retain the scored workflow. Both modes keep the same authorization and duplicate checks.

### Per-job contact in this fork

Configure the host to launch `node` with the absolute path to this checkout’s `src/mcp.mjs` as its only argument. Load the [local Skill](skills/boss-job/SKILL.md). The upstream npm commands below omit this feature. The host agent evaluates each full job description against the résumé. The Node.js process waits for tool calls.

1. Import an approved résumé with `node src/cli.mjs resume import --file resume.md`, review preferences and collect full descriptions with `boss_detail`. Live contact requires a signed-in browser via `node src/cli.mjs login`.
2. Start with a preview, e.g. “Preview details.json with a minimum score of 4/5 and a limit of five jobs. Do not contact anyone.” The host calls `boss_auto_start` with a fixed list, threshold and limit. The server relies on the host to set `confirm: true` only with explicit permission for that run. A preview cannot become a live run.
3. The host calls `boss_auto_decide` for each job in order. Live contact requires an affirmative decision and successful matching, local and page checks. When `needsGreeting` is true, supply a single resume-based `greeting`. No follow-up messages or attachments are sent.

The run expires after 30 minutes, at local midnight, or when the MCP process exits. Use `boss_auto_stop` to cancel remaining work. An action in progress may finish. An uncertain click consumes one slot, stops the run and leaves a `pending` status for manual review. See the [tool examples](skills/boss-job/references/flows/auto-apply.md).

## Tool reference

### The 16 original MCP tools

- **Environment & Auth**: `boss_doctor` · `boss_login`
- **Preferences & Resume**: `boss_prefs_get` · `boss_prefs_set` · `boss_resume_get` · `boss_resume_set`
- **Collection & Filtering**: `boss_search` · `boss_filter` · `boss_detail`
- **Tracking & Reports**: `boss_track` · `boss_export`
- **Safeguarded Apply**: `boss_apply_plan` · `boss_apply_run`
- **Recruiter Chat Assist**: `boss_chat_inbox` · `boss_chat_thread` · `boss_chat_reply`

### Three tools added in this fork

- **Per-job Contact**: `boss_auto_start` · `boss_auto_decide` · `boss_auto_stop`

## Upstream installation reference

The badges and commands below refer to the upstream npm package and plugin. Use the source checkout for this fork's features.

[![CI](https://github.com/gro83j/boss-job-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/gro83j/boss-job-agent/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/dsh-boss-job.svg)](https://www.npmjs.com/package/dsh-boss-job)
[![license](https://img.shields.io/npm/l/dsh-boss-job.svg)](LICENSE)
[![M8ven Live](https://m8ven.ai/badge/mcp/gro83j-dsh-boss-job-k7gna2)](https://m8ven.ai/mcp/gro83j/dsh-boss-job)

Requires **Node.js ≥ 20** and **Google Chrome** or **Microsoft Edge**.

```bash
# Claude Code (recommended)
npx dsh-boss-job setup --host claude
claude mcp add boss-job -- npx -y dsh-boss-job mcp

# Cursor / Codex
npx dsh-boss-job setup --host cursor   # or --host codex

# DSH (DeepSeek Harness)
dsh plugin --profile desktop add dsh-boss-job
```

You can also use the original CLI on its own.

```bash
npx dsh-boss-job doctor
npx dsh-boss-job login
npx dsh-boss-job resume import --file my-resume.md
npx dsh-boss-job search --queries "Product Manager,AI PM" --cities "Hangzhou,Shanghai" --only-new
npx dsh-boss-job market --input <search.json>
npx dsh-boss-job filter --input <search.json>
npx dsh-boss-job detail --input <filtered.json> --limit 15
npx dsh-boss-job export --input <details.json> --evaluation <eval.json>
npx dsh-boss-job apply --input <report.json> --limit 10           # dry-run preview
npx dsh-boss-job apply --input <report.json> --limit 10 --confirm # confirmed greeting
npx dsh-boss-job chat inbox --unread-only
npx dsh-boss-job safety
```

## Privacy, Safety & Compliance

- Runtime data defaults to `~/.dsh-boss-job/` (override via `BOSS_JOB_HOME`). The host may send tool results, including résumé, job and chat data, to its model provider. Redact sensitive information first.
- Read-only by default. Greeting and chat replies require explicit confirmation (`--confirm` / `confirm: true`) and stop on CAPTCHA prompts. Batch applications use randomized 8–15 second intervals. Sensitive recruiter topics require human review.
- For personal job-search assistance only. Please respect Boss Zhipin's Terms of Service.

## Development

```bash
npm test
node src/cli.mjs --help
```

Please report issues with this fork on [Gitee](https://gitee.com/cccrobin/boss-agent). For the original project, visit the [upstream repository](https://github.com/gro83j/boss-job-agent).

## License & Acknowledgements

- [MIT License](LICENSE)
- Phase 0.5 career-discovery structure inspired by [career-coach](https://github.com/Jeff-Kazzee/career-coach) (MIT).
