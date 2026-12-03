# NextStep: GitHub and Codex handoff

## Repository and GitHub Pages deployment

The application source is maintained in [Next-Step-Project-Victor-Terrazas](https://github.com/vaterraz15/Next-Step-Project-Victor-Terrazas). The primary site is live at [NextStep on GitHub Pages](https://vaterraz15.github.io/Next-Step-Project-Victor-Terrazas/). GitHub Pages is enabled for this repository and its first deployment completed successfully.

The Pages version serves a standalone static client. This source update includes an explicitly requested, redacted semester project calendar for fresh workspaces and unchanged generic samples. Existing custom workspaces and edited samples are preserved. Pages does not request ChatGPT sign-in, load the private owner-reference endpoint, or provide a backend. File imports and local edits remain in the visitor's browser. The earlier Sites Worker implementation remains available separately; it is not the Pages runtime. Do not treat the source update alone as confirmation that the calendar correction has been deployed.

The publishing pipeline is configured in `.github/workflows/deploy-pages.yml`, with **Settings > Pages > Build and deployment > Source: GitHub Actions** already selected. Pushes to `main` and manual workflow runs publish Pages. The workflow installs dependencies, runs tests, builds and validates `_site/`, then uses the official Pages actions to deploy it. A successful deployment, not merely a pushed commit, establishes that an update was published. For a fork or a new repository, select the same Pages source after adding the workflow to `main`.

## Product direction

NextStep turns a course's estimated workload into a realistic study schedule around work, appointments, and protected time off. It grew from Victor Terrazas's Weekly Planning Toolkit for Working Students.

The central workflow is:

1. Bring in coursework and calendar commitments.
2. Review extracted titles, deadlines, release dates, and time estimates.
3. Protect recurring commitments, choose weekday/weekend study windows and daily limits, and set session length, breaks, weekly course targets, and an early-finish goal.
4. Generate a proposed plan and review anything that cannot fit.
5. Apply the plan to NextStep's calendar, make adjustments, and export study blocks.

Keep the experience practical. Missing estimates or deadlines should be easy to correct. Do not fill those gaps with invented values. Larger sections should become multiple sessions. Planning should take less effort than doing the coursework.

## Current architecture

The client uses modular JavaScript, HTML, and CSS and stores editable workspace state in the browser. The Pages build copies that client and the public redacted project fixture into a clean `_site/` with standalone hosting configuration and no private reference endpoint. An optional separate Worker build can serve embedded client assets and an owner-only reference snapshot on a host with verified authentication. Local file import/export includes Canvas assignment-feed files and student-provided Grades snapshots. The public fixture excludes grade scores, Canvas/provider URLs and source identifiers, account/contact information and credentials. The private owner reference, raw grade tables, Google/Apple tokens and Canvas feed credentials remain outside source. Live provider sync, shared cloud workspaces, and synchronization of subsequent local edits across devices are later work.

| Location | Responsibility |
| --- | --- |
| `dist/index.html` | Application shell |
| `dist/app.mjs` | UI state, actions, and workflow orchestration |
| `dist/styles.css` | Responsive visual design |
| `dist/lib/planner.mjs` | Scheduling from constraints and estimated time |
| `dist/lib/weekly-study.mjs` | Assignment-first planning, dated focus targets, ordinary weekly study, and shortfalls |
| `dist/lib/course-workload.mjs` | Dated targets, confirmed completion, finish goals, and reported study coverage |
| `dist/lib/routines.mjs` | Routine validation/expansion, planning-setup application, and weekly capacity |
| `dist/lib/history.mjs` | Reference revision reconciliation, submission evidence, and retrospective modeling |
| `dist/lib/breaks.mjs` | Derived breaks with planned or reconstructed provenance |
| `dist/lib/dates.mjs` | Timezone-aware date helpers |
| `dist/lib/imports.mjs` | Coursework/calendar parsing and calendar export |
| `dist/lib/grade-imports.mjs` | Grades snapshot parsing and evidence-preserving status merges |
| `dist/lib/file-readers.mjs` | Browser file extraction |
| `dist/lib/project-calendar.mjs` | Public redacted semester fixture, actual dates, routines and reported study |
| `dist/lib/project-workspace.mjs` | Project initialization, unchanged-sample detection and revision-safe local state |
| `dist/lib/hosting.mjs` | Hosting-mode configuration: public project enabled and private owner reference disabled in Pages builds |
| `dist/vendor/` | Browser dependencies and their required assets |
| `scripts/build-pages.mjs` | Recreate `_site/` with standalone client files for Pages |
| `scripts/validate-pages.mjs` | Validate the generated Pages artifact |
| `.github/workflows/deploy-pages.yml` | Test, build, validate, and deploy Pages from `main` |
| `worker/index.js` | Optional Worker source, exact static asset routing, and owner-protected reference API |
| `scripts/build-worker.mjs` | Embed client files and generate the Worker entry, with optional local Sites metadata |
| `scripts/validate-worker.mjs` | Verify generated asset bytes, routes, and reference authorization |
| `scripts/serve.mjs` | Local development, including an optional ignored reference file |
| `tests/` | Import and scheduling tests |
| `docs/INTEGRATIONS.md` | Provider integration design and official references |
| `.openai/hosting.json` (optional local file) | Sites deployment identity, excluded from this public repository; not required for the portable Worker build |

The checked-in implementation and actual test output are the authority for exactly which files and behaviors are available. Do not treat the roadmap below as completed work.

### Public semester project calendar

`project-calendar.mjs` contains the semester calendar explicitly requested for public presentation. It includes actual dates and approved planning information in a redacted fixture, separate from the private owner reference. Keep all grade scores, Canvas/provider URLs and identifiers, account/contact information, credentials and feed tokens out of it. Local generated identities are still needed for stable merging and must not reuse provider identities.

The project history starts October 1, 2026 and runs through the current date in `America/Phoenix`. Preserve the actual submission and completion dates, recurring routines, breaks, confirmed GCU/OGL completion cutoffs and final UNI study sessions. Unknown or unfinished final rows stay open without invented submission dates. Timed reported sessions, date-only reports, manual plans and reconstructed study remain distinct evidence types.

`project-workspace.mjs` initializes a fresh workspace or a demonstrably unchanged generic sample. A `demo` flag alone is not enough to permit replacement: changed tasks, courses, commitments, preferences, recorded study or manual calendar choices must preserve the visitor's workspace. An explicit **Open project calendar** action can switch to the project. **Start my own planner** provides a personal workspace, and choosing the generic sample again preserves the opt-out from automatic initialization.

Project revisions follow the same idempotent rule as reference reconciliation: reloading the same revision preserves local edits and deletions. Keep project identity and opt-out state through persistence and backup validation. The initial project calendar requires no manual backup import. JSON export/restore is still available to transfer additional private records or edits between origins; those records must never be added to the public fixture.

The Pages build changes `PROJECT_CALENDAR_ENABLED` to `true` and leaves the private reference endpoint disabled. The optional Worker keeps the project flag `false`. Keep the public initialization and the authenticated owner-reference paths separate. A public calendar correction does not authorize publication of raw grades, an unredacted profile or the complete runtime reference.

### Recurring commitments and weekly targets to preserve

Preferences includes editable local routines for work, family/personal time, travel, class, and other commitments. Each has an identity, title, kind, selected weekdays, start/end time, enabled flag, and optional inclusive start/end dates. Preserve empty weekday selections and disabled routines. End time `24:00` is supported; otherwise overnight commitments require separate entries. Routine validation rejects invalid commitments rather than silently losing protected time.

Use `expandRoutines` for the actual displayed week, active planning horizon, and manual conflict checks. Do not store a finite expansion as the only record of an ongoing routine. Occurrence IDs are stable for a routine and local date, while explicit timezone conversion preserves local wall times across daylight-saving changes. Shared state validation uses `sanitizeRoutine` so import, editing, and restore agree.

Single-occurrence routine deletion records a local date in `excludedDates`; it does not delete the series. Preserve exclusions through Preferences edits, validation, and backups. The full series remains editable in Preferences. Explicit planning-file replacement still replaces routine definitions.

Per-weekday `dailyMaxByDay` overrides fall back to the default daily limit when absent. Zero explicitly disables new study that day. Preserve separate weekend windows and caps. `weeklyCapacity` reports raw free window minutes and usable study minutes after limits and session/break packing; overlapping commitments count once and conflicting routines generate a warning. This capacity estimate is not a guarantee each assignment fits its release/deadline constraints.

Each course can have a `weeklyTargetMinutes` total for study outside class. Assignment blocks already planned or retained in that week count toward the target. `buildStudyPlan` schedules actual assignments first, then fills remaining weekly targets with distinct `course-study` blocks in rounds across courses. Do not double-count assignment time or attach fabricated assignments, due dates, or release dates to general study. Retain done and pinned blocks, and report per-course weekly shortfalls without placing new study outside availability, caps, breaks, or commitments.

Targets continue in eligible future planning weeks until changed, set to zero, or capped by a course completion or finish goal. Optional course `studyFrom` and `studyThrough` dates constrain general-study placement. Zero pauses the recurring course-study target while leaving coursework and history intact. A routine's end date applies only to that routine. Preserve the separation between routine dates, course study bounds, and actual assignment deadlines.

JSON backups preserve routine definitions, per-day preferences, course targets, general study block kind, and weekly shortfall diagnostics. Older backups must continue to restore without gaining invented commitments or study targets.

### Planning setup and combined-file imports

The standalone `nextstep-planning-setup` version1 format contains timezone, routines, availability, `dailyMaxByDay`, and `weeklyTargets`, plus optional label and notes. `validatePlanningSetup` returns a sanitized setup. `applyPlanningSetup` returns `{state, warnings}` without mutating its inputs. It replaces prior routines and schedule preferences, applies targets to uniquely matching courses, and preserves coursework, imported events, and study history. Unknown courses warn without being created; ambiguous matches reject the setup.

A prepared grade-status JSON wrapper can also include an optional `planning` property using this format. The UI validates and reviews it, then offers a checkbox to apply it alongside the reviewed status records. Keep this choice explicit. Importing grades alone must not unexpectedly replace the student's schedule.

Private combined grade/setup files and personal routine profiles belong to the student and remain outside the repository and portable source archive. Use synthetic fixtures or the separately public redacted project calendar. These imports are local state changes, not account connections or calendar synchronization.

### Optional Worker reference and revision reconciliation

This section applies to a separately deployed Worker. GitHub Pages disables private reference loading in its generated hosting configuration and has no `/api/reference-workspace` backend. Its approved public project fixture is separate from the authenticated owner payload. Do not introduce a static replacement containing unredacted private records or require ChatGPT sign-in for the Pages app.

`GET /api/reference-workspace` serves an optional version1 wrapper with `revision`, `historyStart`, `historyEnd`, and `data` containing a grade import plus optional planning. Production data comes only from hosted runtime secrets. `NEXTSTEP_REFERENCE_PARTS` counts numbered `NEXTSTEP_REFERENCE_B64_0` bindings containing gzip/base64 parts of at most 3,000 characters each. Decoded JSON is capped at 2MiB. `NEXTSTEP_OWNER_EMAIL` is also a runtime secret. Keep all values out of source, manifests, client bundles, logs, and portable archives.

The endpoint requires Sites-authenticated user ID and email headers and an owner email match. No configured reference returns 204; missing identity returns 401; another owner returns 403; malformed or unavailable configured data returns 503; an authorized valid reference returns 200 with no-store caching and `Vary: Cookie`. Preserve these server-side checks. The app shell is public, but these responses do not reveal the owner's records to public visitors. Sites dispatch owns sign-in and callback routes. Do not add a browser identity override or production preview bypass.

The current authentication boundary depends on Sites injecting trusted `oai-authenticated-user-id` and `oai-authenticated-user-email` headers. These header names alone are not authentication on an external host. Before configuring private reference secrets elsewhere, replace the check with verified sessions or a trusted access gateway that validates identity and strips caller-supplied identity headers. Until that is implemented, leave the private reference unconfigured and use sample data and local file imports. Moving source files or setting the same environment keys does not transfer Sites authentication.

When hosting configuration enables the endpoint, the client fetches the reference at startup using same-origin credentials. `applyReferenceWorkspace` validates grade and planning data and applies each revision once. A new revision can correct stale local completion flags from confirmed evidence, preserving recorded done sessions and removing planned assignment blocks that completion makes unnecessary. The same revision must remain a no-op, preserving manual changes made afterward.

Included planning initializes a demo, empty workspace, or a workspace without routines. Existing explicit targets, including zero, are retained. Missing course study bounds can be inferred from available record dates, without overwriting saved bounds or asserting an official term. A reference fetch does not continuously synchronize browser edits or read Canvas.

The local development server alone can read ignored `.preview-reference.json` for authorized QA. The build never reads that file. The production Worker has no file-based reference path. Do not commit or package the preview file, expose a development server containing it to untrusted users, or replace authentication with a public static seed file.

### History and break evidence

`buildHistory` uses the selected timezone and date interval, stopping at the current time. Keep actual submission markers, recorded done sessions, and reconstructed blocks distinct. Actual submission lead time comes from actual submitted and due timestamps. Graded records without timestamps remain complete without invented submission markers. Unknown estimates must not become fabricated assignment hours.

Historical study reconstruction uses current routines, course targets and study dates, saved estimates, known release times, and submission/deadline limits. It is a model of how study could fit, not an activity log. Keep concise provenance in block details rather than requiring a large history banner. Do not save modeled sessions as done, mutate the forward plan while building history, or treat reconstructed hours as measured outcomes.

`deriveStudyBreaks` displays the configured rest interval only when it fits between adjacent same-day sessions and the gap is free of imported or recurring commitments. It neither moves sessions nor adds study workload. There is no trailing break after a day's final session. Preserve reconstructed provenance, exclude breaks from study totals, and include derived planned breaks in calendar export without presenting them as logged activities.

Manual calendar study requires a course and is stored as a pinned, planned `course-study` block with `manual: true` and `provenance: "manual"`. Work, personal, break, and other entries use manual events with `calendarKind`. Past dates are permitted without an automatic done claim. Preserve these fields through edits, replanning, history, and restore. Removing a derived item records its exact ID in `calendarHiddenIds`; filter it consistently from display and applicable export without changing grades/submissions. Normalize deterministic generated identities and suppress matching overlapping intervals as the current clock advances; a shifted timestamp alone must not resurrect the removed occurrence. New nonoverlapping slots remain eligible after replanning. Keep **Undo last deletion** for the latest removal, and preserve hidden IDs and routine exclusions in backups.

### Canvas behavior to preserve

Canvas support currently starts with a downloaded `.ics` file. A dedicated import card and detection in the ordinary calendar-upload flow send recognized assignment records to coursework review. The **Using a feed link** help is a download-then-upload workflow. It does not fetch, subscribe to, or continuously refresh a private URL.

Keep these distinctions when modifying the importer or persistence layer:

- Preserve a date-only due value as a calendar date until the student confirms its actual time. Do not silently use midnight or 11:59 p.m.
- Default selection to today's and upcoming rows in the workspace timezone, with past rows still available. Keep locally completed tasks unselected by default. Do not infer completion from feed data.
- Skip nonassignment entries with a clear warning. Assignment due markers must not become busy calendar blocks.
- Read workload only from explicit information. Keep absent estimates blank and preserve manual estimates on reimport when the feed has no value.
- Keep the Canvas source key, assignment URL, and course information through import, manual edits, JSON backup, and restore. Match reimports by source identity so renamed or rescheduled assignments do not become duplicates.
- Retain a confirmed time if the source due date is unchanged. Require review of changed dates, while preserving local completion state and user work.
- Keep links to the original assignment for verification, but do not automatically crawl those pages.

The feed is a limited snapshot rather than a complete record of course modules or submissions. See [the Canvas integration notes](INTEGRATIONS.md#canvas-coursework-files) and their official source for the coverage boundary.

### Submission and grade import behavior to preserve

Students can paste Canvas Grades text or import a TXT or prepared grade-status JSON file. This is a reviewed snapshot merge, not an authenticated account or API read. Keep the course, selected year, and configured timezone visible. Preserve each row's due time and submitted time without applying a single default to every record.

Retain the distinction between evidence types:

- A real submitted timestamp marks the item complete for planning, including an ungraded submission. Do not require a positive score before recognizing it.
- A graded or Complete attendance item without a submitted timestamp can be complete while `submittedAt` stays null. Never invent that timestamp.
- Blank or `-` status remains unconfirmed. Explicit missing status remains distinct. A `0/0` score alone does not establish completion.
- Match by preserved source or grade identity, or by course plus normalized title. Resolve ambiguity before import rather than guessing a target.
- Preserve estimates, release dates, source identifiers, original assignment links, and manual history. Blank status must not reopen previously completed work.
- Remove future planned blocks for completed tasks, while retaining logged completed blocks.
- Keep timestamp, status, score, category, grade identity, and late information through state validation, manual edits, backup, and restore. Display status and any actual submission timestamp clearly.

If retrospective timing is added or reported, include only records with actual submission timestamps. Compare against the correct deadline in the selected timezone, including deadlines that differ from the course's usual time. This can show submission lead time, but it cannot establish study duration or that a routine caused a grade. Do not turn imported scores into What-If projections.

Keep raw grade tables and private prepared student status files outside the repository. Tests and examples may use synthetic data or the public redacted project fixture, whose publication does not authorize including scores or provider identities. See [Canvas Grades snapshots](INTEGRATIONS.md#canvas-grades-snapshots) for the merge and evidence rules.

## Work from this GitHub repository

The repository contains the JavaScript modules, Pages workflow, optional Worker source, build/validation scripts, styles, vendored assets, package metadata/lockfile, tests, and documentation. Keep third-party license notices alongside vendored packages. Source lives in `dist/` for the browser and `worker/` for the Worker; the `dist/` name does not mean those client files can be discarded and regenerated by a framework build.

Do not commit local browser backups, private syllabi or calendar exports, raw grade tables, private routine profiles, unredacted combined grade/setup files, `.preview-reference*.json`, environment values, credentials, tokens, dependency caches, or deployment archives. The public redacted project fixture is the explicit public-data exception. Generated `_site/`, `dist/server/`, and `dist/.openai/` are ignored and rebuilt. Sites deployment identity stays outside this public repository and is not needed for Pages. A new Sites deployment must have its own identity; any authorized update to the earlier Site preserves its separate owner-reference authorization.

Use Node.js 24 and install locked dependencies with `npm ci`. Run `npm run dev` or `npm run serve` for local development at `http://localhost:3000`. The server accepts `--host`, `--port`, and `--strictPort`, including `npm run dev -- --host 127.0.0.1 --port 4173 --strictPort`. Run `npm test`, `npm run build:pages`, and `npm run validate:pages`. Walk through import, planning, history, breaks, editing, export, and restore as appropriate to a change. Preserve the lockfile and tested dependency versions before adding frameworks or providers.

The Pages build cleans and recreates `_site/`, including vendored browser assets, the redacted project fixture and standalone configuration, while excluding the Worker, Sites metadata, and private runtime data. It enables `PROJECT_CALENDAR_ENABLED` and disables owner-reference requests. Keep URLs compatible with the project's `/Next-Step-Project-Victor-Terrazas/` base path. The Pages validator checks the output before `.github/workflows/deploy-pages.yml` uploads it. This repository already uses **Settings > Pages > Source: GitHub Actions**; retain that setting and inspect the deployment job for each update's result. No external credentials or owner secrets are required; the workflow uses GitHub's normal Pages deployment permissions.

For an optional Worker artifact, run `npm run build` and `npm run validate:worker` after final client edits. The build embeds current client assets into `dist/server/index.js` without requiring a Sites project ID. If an authorized local `.openai/hosting.json` is present, it also emits `dist/.openai/hosting.json`; that configuration is not part of the public checkout. The Worker validator checks served client bytes and uses synthetic fixtures for reference authorization. Keep that deployment separate from Pages, and replace Sites-specific authentication before enabling private references on an unrestricted external Worker host.

The included project calendar does not require manual migration. To transfer additional private records or browser edits from another host, export a JSON workspace backup and restore it in Pages. Browser storage is tied to the origin, so a source deployment does not migrate those edits, runtime secrets, private reference records, or provider credentials. Do not publish a personal backup to make that transfer easier.

There is no separate source-ZIP script in this checkout. Source packaging must explicitly exclude private uploads, environment values, preview references, and runtime state. Do not rely on an older static-only archive or copy an authenticated reference into a portable bundle.

## Recommended implementation order

### 1. Preserve the working core

Keep the pure scheduling and parsing modules independent from the UI framework. Add regression fixtures using synthetic or anonymized examples of authorized course exports; keep the original private exports outside the repository. Test that estimated workload is neither lost nor duplicated, unavailable modules are respected, existing busy time is excluded, and unfinished work is reported clearly. For status imports, verify timestamped ungraded submissions, completion-only attendance, explicit missing status, blanks, zero-point rows, ambiguous matches, and reimports that preserve manual data.

Preserve routine weekday/date bounds, midnight endings, per-day zero caps, timezone transitions, dynamic horizon expansion, and manual conflict checks. For weekly targets, test assignment-time credit, general block identity, fair distribution of remaining capacity, shortfalls, paused targets, retained history, and partial planning weeks. Test both applying and declining an included setup in a reviewed grade-status file.

Preserve Worker owner authorization and bounded decoding. Test reference revision idempotency, completion correction without lost logged history, actual versus reconstructed history, course date limits, current-time boundaries, break provenance, and break-free conflicts. Use synthetic references for authentication tests. Test public project initialization against the public redacted fixture, including preserved edited samples, opt-out behavior and unchanged-revision edits; never add the private runtime reference or raw owner records to tests.

Keep the existing visual design while making measured changes. A framework migration is optional and should not obscure whether the original workflows still work.

### 2. Add account-backed persistence

GitHub Pages is a static host, so account-backed persistence requires a separately deployed backend with verified authentication and user ownership. On the optional Sites deployment, retain the supported Sites identity boundary. The existing owner-reference endpoint is read-only snapshot delivery, not general persistent workspace storage. Preserve course targets, study bounds, general-study block kind, and evidence provenance. Version the workspace schema. Provide an explicit import of the existing local JSON backup rather than silently discarding browser data.

Make changes transactional where planning modifies several blocks. Preserve completed and pinned blocks. Distinguish an assignment's estimated workload from the time actually recorded against it.

### 3. Add Google as the first live provider

Implement the read-only connection and calendar picker first. Then add a dedicated study-calendar write path with a review step, stable event mappings, idempotent jobs, and confirmed provider results. Add incremental refresh and webhook handling after the basic flow is tested. Follow [INTEGRATIONS.md](INTEGRATIONS.md) for current official sources and scope choices.

### 4. Add the appropriate Apple path

Keep ICS import/export available. Decide whether users need a read-only subscription, access to a Google account shown in Apple Calendar, or a supported authenticated iCloud integration. Validate the selected authorization and server capabilities before exposing an account-connection button.

### 5. Improve syllabus extraction

Preserve the review screen even when extraction improves. Current text-based extraction should distinguish explicit durations from guesses. If OCR or an AI extraction service is added, describe the upload behavior, bound file size and processing time, retain provenance, and let the student correct every extracted field before it enters the plan.

### 6. Add Canvas refresh as a separate integration

Keep the working ICS file importer. If direct URL refresh is requested, first add a backend source-fetching design with destination validation, bounded file processing, secure handling of private URLs, and account ownership. Do not rely on arbitrary institutional feed endpoints permitting browser CORS, and do not use a public proxy for a private feed.

Separate a successful provider read from a local replan. Show last successful refresh, coverage, stale status, and changed assignments. Preserve the student's confirmed values and completion state, and do not delete tasks simply because they disappear from a rolling or limited feed. A full Canvas API integration for assignment metadata and module content needs its own authorization and implementation plan.

## Data and interaction rules to retain

- Calendar deadlines and module availability belong to a declared timezone.
- A finish target before the deadline is a user preference. If it cannot be met, explain the unscheduled workload and possible adjustments.
- Busy calendar events are constraints. Imported meetings are not study blocks the planner may rewrite.
- Local recurring commitments also constrain automatic plans and manual moves; importing a routine does not write to an external calendar.
- Weekly course targets include assignment time. General study fills only remaining targets after assignment planning, with explicit shortfalls when it cannot fit.
- Raw available time and usable study time after breaks are different quantities. Targets must not force planning beyond availability or daily caps.
- A combined status/setup file requires a visible choice before replacing the student's recurring schedule.
- The configured owner reference follows its own authorized, revision-based startup path. It must stay protected on the server and idempotent in the client.
- The public semester fixture is a separately public redacted dataset. Initialize it only for fresh/unchanged samples or an explicit switch, and preserve local edits and opt-outs.
- Actual submissions, logged study, and reconstructed study are separate evidence types. Break display does not turn a planned rest gap into a logged activity.
- Rebuilding a plan should preserve completed work and pinned choices.
- An exported calendar file is not evidence of a live connection or a successful provider update.
- Canvas file import is not a live feed subscription, and its dated entries do not prove assignment completion or module availability.
- Canvas Grades import is a student-provided snapshot. Completion and a recorded submission timestamp are distinct, and blank status is not automatically missing.
- An owner reference can initialize its configured records on another authorized device; later browser edits are not automatically synchronized.
- Provider errors should preserve visible data and clearly indicate when it is stale.

## Suggested first Codex task

> Open this repository and read README.md plus docs/CODEX_HANDOFF.md and docs/INTEGRATIONS.md. Run npm ci, npm test, npm run build:pages, and npm run validate:pages, then start the app with npm run dev. Preserve the current design, planning behavior, and standalone Pages mode. Inventory the implemented import, scheduling, storage, and export paths. For a future Google Calendar integration, propose the smallest separately hosted backend needed for verified user identity, authenticated calendar reads, and a selected calendar list. Keep provider secrets server-side and retain file import/export. Implement the read path first when that feature is authorized, with connection errors and stale-data states. Do not claim live sync works until an authorized account read and refresh have been verified. Leave outbound calendar writes for a separate authorized change and account for the Pages workflow's automatic publishing when changes reach main.

## What is still needed from the deployment environment

The Pages source is already set to GitHub Actions and the app is deployed. Confirm a successful workflow run before reporting this calendar correction as published. A new repository using the same source needs that Pages setting and a successful workflow deployment. Pages uses the public redacted fixture and does not need ChatGPT identity, a database, the private owner reference, or provider secrets. The earlier Sites Worker and its runtime secrets are separate and do not transfer to Pages.

A live-provider or editable cloud-workspace phase still needs a backend with verified authentication, an appropriate database, provider application registration, approved callback URLs, test accounts/calendars, and any required provider verification. None of those credentials belong in the static Pages output. Preserve the supported Sites identity integration if deploying the optional Worker there; use verified replacement authentication before enabling private records elsewhere. Deployment inputs must not be hardcoded or invented in source.

## Dated workload and course completion

A course can supply `weeklyTargetOverrides: [{weekStart, minutes}]` for explicit Monday-to-Sunday targets. Real assignment work is planned first, then dated target overrides, then ordinary weekly targets. This reserves requested focus time without moving commitments or pretending the remaining course targets all fit. The baseline remains unchanged outside listed weeks.

`studyCompletedAt` records confirmed course completion; `finishBy` is a planning goal. Both cap automatic study, but only completion evidence changes completion status. Saved official assignment deadlines are preserved. Reference reconciliation infers a completion cutoff only from a complete represented course roster whose every row has a completed, nonfuture submission timestamp. Partial rosters and grade-only records cannot establish an exact completion time.

Owner reference revisions may include `courseUpdates`, `studySessions`, `routineExclusions`, and `calendarEvents`. Timed study sessions become manual completed blocks. Date-only reports become `studyRecords` and count toward the weekly target without creating fake busy intervals. A stable report ID can later become a timed block. Same-revision reloads preserve edits and deletions.

When a new reference fills a target, reconcile obsolete flexible general-study blocks and related diagnostics even when automatic planning is off. Preserve manual, pinned, completed, assignment-specific, and unrelated-week entries. One-date routine exceptions never replace the entire recurring series. Manual calendar editing accepts `24:00` as the end of the selected date.
