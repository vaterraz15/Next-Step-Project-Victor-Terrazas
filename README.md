# NextStep: Study Planner for Working Students

**[Open NextStep on GitHub Pages](https://vaterraz15.github.io/Next-Step-Project-Victor-Terrazas/)**

NextStep is live on GitHub Pages at the link above. This repository is already configured to build and publish the app with GitHub Actions.

NextStep takes the hours a course is likely to need and fits them into the time you actually have, around work shifts, appointments, family and the days you keep free. It started as Victor Terrazas's Weekly Planning Toolkit for Working Students.

The GitHub Pages version runs in your browser and does not require ChatGPT sign-in. A new visitor starts with sample data and can replace it with their own courses and calendar files. Your edits stay in that browser; the project owner's private records are not included.

## How it works

1. Bring in your coursework and calendar. NextStep reads syllabi, Canvas assignment feeds (`.ics`), calendar files and Canvas Grades snapshots.
2. Check what it found: titles, deadlines, release dates and time estimates. Anything missing stays blank until you fill it in, because a guessed deadline does more harm than an empty one.
3. Mark the time that's off-limits. Add recurring commitments like work, class or travel, then set your study windows, daily limits, session length, breaks, weekly hours per course and how early you'd like to finish.
4. Generate a plan. Whatever won't fit gets listed, so you decide what gives.
5. Put the plan on the calendar, move things around, and export the study blocks.

## What it handles

Canvas import reads a downloaded assignment feed. A due date with no time stays unconfirmed until you set one. Reimports match on Canvas's own IDs, so a renamed assignment doesn't turn into a duplicate.

Syllabus import reads PDF, DOCX, TXT, CSV and Markdown locally, or accepts pasted text. Text extraction can need correction, and scanned PDFs need OCR elsewhere. Google Calendar, Apple Calendar and Canvas imports are file snapshots. There is no account connection, automatic refresh or direct write to those services. Exported study blocks can be imported into another calendar app.

Grades import takes pasted Canvas Grades text or a prepared JSON file and keeps four cases apart: a real submission timestamp, an item graded without one, a blank status, and an explicit "missing." Blank never quietly becomes missing, and a grade never gets a submission time it didn't have.

Recurring routines support chosen weekdays, start and end dates, single skipped dates, `24:00` end times and daylight-saving changes.

Weekly course targets count assignment work first. General study fills only what's left of the target, and when it can't fit, the plan reports the shortfall instead of squeezing study past your limits.

You can add, edit, pin, complete or remove study blocks, add other calendar items, and skip one occurrence of a recurring commitment. Visible breaks stay separate from study hours. A past entry is not automatically marked complete.

The history view shows actual submissions, logged study and modeled study as separate things. A reconstructed session is never presented as one you did.

JSON backups carry routines, targets, skipped dates, hidden items and submission evidence. Older backups still restore.

Backups are also how you move an existing workspace to GitHub Pages. Export JSON from the old site, then restore it here. Browser data does not move automatically between hosts or devices, and clearing site data can remove local edits.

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
| `dist/lib/hosting.mjs` | Hosting configuration; disables owner-reference loading in Pages builds |
| `dist/vendor/` | Browser dependencies and their license notices |
| `worker/index.js` | Optional Worker hosting and owner-protected reference API; not used by GitHub Pages |
| `scripts/build-pages.mjs`, `scripts/validate-pages.mjs` | Build and check the standalone Pages artifact |
| `scripts/serve.mjs` | Local development server |
| `scripts/build-worker.mjs`, `scripts/validate-worker.mjs` | Optional Worker build and validation |
| `.github/workflows/deploy-pages.yml` | GitHub Actions workflow for building and publishing Pages |
| `tests/` | Import and scheduling tests |

The client is plain modular JavaScript, HTML and CSS. Your workspace is saved in the browser. The Pages build is a static site, with the owner-reference endpoint disabled and no backend or private reference payload.

## Development

Use Node.js 24 and npm. From a fresh checkout:

```sh
git clone https://github.com/vaterraz15/Next-Step-Project-Victor-Terrazas.git
cd Next-Step-Project-Victor-Terrazas
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The client needs no framework build during local development. To choose a port, use `npm run dev -- --host 127.0.0.1 --port 4173 --strictPort`.

Test and prepare the GitHub Pages artifact:

```sh
npm test
npm run build:pages
npm run validate:pages
```

The Pages build recreates `_site/` with the client files and standalone configuration. It does not include the Worker, deployment identity, runtime secrets or private records. `_site/` is generated output, not source to edit.

## Publish to GitHub Pages

Pages is already enabled for this repository with **Source: GitHub Actions**. Pushes to `main` run the publishing workflow. To set up the same pipeline for a fork or a new deployment:

1. Push the application source and Pages workflow to `main`.
2. Open the repository's **Settings > Pages**. Under **Build and deployment**, set **Source: GitHub Actions**.
3. Open **Actions** and check the Pages workflow. A push to `main` triggers it; it can also be run manually after the workflow is available there.
4. Wait for the Pages deployment to succeed, then open the deployment URL reported by Actions. For this repository, it is the link at the top of this README.

Later successful workflow runs publish updates to the same Pages address. A source commit alone is not proof that deployment succeeded. No ChatGPT account, private owner reference or provider credentials are needed for this static version.

### Optional Worker hosting

The earlier ChatGPT Sites deployment used a Worker and an owner-only reference endpoint. That implementation remains in source for separate deployments; it is not the GitHub Pages runtime. Its commands are:

```sh
npm run build
npm run validate:worker
```

These generate and validate `dist/server/index.js`. Before enabling private reference records on an external Worker host, replace the Sites-specific identity-header checks with verified authentication. Do not copy private records into the static Pages build.

The full design, behavior rules and roadmap are in [docs/CODEX_HANDOFF.md](docs/CODEX_HANDOFF.md).

## Privacy

This repository is public, so anyone can read what's committed here. Keep these out:

- real grade tables, Canvas exports or prepared status files
- personal routine profiles or combined grade/setup files
- browser backups and calendar exports
- `.preview-reference*.json`, `.env` files, tokens and credentials

Tests and examples use made-up data. `.gitignore` catches the common cases, but check `git status` before you commit anyway.
