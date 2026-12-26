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
- **Safeguarded auto-greeting & AI-assisted recruiter chat (opt-in)**: Dry-run preview by default; explicit confirmation required; daily caps, 8–15s randomized delays, deduplication, CAPTCHA circuit breaker, and **code-enforced human handoff** for interview scheduling, salary negotiation, personal contact sharing, and rejections.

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

## MCP Tools (16)

- **Environment & Auth**: `boss_doctor` · `boss_login`
- **Preferences & Resume**: `boss_prefs_get` · `boss_prefs_set` · `boss_resume_get` · `boss_resume_set`
- **Collection & Filtering**: `boss_search` · `boss_filter` · `boss_detail`
- **Tracking & Reports**: `boss_track` · `boss_export`
- **Safeguarded Apply**: `boss_apply_plan` · `boss_apply_run`
- **Recruiter Chat Assist**: `boss_chat_inbox` · `boss_chat_thread` · `boss_chat_reply`

## Privacy, Safety & Compliance

- All runtime data stays locally under `~/.dsh-boss-job/` (override via `BOSS_JOB_HOME`). No cloud upload, no telemetry.
- Read-only by default. Greeting and chat replies require explicit confirmation (`--confirm` / `confirm: true`) and enforce daily caps, randomized delays, CAPTCHA circuit breakers, and mandatory human handoff for sensitive recruiter topics.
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
