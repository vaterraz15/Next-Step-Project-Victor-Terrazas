# NextStep — Study Planner for Working Students

**[Open NextStep →](https://nextstep-study-planner-victor.profoundcone5.chatgpt.site/)**

NextStep turns a course's estimated workload into a realistic study schedule around work, appointments, and protected time off. It grew from Victor Terrazas's *Weekly Planning Toolkit for Working Students*.

> The link above opens the current deployment. That deployment is owner-private, so it asks you to sign in, and only the owner account can open it.

## How it works

1. **Bring in coursework and calendar commitments.** Upload syllabi, Canvas assignment-feed (`.ics`) files, calendar files, or Canvas Grades snapshots.
2. **Review what was extracted.** Check titles, deadlines, release dates, and time estimates. Missing values stay blank for you to fill in. NextStep never makes them up.
3. **Protect your time.** Set recurring commitments (work, family, travel, class), weekday and weekend study windows, daily limits, session length, breaks, weekly course targets, and an early-finish goal.
4. **Generate a plan.** Review anything that can't fit before you accept it.
5. **Apply and export.** Put the plan on NextStep's calendar, adjust it, and export study blocks as a calendar file.

## Features

- **Canvas file import.** Reads a downloaded assignment feed. It keeps date-only due dates unconfirmed until you set a time, and matches reimports by source identity, so renamed assignments don't become duplicates.
- **Grades snapshot import.** Paste or upload Canvas Grades text or JSON. Actual submission timestamps, graded-but-untimestamped items, blanks, and explicit "missing" statuses are kept distinct.
- **Recurring routines.** Supports weekday selection, date bounds, single-date exceptions, `24:00` end times, and daylight-saving-safe expansion.
- **Weekly course targets.** Assignment work is planned first. General study fills only the remaining target time, and anything that can't fit is reported as a shortfall.
- **History view.** Actual submissions, logged study, and reconstructed (modeled) study are shown separately and never mixed.
- **Backup and restore.** A JSON backup preserves routines, targets, exclusions, hidden items, and evidence.

## Architecture

| Location | Responsibility |
| --- | --- |
| `dist/index.html` | Application shell |
| `dist/app.mjs` | UI state, actions, and workflow orchestration |
| `dist/styles.css` | Responsive visual design |
| `dist/lib/planner.mjs` | Scheduling from constraints and estimated time |
| `dist/lib/weekly-study.mjs` | Assignment-first planning, dated focus targets, weekly study, and shortfalls |
| `dist/lib/course-workload.mjs` | Dated targets, confirmed completion, finish goals, and study coverage |
| `dist/lib/routines.mjs` | Routine validation and expansion, planning-setup application, and weekly capacity |
| `dist/lib/history.mjs` | Reference reconciliation, submission evidence, and retrospective modeling |
| `dist/lib/breaks.mjs` | Derived breaks with planned or reconstructed provenance |
| `dist/lib/dates.mjs` | Timezone-aware date helpers |
| `dist/lib/imports.mjs` | Coursework and calendar parsing, and calendar export |
| `dist/lib/grade-imports.mjs` | Grades snapshot parsing and evidence-preserving merges |
| `dist/lib/file-readers.mjs` | Browser file extraction |
| `dist/vendor/` | Browser dependencies and their license notices |
| `worker/index.js` | Worker: static asset routing and the owner-protected reference API |
| `scripts/` | Build, Worker validation, and local development server |
| `tests/` | Import and scheduling tests |

The client is plain modular JavaScript, HTML, and CSS, and saves your workspace in the browser.

## Development

```bash
npm install
```

```bash
npm run dev
```

```bash
npm test
```

```bash
npm run build
```

```bash
npm run validate:worker
```

## Project status

- [x] Repository created, with the handoff document and privacy rules (`.gitignore`)
- [ ] Application source moved from the ChatGPT Sites project into this repository
- [ ] Tests, build, and Worker validation passing from this repository
- [ ] Hosting built from this repository

The full design, behavior rules, and roadmap are in [docs/CODEX_HANDOFF.md](docs/CODEX_HANDOFF.md).

## Privacy

This repository is **public**. Never commit:

- real grade tables, Canvas exports, or prepared status files
- personal routine profiles or combined grade/setup files
- browser backups or calendar exports
- `.preview-reference*.json`, `.env` files, tokens, or credentials

Tests and examples use synthetic data only. `.gitignore` blocks the common cases, but check `git status` before every commit.
