# Verification

These checks were completed for the initial NextStep website and the Canvas import, submission history, and recurring routine updates. Initial browser checks used synthetic course and calendar data. The Canvas update also used an authorized attachment in a local preview, with no access to provider accounts.

## Semester calendar restoration, December 3, 2026

- Diagnosed the difference between hosts: the scheduling modules were unchanged, but the initial Pages release loaded a generic sample instead of the semester reference. Added a public project calendar containing the requested calendar facts, without scores, private links, provider identifiers, or account information.
- Compared all 74 records with the original reference. Preserved 68 completed records and 57 real submission timestamps, including 11 completed records with no invented submission time. Within October 1 through December 3, the timeline contains 47 actual submissions. Six records without completion evidence remain open.
- Confirmed the exact course study cutoffs: GCU 102 stops at its November 29 final submission and OGL 345 at its November 24 final submission. No new general study for either course appears in the week of November 30.
- Preserved the weekday work and family routine, Wednesday class and travel, weekend study windows, 60-minute planned sessions, and 15-minute breaks. UNI 220 keeps eight-hour targets for the weeks of November 16, 23, and 30.
- Preserved the reported December 1 session from 6:30 p.m. through midnight and December 2 session from 5:30 p.m. through 10:30 p.m., totaling 630 minutes. The December 2 class and travel exclusions and replacement workday apply only to that date. No unreported break times were inserted into the two completed intervals.
- All 189 automated tests passed, including eight new project-calendar regressions. They cover public data fields, evidence preservation, default and saved-sample migration, custom-workspace protection, revision idempotency, backup markers, the rolling history end, completed-course cutoffs, and final-week exceptions.
- The Pages build and validator passed with 28 public assets and 46 relative references. Pages enables the project fixture while making no request to the private owner API. The separate Worker build and validator also passed.
- Browser-reviewed the static Pages artifact in the managed preview: the explicit project-calendar action loaded the semester view, the date range was October 1 through December 3, the final two sessions appeared at their reported times, and the November 16 week included the correct Wednesday routine, weekend boundaries, and breaks. Reloading retained the project workspace and date range.
- These restoration checks were completed before the correction's deployment. The GitHub Actions result for its published commit is the authority for deployment status.

## GitHub source import verification, December 3, 2026

- Imported the maintained application into a clean checkout of the existing repository, preserving its prior README and handoff history. Private records, runtime values, preview references, and the existing Sites deployment identity were excluded.
- Installed the locked dependencies with `npm ci` on Node.js 24.22.3. The existing test suite passed all 176 tests with no failures or skips.
- Built and validated the Worker without a Sites configuration. Repeated the build with a temporary synthetic Sites configuration, verified preservation, removed it, and confirmed the next portable build removed stale deployment metadata.
- Confirmed that the development server binds to `127.0.0.1` by default and serves the application and its modules. Its unconfigured reference endpoint returns 204 and unknown paths return 404.
- Reviewed the public-repository documentation against the code. At this import stage, live provider synchronization and GitHub deployment were not configured; the Pages preparation is documented below. Browser checks listed later describe earlier application verification and were not repeated for this source import.

## GitHub Pages preparation, December 3, 2026

- Added a separate static build and GitHub Actions publishing workflow. The clean `_site/` artifact contains 26 public client assets and `.nojekyll`, with no Worker, Sites identity, private reference records, or runtime secrets.
- The generated hosting configuration disables owner-reference loading entirely. A test invokes the built module and verifies that no fetch occurs. The optional Worker version retains its existing response, credential, and timeout behavior.
- All 181 automated tests passed. Five Pages tests cover the separate hosting modes, exclusion of private/server fixtures, stale artifact cleanup, subpath HTTP requests including PDF.js and its worker, root-relative URL failures, and protection of source paths.
- The Pages validator checks every output byte and 42 relative asset references beneath `/Next-Step-Project-Victor-Terrazas/`. Building Pages after a Worker build excludes the generated server artifacts. The optional Worker build and validator also pass with 26 client assets.
- These preparation checks were local build and HTTP checks. The subsequent live deployment and browser checks are recorded below.

## GitHub Pages publication, December 3, 2026

