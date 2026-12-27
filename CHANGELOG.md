# Changelog

The **cccrobin/boss-agent** fork's release notes appear above the upstream history.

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

- Add an all-conversations view with automatic paging, progress, cancellation and recruiter deduplication. Keep the recent 50 as the quick view.
- Run confirmed follow-ups in the local Node.js service. The queue continues after closing the dashboard and across midnight. Track progress and estimated time in the dashboard.
- Save a checkpoint per message. Resume after a service restart only with user confirmation. Stop on uncertain receipts and never retry them automatically.
- Locate older conversations in the virtualized BOSS sidebar and recheck their identity and latest message before each send.
- Fix false skips when BOSS renders escaped middle dots or ampersands in messages, or collapses repeated spaces in job titles. Keep the original inbox and message ID checks.

## [1.1.0] - 2026-12-27

- Filter recruiter follow-ups by who sent the first message. Save the preference with the follow-up plan or combine it with the existing “never replied” filter.
- Check the earliest message across history pages, ignoring platform job cards and PK notices. Exclude unverifiable conversations when a specific initiator is selected.
- Recheck the selected filters before each text or image. Clear incompatible selections when the initiator filter changes.
- Wait for the initial login check to finish before syncing conversations when opening the dashboard directly on the follow-ups page.

## [1.0.1] - 2026-12-27

- Watch BOSS dialogs and brief notifications during first contact. Acknowledge recognized reminders, check the final contact and stop on platform limits.
- Count confirmed contacts toward Web task targets. Keep uncertain sends reserved and show actual progress when searches run out.
- Add an optional one-contact-per-company setting for each Web task. Wait for page initialization before clicking and recheck delayed receipts without resending.
- Display the latest count and time reported by BOSS separately from local attempts. No fixed daily threshold is used.
- Pause for unknown dialogs. Keep local evidence for 14 days and check the original conversation on manual resume without sending a second greeting.

## [1.0.0] - 2026-12-27

The first tagged fork release includes the local Web dashboard, application tasks, editable AI keyword suggestions, per-job screening, greeting templates, résumé images and recruiter follow-ups. The tag retained the upstream package version. The fork's package version starts at 1.0.1.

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
