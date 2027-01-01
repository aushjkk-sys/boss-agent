# Boss Agent · Local job search dashboard for BOSS Zhipin

Filter jobs, preview applications, follow up with recruiters and track interviews across job boards, referrals and company websites. **The dashboard runs on your computer. AI is optional. No browser extension is required.**

[中文首页](README.md) · [Windows installer](boss投递助手一键安装.bat) · [Illustrated guide in Chinese](docs/新手使用说明.md) · [Feature reference and test results](docs/reference.en.md) · [Changelog](CHANGELOG.md)

> Try the local keyword demo and application tracker without signing in. BOSS Zhipin restricts third-party automation. Check the [platform agreement](https://about.zhipin.com/agreement?id=registerprotocol), [usage risks](RISKS.md) and [privacy policy](PRIVACY.md) before connecting an account. The last two documents are in Chinese.

![Application tracker with multiple sources, interview rounds, upcoming appointments and offers](docs/images/workbench.png)

*Screenshots show the actual dashboard with fictional jobs, conversations and application records.*

## What you can do

- **Filter and review** by location, salary, hiring type and recruiter activity. Exclude companies, locations, industries or terms. Review a shortlist or set up a background search with deduplication.
- **Choose the pace for each Web run**. Normal mode waits 8–15 seconds after a contact attempt. Skipped listings add no delay. Fast mode moves on as soon as the previous result is checked. Both modes keep pagination delays, message intervals and platform limits. Frequent activity can trigger account restrictions.
- **Follow up by round** using the conversation initiator, reply history and waiting time. Preview recipients, templates and optional images before confirming.
- **Track your search** by importing BOSS conversations you started or adding applications from other channels. The import skips existing records and sends no messages. Record interviews, offers and rejection reasons, then export a filtered CSV.
- **Choose where AI helps** with editable search queries, separate role filters, job description review or greetings. With a configured model, new tasks recommend **AI 扩展搜索词和筛选词**. Click once to generate both lists, then use local matching. Without a model, tasks default to local parsing.
- **Choose a filter level**. A listing explicitly open to both interns and campus hires can match either type. **不限招聘类型** ignores only hiring type. **不筛选** also bypasses location, role, pay, experience, activity, exclusions and AI job review. Out-of-scope recommendations may go through. Recruiter and job checks, deduplication and limits still apply.

| [Task center](docs/images/task-plan.png) | [Recruiter follow-ups](docs/images/followups.png) |
| --- | --- |
| ![Review a multi-city search before starting it](docs/images/task-plan.png) | ![Filter conversations and prepare follow-up messages](docs/images/followups.png) |

## Run this fork

### Windows

Download [boss投递助手一键安装.bat](boss投递助手一键安装.bat), extract it if zipped, and double-click it. Press **Y** once if prompted, then wait for the dashboard to open in your browser. Minimize the console and keep it running. Double-click the same file next time.

Previously downloaded installers and existing launcher shortcuts still work. Keep the legacy launcher in the project folder for those shortcuts.

On supported x64 and ARM64 Windows 10/11 systems, the installer reuses existing tools and downloads only missing ones from mirrors in China. It verifies each archive against a pinned SHA-256 digest and keeps the portable Git and Node.js runtime in `%LOCALAPPDATA%\BossAgentTools`. An interrupted download can resume on the next run. The WinGet fallback asks separately before installing system software. The installer clones Gitee `master` into `%LOCALAPPDATA%\BossAgent` and runs [boss投递助手一键启动.bat](boss投递助手一键启动.bat). If you already have the project, use that launcher directly. For terminal commands, install a system copy of Node.js with npm.

### Command line

Use Node.js 24 with Chrome or Edge. Node.js 20.10+ in the 20.x series supports legacy JSON profiles. The dashboard, CLI and MCP enable WebSocket on supported older releases. Migrated profiles require built-in SQLite. On Windows, the launcher prefers compatible tools in `%LOCALAPPDATA%\BossAgentTools` and can repair missing runtime files without replacing your data. Keep the SQLite database, migration marker and legacy files together. No separate dependency installation is required.

Sign in inside the dedicated window. By default the dashboard prefers the browser you opened it in. Use the arrow next to the login status to select Edge or Chrome explicitly. Each browser keeps its own session. If several BOSS tabs are open, the dashboard checks them without navigating or focusing them.

```sh
git clone https://gitee.com/cccrobin/boss-agent.git
cd boss-agent
npm run web
```

Open the [local dashboard](http://127.0.0.1:3721/). Try **使用说明 → 快速上手** for local keyword parsing, or **投递工作台 → 手动添加** to add a sample record. Neither exercise sends messages.

The Windows launcher and `node src/cli.mjs web --open` try ports 3721 through 3730. Use the address shown in the console. An explicit `--port` stays fixed. For certificate errors during a Gitee update, the updater can retry with the Windows trust store or Node's bundled roots. TLS verification stays enabled. No system Git settings are changed.

**Confirming a task can contact real recruiters without another prompt for each job.** Closing the tab leaves background tasks running. Stop them in the dashboard before pressing `Ctrl+C` in the console. Check the original conversation before retrying any uncertain delivery.

Data defaults to `~/.dsh-boss-job/`, configurable with `BOSS_JOB_HOME`. Back up the entire folder before moving it. Keys entered and saved in the dashboard are stored as plaintext. Depending on the AI feature, a provider may receive search terms, job descriptions or résumé excerpts. Remove sensitive information before sharing diagnostic details.

## Live tests, December 28–31, 2026

The test account recorded **496 confirmed new contacts** and **62 follow-ups** in Beijing time. A chat receipt does not establish résumé delivery, a read or a reply.

| Date | Scenario | Confirmed | Elapsed | Outcome |
| --- | --- | --- | --- | --- |
| Dec 31 | Nationwide Java internships, fast mode | 150 / 150 | 8 min 26 s | One dashboard run reached the target in six pages without a pause or restart. |
| Dec 30 | Nationwide Java campus jobs | 144 / 150 | 47 min 13 s | First attempt stopped at login with zero contacts. A fresh run finished 100 pages without a restart. |
| Dec 29 | Nationwide Agent internships | 120 / 150 | 31 min 20 s | Attempt 121 paused on a work experience warning. The run was never resumed. |
| Dec 28 | Batch regression and exclusions | 60 + 20 | 24 min 09 s and 7 min 51 s | Eight regression batches and four exclusion runs. Two separate image tests also confirmed two contacts. |
| Dec 28 | Follow-ups | 30 + 30 + 2 | 8 min 02 s, 7 min 42 s, 5 s and 6 s | Two no-reply batches plus two round transitions. |

On Dec 31 the only input was “Java实习”. AI expanded both search and filter terms. The original query returned 180 listings and met the target before either additional query ran. The run averaged 3.37 seconds per confirmed chat with zero scheduled wait time. Both “Java” and “实习” appeared in 145 of 150 titles (96.67%). Job descriptions were not individually verified. The dashboard dismissed a quota reminder at 120 and continued. No security challenge or rate limit appeared during this run. No 151st contact was attempted. Future runs may encounter restrictions.

The Dec 29 and 30 tests each used ten manual queries and the previous one-job-per-company limit. The three runs used different search conditions, so their times cannot isolate the effect of fast mode. Of 120 Agent internship descriptions reviewed, 99 were clear matches, 14 uncertain and 7 mismatches. Only 81 of 144 Java cards explicitly indicated campus hiring. The 96% completion figure measures progress toward the target. See the [detailed test notes in Chinese](docs/reference.md#week-20261228).

## Project history and license

- **Upstream**. [大肥鱼 (gro83j)](https://github.com/gro83j) created [boss-job-agent v0.8.1](https://github.com/gro83j/boss-job-agent/tree/v0.8.1) with browser control, search, reports, batch contact, chat assistance, CLI, Skill and 16 MCP tools.
- **This fork**. [cccrobin/boss-agent](https://gitee.com/cccrobin/boss-agent) started at [`b621a04`](https://github.com/gro83j/boss-job-agent/commit/b621a04bf141a1d2fe64590a455ac0e9c832654a). It adds the dashboard, task center, follow-up rounds, cross-channel tracking, configurable AI, diagnostics, updates and three MCP tools for per-job decisions. Run this checkout to use those features. `npx dsh-boss-job` installs the upstream package.

[Contributing](CONTRIBUTING.md) · [Report an issue on Gitee](https://gitee.com/cccrobin/boss-agent/issues) · [MIT license](LICENSE) · [Local Skill](skills/boss-job/SKILL.md)

The original history and copyright notice are retained. The career discovery flow was inspired by [career-coach](https://github.com/Jeff-Kazzee/career-coach) (MIT).