- Published the complete application from commit `9dadf6e5b48c3c4c318bc759cd7d3169e368daeb` on `main`. [GitHub Actions run 47066431336](https://github.com/vaterraz15/Next-Step-Project-Victor-Terrazas/actions/runs/47066431336) completed both its build and deployment jobs successfully, including the test suite and static artifact validation.
- Confirmed **Source: GitHub Actions** in repository Pages settings and the live address: [NextStep on GitHub Pages](https://vaterraz15.github.io/Next-Step-Project-Victor-Terrazas/). Updated the repository's About website field to use that address.
- Opened the deployed site in the browser. The sample workspace and calendar rendered directly at the GitHub Pages address without a ChatGPT sign-in prompt.
- Generated and applied the sample plan: 8 hours 15 minutes across 10 study blocks. The calendar displayed the applied blocks and separate breaks, and the application confirmed that the study blocks were added.
- Verified navigation to History and Imports, including the visible backup download and restore controls. No application-origin errors were observed in the inspected console logs; the captured errors came from the browser extension.
- These live checks used the sample workspace. No private owner records were published, and the existing workspace on another host still requires a JSON backup and restore to move its browser-local data.

## Automated checks

`npm test` completed with **176 passing tests and no failures** after the dated workload, course completion, and final-week calendar update.

The tests cover scheduling conflicts, availability, daily limits, breaks, release times, deadline buffers, pinned and completed sessions, missing assignment details, exact workload totals, rolling planning horizons, timezone and daylight saving behavior, syllabus and CSV parsing, recurring calendar events and exceptions, export identity, and backup validation.

## Browser checks

- Reviewed the desktop weekly calendar and a 390-pixel-wide phone agenda.
- Generated and applied the sample plan: 8 hours 15 minutes across 10 blocks.
- Reviewed pasted coursework, changed a deadline, removed another row, and confirmed the edited value was preserved.
- Uploaded actual PDF and DOCX course outlines. Each produced two editable assignments with the correct deadlines and 60-minute and 180-minute estimates.
- Uploaded an ICS calendar containing three recurring Monday meetings. Imported the three occurrences and confirmed the planner avoided the occupied 7 PM to 8 PM window.
- Enabled in-app automatic updates, then changed an assignment estimate from three hours to four hours. The plan increased by one hour without manually rebuilding it.
- Downloaded the resulting calendar and parsed the exact exported file. It contained 13 study events totaling 630 minutes, with no import warnings.

## Boundaries

These checks verify local file imports, browser state, scheduling, and export. Authenticated Google or iCloud synchronization, provider writes, cross-device persistence, OCR, and LMS access are future work and were not tested or represented as working features.

## Canvas import update

- An authorized Canvas file produced 37 reviewable assignments. The four dated today or later were initially selected; earlier rows remained available through a review control.
- Date-only deadlines remained dates with unconfirmed times. Workload estimates remained blank when the file supplied no credible estimate.
- Adding the selected rows created coursework requiring review. The existing calendar source and its three busy events were unchanged.
- The ordinary calendar upload also detected the Canvas file and opened the coursework review.
- A time and estimate entered as local test values remained available on reimport, with the same four Canvas assignments in the workspace.
- Synthetic automated tests cover repeated VALUE=DATE parameters, timed deadlines, misleading duration phrases, duplicate revisions, cancellation records, safe source links, invalid data, and metadata persistence through backup and restore.

The uploaded file and its private feed URL are not included in this repository. Calendar subscription, direct feed retrieval, automatic account reads, and feed refresh remain outside this version. A later update below adds user-provided submission history snapshots.

## Submission history and weekly routine update

- Cross-checked copied grade tables against an independent transcription of due times, submission times, scores, and completion evidence. Matched all overlapping calendar rows uniquely without due-date conflicts. Personal tables and prepared imports remain outside the source tree.
- Confirmed that reviewed imports distinguish submitted work, graded attendance without a timestamp, unconfirmed blank rows, and explicit missing status. Confirmed that reimport does not create duplicates or reopen already-completed tasks, and unchanged evidence preserves a deliberate manual reopen.
- Browser-tested a combined status and planning file: all three courses, completion totals, recurring commitments, weekday/weekend study windows, per-day caps, and weekly targets appeared correctly.
- Saved the recurring setup through the editable Preferences form, applied a generated plan with automatic updates enabled, and reloaded the page. Course-study blocks, grade history, recurring commitments, and explicit weekly shortfalls persisted.
- Verified that Wednesday work, outward travel, in-person class, return travel, family time, and the short remaining study window occupy distinct intervals. Weekend study ends before the protected afternoon.
- The weekly capacity display reports free window time separately from an estimate after breaks. The actual planner may fit less because of available fragments, deadlines, task releases, retained blocks, and the scheduling heuristic.
- Automated tests verify assignment time counts toward weekly targets, fair turns among remaining course targets, completed/pinned history, cross-week accounting, partial-week shortfalls, workload bounds, and zero as a weekly-target opt-out. Routine tests cover midnight endings, timezone changes, overlap warnings, and atomic setup validation.
- No personal profile, grades, private subscription URL, or authenticated provider credentials are embedded in the application or source archive.

Browser verification used the managed local preview. The maintained Sites deployment is now public by link. A first-time public visitor sees the sample workspace; the saved owner reference still requires the owner's ChatGPT identity.

## Automatic reference and retrospective calendar update

- The protected reference endpoint loads the authorized grade/routine snapshot automatically. The preview confirmed that all supplied completion-evidence records are complete, with no manual JSON import required. Reloading preserved completion totals and the selected historical date range without duplicating records.
- Verified that the Completed filter opens directly from History. Coming up excludes submitted and graded work; past records that remain open have a separate review link.
- Reviewed a historical October week with recurring work, the Wednesday class/travel exception, weekday family time, weekend study windows, protected afternoons, and clickable actual-submission markers. The default range begins October 1 and ends on the current local day.
- Visually inspected the calendar's distinct reconstructed-study borders and labeled break blocks. A clicked break showed its exact 15-minute interval, purpose, and exclusion from study-hour totals. Breaks stay in the gap between sessions and never become logged rest.
- History tests cover real submission timing, missing estimates, missing completion timestamps, inclusive local date ranges, current-time cutoffs, release constraints, once-only assignment modeling, course date bounds, and limits on reconstructed display size. The deadline buffer is applied once to the official deadline, then constrained by the actual submission timestamp.
- Worker tests cover owner identity checks, denied nonowner requests, absent and malformed configuration, decompression limits, no-store caching, exact asset routing, and content security policy. The local preview's ignored JSON fixture is never used by production code.
- A focused ICS regression confirms that the exported plan includes study sessions and their derived breaks with accurate rest descriptions and provenance. The new UI download action uses that same combined event list.
- Private grades and routine data are stored in protected runtime configuration outside the source repository, source ZIP, and embedded asset map. Source examples and tests use synthetic data only.

This update does not claim that reconstructed blocks were actually worked or that the observed submission results prove a causal improvement in study efficiency. The actual evidence is the supplied grade and submission records; the historical routine is an editable planning model.

## Manual calendar editing and presentation update

- Removed the large explanatory History banner and placed the study-visibility control in the calendar toolbar. Block details retain concise provenance.
- Browser-tested adding a past manual study session, editing its title and end time, refreshing, deleting, restoring with Undo, and deleting again. The added session survived refresh and the deleted entry stayed removed. Supplied coursework completion counts stayed unchanged.
- Browser-tested deletion and Undo of a generated break and a single recurring work occurrence. The adjacent day's recurring work remained in place.
- Verified that adding an item outside routine hours expands the visible calendar hours. An entry more than one year before the current History range switches to a bounded week instead of producing an invalid range. The manual break path was also exercised and the temporary test entries were removed.
- Focused automated tests verify hidden generated IDs through rebuild and backup reload, manual study retention even after accidental unpinning, separate manual/logged totals, exact occurrence exclusions, and corrected scheduled and unplanned time after deletion.
- Manual changes remain browser-local and are included in workspace backups. Deleting a calendar occurrence does not delete its related assignment, grade, or submission timestamp.

- Additional active-window regressions advance the current clock by one minute after deletion. The same generated study or break interval stays removed even when regeneration gives it a shifted timestamp. Different work and new nonoverlapping slots remain eligible.

## Final weeks and completed-course update

- Verified the reference migration removes automatic course study after a confirmed final submission, including existing workspaces with automatic planning disabled. Manual and completed study stays intact. Obsolete target diagnostics are reconciled without changing the automatic-planning preference.
- Confirmed week-specific targets preserve earlier baselines and reserve requested focus time after real assignments but before ordinary weekly filler. The authorized reference produces eight hours of UNI study in each of the two preceding weeks.
- Browser-reviewed both confirmed final-week sessions, including an end time of `24:00`. The current History and My week totals show ten hours thirty minutes of recorded study and no additional general course study. The canceled class and travel occurrences are absent only on their specified date.
- Confirmed the finish-by goal is presented as a goal. Official due dates, graded outcomes, and unfinished assignment status are preserved.
- Regression coverage includes exact completion cutoffs, dated target priority, partial reference rosters, date-only duration reports, report-to-timed-session conversion, one-day routine exclusions, backup persistence, and same-revision idempotency.
- The Worker build and validator passed with 24 byte-matched client assets. Private reference records remain in protected runtime secrets and the ignored preview fixture, outside the source archive.
