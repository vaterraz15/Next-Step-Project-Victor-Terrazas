# NextStep: Study Planner for Working Students

**[Open NextStep](https://nextstep-study-planner-victor.profoundcone5.chatgpt.site/)**

NextStep takes the hours a course is likely to need and fits them into the time you actually have, around work shifts, appointments, family and the days you keep free. It started as Victor Terrazas's Weekly Planning Toolkit for Working Students.

The link opens the current deployment. It's owner-private, so you'll be asked to sign in, and only the owner's account gets through.

## How it works

1. Bring in your coursework and calendar. NextStep reads syllabi, Canvas assignment feeds (`.ics`), calendar files and Canvas Grades snapshots.
2. Check what it found: titles, deadlines, release dates and time estimates. Anything missing stays blank until you fill it in, because a guessed deadline does more harm than an empty one.
3. Mark the time that's off-limits. Add recurring commitments like work, class or travel, then set your study windows, daily limits, session length, breaks, weekly hours per course and how early you'd like to finish.
4. Generate a plan. Whatever won't fit gets listed, so you decide what gives.
5. Put the plan on the calendar, move things around, and export the study blocks.

## What it handles

Canvas import reads a downloaded assignment feed. A due date with no time stays unconfirmed until you set one. Reimports match on Canvas's own IDs, so a renamed assignment doesn't turn into a duplicate.

Grades import takes pasted Canvas Grades text or a prepared JSON file and keeps four cases apart: a real submission timestamp, an item graded without one, a blank status, and an explicit "missing." Blank never quietly becomes missing, and a grade never gets a submission time it didn't have.

Recurring routines support chosen weekdays, start and end dates, single skipped dates, `24:00` end times and daylight-saving changes.

Weekly course targets count assignment work first. General study fills only what's left of the target, and when it can't fit, the plan reports the shortfall instead of squeezing study past your limits.

The history view shows actual submissions, logged study and modeled study as separate things. A reconstructed session is never presented as one you did.

JSON backups carry routines, targets, skipped dates, hidden items and submission evidence. Older backups still restore.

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

The client is plain modular JavaScript, HTML and CSS. Your workspace is saved in the browser.

## Development

These commands come from the original project. They'll work once its source is in this repository.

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
- [ ] Application source moved from Codex into this repository
- [ ] Tests, build and Worker validation passing from this repository
- [ ] Hosting built from this repository

The full design, behavior rules and roadmap are in [docs/CODEX_HANDOFF.md](docs/CODEX_HANDOFF.md).

## Privacy

This repository is public, so anyone can read what's committed here. Keep these out:

- real grade tables, Canvas exports or prepared status files
- personal routine profiles or combined grade/setup files
- browser backups and calendar exports
- `.preview-reference*.json`, `.env` files, tokens and credentials

Tests and examples use made-up data. `.gitignore` catches the common cases, but check `git status` before you commit anyway.
