# boss-agent · Job search assistant for BOSS Zhipin

> **Project origin**　[cccrobin/boss-agent](https://gitee.com/cccrobin/boss-agent) is a fork of [boss-job-agent](https://github.com/gro83j/boss-job-agent), originally created by **大肥鱼 ([gro83j](https://github.com/gro83j))**.
>
> This fork started from upstream [v0.8.1](https://github.com/gro83j/boss-job-agent/tree/v0.8.1) at commit [`b621a04`](https://github.com/gro83j/boss-job-agent/commit/b621a04bf141a1d2fe64590a455ac0e9c832654a). It retains the original commit history, copyright notice, and [MIT license](LICENSE).
>
> The badges and `npx dsh-boss-job` commands below refer to the upstream project. To run this fork, use `node src/cli.mjs --help` from the repository root.

[![CI](https://github.com/gro83j/boss-job-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/gro83j/boss-job-agent/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/dsh-boss-job.svg)](https://www.npmjs.com/package/dsh-boss-job)
[![license](https://img.shields.io/npm/l/dsh-boss-job.svg)](LICENSE)
[![M8ven Live](https://m8ven.ai/badge/mcp/gro83j-dsh-boss-job-k7gna2)](https://m8ven.ai/mcp/gro83j/dsh-boss-job)

> [中文文档](README.md) · [CHANGELOG](CHANGELOG.md) · The npm package & DSH bundle identifier remains `dsh-boss-job` for seamless backwards compatibility.

An end-to-end open-source AI job-hunting agent for **Boss直聘 (Boss Zhipin)** — works out of the box with **Claude Code, Cursor, Codex, DSH**, or standalone via CLI.

![boss-job-agent architecture and workflow](assets/workflow.svg)

- **Market-backed career diagnosis (China context)**: 4-persona triage + built-in China job-market knowledge base + live Boss Zhipin market probing (`marketSummary`).
- **Screening, resume matching & interactive HTML report**: Preference interview + local `resume.md` / `qa.json` → real Chrome/Edge daily incremental collection → hard filters, resume-aware scoring & tailored greetings → offline single-file `report.html`.
- **Safeguarded auto-greeting & AI-assisted recruiter chat (opt-in)**: Dry-run preview by default; explicit confirmation required; random delays of 8–15 seconds between applications, deduplication, CAPTCHA circuit breaker, and **code-enforced human handoff** for interview scheduling, salary negotiation, personal contact sharing, and rejections.

## Broad matching

The local Skill defaults to broad matching for screening. The host reads each full job description and labels the job direction and recruiting types. Only the requested direction, specified types and explicit preferences determine eligibility. Scores, résumé tenure and job caveats do not veto a match. The report lists every match. The preview shows separate counts for eligible and deferred postings.

Pass `matching: { mode: "broad", directions: ["Java 后端"], jobTypes: [] }` to the filter, export and per-job start tools. An empty type list accepts all types. See the [classification example](skills/boss-job/references/flows/broad.md). Use `simulationOnly: true` on export or CLI `--simulation-only` for a preview-only report. Older calls without a policy retain the scored workflow. Both modes keep the same authorization, quota and duplicate checks.

## Per-job contact in this fork

Configure the host to launch `node` with the absolute path to this checkout’s `src/mcp.mjs` as its only argument. Load the [local Skill](skills/boss-job/SKILL.md). The upstream npm commands below omit this feature. The host agent evaluates each full job description against the résumé. The Node.js process waits for tool calls.

1. Import an approved résumé with `node src/cli.mjs resume import --file resume.md`, review preferences and collect full descriptions with `boss_detail`. Live contact requires a signed-in browser via `node src/cli.mjs login`.
2. Start with a preview, e.g. “Preview details.json with a minimum score of 4/5 and a limit of five jobs. Do not contact anyone.” The host calls `boss_auto_start` with a fixed list, threshold and limit. The server relies on the host to set `confirm: true` only with explicit permission for that run. A preview cannot become a live run.
3. The host calls `boss_auto_decide` for each job in order. Live contact requires an affirmative decision and successful matching, local and page checks. When `needsGreeting` is true, supply a single resume-based `greeting`. No follow-up messages or attachments are sent.

Use `npm run web` and open [Greeting settings](http://127.0.0.1:3721/#greetings) to choose the platform default, one template per job, an ordered sequence, or an AI draft with a template fallback. Saving and previewing do not contact recruiters. The optional DeepSeek provider sends excerpts of your resume and the JD to an external service for explicit generation or authorized live contact. The default Agent setting needs no extra API key.

In sequence mode, select two or three distinct templates and reorder them with the arrows. Each is sent separately to the same identified recruiter. The minimum wait after each receipt is 5 seconds by default, adjustable from 3 to 60 seconds. Replies, changed settings, mismatched conversations and uncertain delivery stop the sequence without retries. The run counts as one initial contact. Dry runs include the ordered `greetingMessages` and `intervalSeconds`.

Custom greetings require the BOSS automatic greeting switch to be verifiably off and an empty first-contact editor for the same job. All application paths record the attempt before clicking and skip previously attempted jobs and identifiable recruiters. Uncertain results remain pending and are never retried automatically.

The run expires after 30 minutes, at local midnight, or when the MCP process exits. Use `boss_auto_stop` to cancel remaining work. An action in progress may finish. An uncertain click consumes one slot, stops the run and leaves a `pending` status for manual review. See the [tool examples](skills/boss-job/references/flows/auto-apply.md).

## Run a background search and application task

Run `npm run web`, sign in with the dedicated browser and open the [task center](http://127.0.0.1:3721/#tasks). Enter comma-separated cities and keywords, or import the dashboard filters. Each city and keyword pair forms a search group. Choose the hiring types, salary range, greeting mode and any explicit exclusions. Local matching uses the title, tags and experience fields. The worker rechecks the live posting and recruiter before contacting anyone.

Leave the page count blank to turn pages until the last, empty or repeated page of each group. The optional application limit counts attempts. Skips do not consume it. With both fields blank, the worker goes through all groups until completion, a manual stop or a platform restriction. It waits 8–15 seconds between applications and has no local daily cap.

Click **核对并启动** to review the search scope and greeting settings. **确认启动海投** authorizes real first contacts for future matches in that scope. No résumé attachments are sent. Custom greetings require the platform's automatic greeting to be off. Keep Node.js and the dedicated browser running. You can close the dashboard, reopen it to view the latest 100 events, pause, resume or stop. A contact already in progress may finish when paused.

Progress is saved in `tasks/` under the local data directory. After a service restart, explicitly resume with the same session and settings. Only one task can run per data directory. Prior contacts are skipped. A platform limit, verification prompt, session change or uncertain result stops the worker. Unconfirmed contacts stay pending for manual review and are never retried automatically.

AI is optional. With `DEEPSEEK_API_KEY` on the server, job classification sends the requested directions, job title, experience field and a filtered JD excerpt to DeepSeek. Classification errors stop the task. AI greetings also use an excerpt of your local résumé and fall back to a saved template if generation fails. External requests may incur charges.

## Apply from the local dashboard

Run `npm run web`, sign in with the dedicated browser and open **岗位筛选**. Use **更多筛选** to search one to three pages per city and keyword, optionally showing only previously unseen jobs. Select jobs across pages, or leave the selection empty to use all matching rows in their current order. Click **一键海投** to preview the recipients, greeting mode, skipped jobs and send interval. No AI score is required.

Leave the count blank to use all eligible jobs in the preview or enter a smaller number. Click **确认投递** to initiate real first contacts. The dashboard waits a random 8–15 seconds between jobs and stops on a platform limit or security prompt. Daily totals are for reporting only. The queue expires after 30 minutes of inactivity or at local midnight. The app never attaches a résumé. Simulations cannot start a live run. Keep the page open and use the progress panel to pause, resume or stop. Reloading does not resume delivery automatically. An uncertain attempt is left pending for manual review.

## Follow up with recruiters

Run `npm run web` and open [HR follow-ups](http://127.0.0.1:3721/#followups) with the dedicated BOSS browser signed in. Sync up to 50 recent conversations. Select recipients, edit a fixed template, choose one template per recruiter, or send an ordered set of two or three. AI drafting is optional. Explicit generation with `DEEPSEEK_API_KEY` shares only the role, company and city with DeepSeek.

The “未回复” tab shows conversations where you sent the most recent message. Choose “从未回复” to check whether the recruiter has ever replied. This refreshes the list, checks the two-way conversation flag and examines history across pages. It excludes unverified conversations and ignores platform-generated job and comparison cards. Each message in this selection requires a fresh check before sending.

By default, follow up after 24 hours without a reply. Set the wait to zero to see recent conversations. Review the exact recipients and messages before confirming. The panel sends one message at a time, with pause and stop controls, a configurable interval of 3–60 seconds (default 10) and no local daily cap. Each send checks the account, thread, previous messages and any existing draft. An uncertain receipt stops the run without automatic retries. Only saving the plan changes the local defaults.

## Quick Start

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

Standalone CLI:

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

## MCP Tools (19)

- **Environment & Auth**: `boss_doctor` · `boss_login`
- **Preferences & Resume**: `boss_prefs_get` · `boss_prefs_set` · `boss_resume_get` · `boss_resume_set`
- **Collection & Filtering**: `boss_search` · `boss_filter` · `boss_detail`
- **Tracking & Reports**: `boss_track` · `boss_export`
- **Safeguarded Apply**: `boss_apply_plan` · `boss_apply_run`
- **Per-job Contact**: `boss_auto_start` · `boss_auto_decide` · `boss_auto_stop`
- **Recruiter Chat Assist**: `boss_chat_inbox` · `boss_chat_thread` · `boss_chat_reply`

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
