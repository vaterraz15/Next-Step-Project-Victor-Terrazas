# Coursework and calendar integrations

## What this version does

NextStep keeps its editable workspace in the browser. A small Worker serves the client and an optional owner-only reference snapshot. Calendar files bring existing commitments into the planning view. Exporting study blocks and derived breaks produces a calendar file that the user can import into a calendar application. These file actions do not establish a Google, Apple, or Canvas account connection.

| Path | What it provides | What it does not provide |
| --- | --- | --- |
| Import an `.ics` file | A snapshot of commitments in the selected date range | Automatic updates when the source calendar changes |
| Import a Canvas coursework `.ics` file | Recognized assignment records for review, preserving source identity | A complete LMS connection, confirmed due times for date-only entries, or invented workload estimates |
| Import Canvas Grades text or a prepared status file | Reviewed submission and grading evidence supplied by the student | Live gradebook access, inferred submission timestamps, or What-If projections |
| Import a planning setup, alone or in a status file | Reviewed recurring commitments, study windows, daily caps, and matching course targets | A provider connection, new course content, or an external calendar write |
| Load an owner-protected reference revision | Automatic reconciliation of configured saved records for the authenticated owner | Live Canvas reads or synchronization of later local edits between devices |
| Export an `.ics` file | A transferable copy of the selected study schedule | A confirmed write, update, or deletion in Google or iCloud |
| Future calendar subscription | A provider-refreshed, read-only view of a hosted feed | Immediate refresh or editing the feed's events from the subscribing app |
| Future authenticated provider connection | Account-specific reads and controlled writes | Access before the user authorizes the connection |

Google documents desktop ICS imports. Apple Calendar on Mac can export an individual calendar to ICS and import it into a selected calendar. A static export remains a file, regardless of which application imports it. Repeated file imports are not a dependable update/delete protocol; direct synchronization must use provider event identities and confirmed results. See [Google import guidance](https://support.google.com/calendar/answer/37118?hl=en) and [Apple import/export guidance](https://support.apple.com/guide/calendar/import-or-export-calendars-icl1023/mac).

For the first export, a separate calendar named **NextStep Study** makes the imported schedule easier to identify. When changing an exported schedule, review the destination calendar for old copies. A later live integration should manage these changes directly.

## Local routines and weekly workload

Recurring commitments are local planning inputs. Students can edit work, family/personal, travel, class, and other repeating time in Preferences. Selected weekdays, local start/end times, optional inclusive date bounds, and an enabled flag define each routine. An end time of `24:00` means midnight at the end of the selected date. Overnight commitments otherwise need separate entries.

Routines expand dynamically for the viewed week and the active planning horizon. They are checked when planning or moving study blocks, independent of imported calendar coverage. They do not establish new events in a provider account. Stable local occurrence identities and explicit timezones allow the same routine to be recognized across replans and daylight-saving changes.

Calendar **Add item** supports study, work, personal, break, and other entries, including past dates. Study requires a saved course and remains a pinned manual study block; the other types are manual calendar events. Entry alone does not establish completion. Deleting a recurring commitment adds its local date to `excludedDates`, leaving the series editable in Preferences. Manual entries and exclusions survive backup and restore. These edits affect NextStep only, not an external calendar account.

Availability and study caps are per weekday, including weekends. Capacity merges overlapping commitments before subtracting them from study windows. Raw available minutes describe the remaining windows; usable minutes additionally apply daily caps, focus sessions, breaks, and minimum block length. Conflicting routines remain visible as a warning rather than being counted twice. Task-specific release times and deadlines can reduce feasible assignment time further.

Weekly course targets represent total study outside class. Assignment study in a week counts toward its course's target. After planning actual assignments by deadline, the planner adds distinct general course-study blocks in rounds across courses for the remaining targets. These blocks do not claim that a specific unimported or unreleased assignment exists. Per-course weekly shortfalls remain explicit when the target does not fit. The planner does not extend availability or disregard commitments to meet a target.

A target repeats in eligible planning weeks until changed or set to zero. Optional course `studyFrom` and `studyThrough` dates constrain general course-study placement. Zero pauses the recurring weekly study target without deleting coursework or history. Routine date bounds apply to the routine and are separate from course study bounds. Local JSON backups preserve both date ranges, per-day limits, targets, and the distinct general-study block kind.

### Planning setup imports

A standalone planning setup has `type: "nextstep-planning-setup"` and `version: 1`, with a timezone, routines, weekday availability, daily caps, and course targets. Optional label and notes provide context. The app validates the full setup before applying it and shows a review. Application replaces the existing routines and specified schedule preferences and updates matching course targets. Imported calendar events, assignments, and logged study history remain intact. An unknown target course generates a warning without creating a course; ambiguous matches need correction.

A prepared grade-status JSON file may contain this setup under an optional `planning` property. Status review displays the setup and lets the student choose whether to apply it along with the reviewed grade rows. The two scopes are separate: a student can accept status evidence while keeping the current routine. Private grade tables and personal planning profiles must stay outside application source, public examples, and source archives.

These actions update only the local workspace. Neither a planning file nor a combined status/setup file connects Canvas, Google, or iCloud, reads a private feed, or authorizes future provider writes.

## Owner-only reference workspace

The production Worker implements `GET /api/reference-workspace`. It provides a configured reference wrapper containing `version: 1`, a nonempty `revision`, valid `historyStart`/`historyEnd` dates, and a `data` object with the prepared grade import and optional planning setup. The endpoint is a saved snapshot, not a Canvas, Google, or Apple API integration.

The reference is stored in hosted runtime secrets: owner identity in `NEXTSTEP_OWNER_EMAIL`, the part count in `NEXTSTEP_REFERENCE_PARTS`, and gzip/base64 data in numbered `NEXTSTEP_REFERENCE_B64_0` bindings. Each part is limited to 3,000 characters; decoded JSON is limited to 2MiB. Values do not enter the repository, client assets, generated Worker asset map, or hosting manifest.

For a configured reference, the Worker requires both Sites-provided `oai-authenticated-user-id` and `oai-authenticated-user-email`, and the email must match the configured owner. A service-access token alone is insufficient because it does not supply a signed-in visitor identity. Keep the existing owner-private Site audience and platform sign-in integration. The Worker does not implement sign-in or callback routes.

| Condition | Response |
| --- | --- |
| No reference configured | `204`, with no body |
| Missing authenticated user ID or email | `401` |
| Authenticated email differs from the owner | `403` |
| Authorized, valid reference | `200` JSON |
| Invalid reference configuration, decoding, size, or wrapper | `503`, with a generic error |

Reference responses use `Cache-Control: no-store` and `Vary: Cookie`. The endpoint accepts GET only, does not enable cross-origin reading, and does not expose source records in error details or logs. Client startup fetches it with same-origin credentials and no-store caching.

`applyReferenceWorkspace` reconciles once per revision. Confirmed evidence restores completion even if an older local state had it wrong, then removes planned assignment blocks for completed work while retaining done history. Reapplying the same revision is a no-op, so a subsequent manual reopen survives until a new revision is supplied. Included planning initializes demo/empty workspaces or a workspace without routines, while explicit saved course targets are retained. Existing routines and ordinary local edits are not a continuously synchronized server copy.

Missing course study bounds can be derived from the supplied record dates. This supports bounded planning and retrospective reconstruction without claiming to know the official academic term. Actual assignment estimates, submission timestamps, missing statuses, and completion-only records retain their existing evidence rules.

The ignored `.preview-reference.json` offers local QA emulation through `scripts/serve.mjs`. It contains a decoded wrapper and must stay out of source packages. That path is absent from the production Worker. The normal import/export workflow still works when the deployed reference is absent or temporarily unavailable.

## Retrospective history and visible breaks

History separates actual submission markers, explicitly recorded completed study sessions, and reconstructed study blocks. Submission statistics use real submitted timestamps and confirmed deadlines. Completion-only attendance has no invented submission marker, and unknown assignment estimates remain unknown.

`buildHistory` models possible study using the current routines, course targets and study dates, saved estimates, known releases, and submission/deadline constraints. It stops at the current time, respects the workspace timezone, and does not mutate logged work. This reconstruction shows how the work could fit, not when study actually happened. Modeled time must remain separately labeled and must not be presented as evidence of logged hours or a causal grade improvement.

`deriveStudyBreaks` makes existing rest gaps visible. A full configured break must fit between adjacent same-day study sessions, with no busy calendar or routine commitment in the intervening gap. Breaks are derived, not logged activities; reconstructed schedules produce reconstructed breaks. They do not add study workload or manufacture a final break after the last session. Planned calendar export includes the derived breaks alongside the planned study blocks.

Deleting a derived study block or break persists its generated ID through refresh/reload and backup restoration. Matching also covers the same generated work or neighboring break entries shifted within the deleted interval as the current time advances. New nonoverlapping slots remain eligible after replanning. Hidden occurrences stay out of the relevant calendar/export view without altering grades or actual submission evidence. **Undo last deletion** restores the most recent removal. Keep provenance concise in block details so manual entries, recorded work, and reconstructed time remain distinguishable.

## Canvas coursework files

### Implemented file workflow

NextStep accepts a downloaded Canvas `.ics` file through the dedicated Canvas import card. It also detects recognized Canvas assignment feeds selected through the ordinary calendar upload. Assignment records go to **Coursework** for review. Nonassignment entries are skipped with a warning, and assignment due markers are not converted into all-day busy commitments.

The review defaults to today's and upcoming rows in the workspace timezone. Past rows remain available, and locally completed assignments are not selected by default. The app does not infer submission or completion status from an old date or from absence in the feed.

Date-only entries retain their calendar date, with the actual due time left unconfirmed. Students should use the original assignment link to verify the time before scheduling. An estimate is populated only from explicit workload information. An event's duration, an all-day span, points, and a missing field are not substitutes for a study estimate. Feed dates also do not establish that a module is already available to start.

Import preserves the Canvas source key, original assignment URL, and course information. Reimport uses that identity to update the matching task. A previously confirmed due time is retained when the source date has not changed; a saved estimate is retained, with a review notice when an explicit incoming estimate differs. New or changed information remains reviewable. Do not erase unrelated coursework or treat a record missing from a later snapshot as proof of deletion.

Canvas documents both a calendar-feed link and a downloadable ICS file. Its feed can contain events and assignments from several calendars, is limited to a rolling date range and up to 1,000 entries, and excludes student To Do items. Those limits mean it should not be described as a complete course or module export. See [Canvas calendar-feed guidance](https://community.instructure.com/en/instructure/kb/articles/662804-how-do-i-view-the-calendar-ical-feed-to-import-and-subscribe-to-an-external-calendar).

### Feed link instructions and current boundary

The app's **Using a feed link** instructions direct the student to download the ICS file from Canvas and upload it. No direct URL fetch, subscription, scheduled refresh, Canvas API connection, or background crawl is implemented.

Use wording such as **Imported from a file** and **Import a newer file to refresh**. Do not show **Connected to Canvas**, **Live sync**, or a successful refresh timestamp for a download instruction or file selection alone. A source link opens the original assignment for the student; it does not cause NextStep to read that page.

A cross-origin URL fetch from a static browser app is only readable when the source permits that access through CORS. Opening or downloading a URL in a browser does not prove the app can read it. A `no-cors` response does not expose the feed body. This is an architecture boundary, not a claim that a specific institution's feed was tested or blocked. See the [Fetch standard's CORS protocol](https://fetch.spec.whatwg.org/#http-cors-protocol).

### Future feed refresh

A dependable feed-refresh feature would need a server-side fetching path with bounded responses, validated destinations and redirects, per-user ownership, and explicit source status. Treat the private feed URL as an access credential. Do not put it in application source, logs, screenshots, public examples, or portable source packages, and do not send it through a public proxy.

Keep feed refresh separate from local automatic replanning. A future refresh should preserve source identities, local completion status, confirmed values, and manual estimates; show additions and due-date changes; and keep the previous snapshot visible as stale after a failed check. Track the last successful read and its coverage. A feed refresh would still not supply every module's content, time estimate, release restriction, or completion state. A richer Canvas API integration would be a separate scope of work.

## Canvas Grades snapshots

### Implemented status workflow

The status importer accepts pasted Canvas Grades text, a TXT copy, or a prepared grade-status JSON file. The student provides the data, checks the course and year, and reviews parsed rows before merging. The configured timezone is visible and governs local date/time interpretation. A row's explicit due time must be retained; one default due time must not replace different deadlines in the source.

This workflow does not access a signed-in Canvas session, call its APIs, or subscribe to the gradebook. It does not project overall grades or calculate What-If scores. Prepared status files are separate private student artifacts, not application fixtures or bundled source data.

### Preserve the kind of evidence

An actual submitted timestamp records a submission, even when no grade is available yet. Such a record marks the item complete for study planning. A graded or Complete attendance row without that timestamp may establish completion, but its submitted timestamp remains null. The UI must keep these cases distinguishable.

A blank value or `-` leaves the status unconfirmed. An explicit missing label remains distinct. A `0/0` entry alone, such as a missing or unconfirmed extra-credit row, is not evidence of completion. An old deadline, a score placeholder, or the absence of a record does not supply a submission timestamp.

Keep due time, submitted time, status, score, category, stable grade identity, and late information as separate data. Retain a late designation without conflating it with whether the task has been completed. Preserve the original source of a manual correction so later imports can be reviewed without erasing user work.

### Match and merge

Prefer existing source or grade identity when available. Otherwise, match within the same course using a normalized assignment title. If more than one existing task matches, stop that ambiguous import until the student resolves the target. Do not silently select the first match or merge identically titled work across courses.

Merging status information preserves workload estimates, release dates, Canvas source identities, original assignment links, and manual history. An incoming blank status does not reopen an already completed assignment. When a reviewed record establishes completion, remove its future planned study blocks and retain logged completed blocks. JSON backup and restore must retain the submitted timestamp, status, score, category, grade key, and late metadata.

### What submission dates can show

Where both timestamps are confirmed, the interval from submission to deadline supports a retrospective statement about submitting early, on time, or late. Completion-only attendance records do not belong in a count of timestamped submissions. Submission lead time does not measure active study duration, the start of an assignment, or a causal effect of this planner on grades. Keep retrospective observations separate from scheduling estimates and grade projections.

## Proposed Google Calendar connection

This section is a development plan. Google OAuth and provider writes are not implemented by the current Worker or client.

### Authorization and calendar selection

Use an authorization-code flow with a server callback, a verified OAuth state value, and an exact registered redirect URI. Let the user select the account and calendars. Store provider credentials in a server-side secret store or encrypted database, never in source, browser storage, exported backups, or application logs. Handle revoked or expired authorization by marking the connection as needing attention. See Google's [web-server flow](https://developers.google.com/identity/protocols/oauth2/web-server) and [OAuth security guidance](https://developers.google.com/identity/protocols/oauth2/resources/best-practices).

Request only the access needed for the feature being enabled:

| Need | Candidate scope |
| --- | --- |
| Busy intervals without event details | `calendar.freebusy` or `calendar.events.freebusy`, according to the calendars required |
| Read titles and event details for the combined calendar | `calendar.events.readonly` |
| Let the user choose from their calendars | `calendar.calendarlist.readonly` |
| Create and manage a dedicated secondary study calendar | `calendar.app.created` |

The full scope prefix is `https://www.googleapis.com/auth/`. Verify the scopes accepted by each endpoint during implementation. A broad account-wide calendar write scope is unnecessary when the product only writes to a dedicated app-created calendar. Google explains scope meanings and recommends narrow permissions in its [Calendar scope reference](https://developers.google.com/workspace/calendar/api/auth).

### Read and refresh

Perform a full initial sync, finish every result page, and then persist the returned sync token for that account and calendar. Process incremental changes, including deletions, before replacing the token. Keep query parameters consistent with the API's sync restrictions. A `410` response invalidates that source's sync cursor and requires rebuilding its provider cache, not deleting the student's assignments or study preferences. See [Google incremental synchronization](https://developers.google.com/workspace/calendar/api/guides/sync).

An HTTPS webhook can signal that the source changed. Fetch the actual changes afterward; a notification is not an event payload or proof that the local calendar is current. Renew expiring watch channels and keep a bounded refresh fallback. See [Google push notifications](https://developers.google.com/workspace/calendar/api/guides/push).

### Publish and update study blocks

Recommended interaction: **Build schedule**, **Review changes**, then **Publish to NextStep Study**. The review should show creates, moves, and removals, along with the destination account and calendar. Future automatic publication needs its own explicit opt-in and a clear off switch.

Maintain a durable mapping between each local study block and its remote event. Give creation requests a stable, provider-valid event ID to make uncertain retries reconcilable. Google supports client-generated IDs and describes their role in avoiding duplicate creation in its [event creation guide](https://developers.google.com/workspace/calendar/api/guides/create-events).

Preserve at least:

```text
ownerUserId, providerAccountId, calendarId, localBlockId,
providerEventId, iCalUID, etag, lastPublishedRevision, lastSyncedAt
```

Google's event ID and iCalendar UID are different identifiers. Keep both. For recurring instances, retain the parent ID and original start time so a moved occurrence retains its identity. For all-day events, preserve date-only values and exclusive end dates. Keep an IANA timezone for recurring local times. See the [Google event resource](https://developers.google.com/workspace/calendar/api/v3/reference/events) and [recurring-event guide](https://developers.google.com/workspace/calendar/api/guides/recurringevents).

Only modify events that NextStep created and still owns according to its stored mapping. Do not rewrite imported work meetings or personal appointments. If the user moves a study block in the provider, show the conflict or adopt the move and pin it according to a documented preference. Reconcile an uncertain request by reading the provider before repeating it. Use revision/ETag checks so a newer edit is not silently overwritten.

## Proposed Apple Calendar and iCloud support

Apple Calendar is a calendar client; the account behind a displayed calendar might be iCloud, Google, Exchange, or another service. Identify that account before selecting a synchronization strategy. A Google-backed calendar displayed in Apple Calendar can use the Google integration.

### File import and subscriptions

The initial app's ICS files can be imported through Apple Calendar on Mac. A later hosted ICS feed would offer a read-only subscription whose refresh is controlled by the calendar client. It should be presented as a subscription, not two-way sync. Apple's [subscription guidance](https://support.apple.com/en-ca/guide/calendar/icl1022/mac) explains that subscribers cannot edit the feed's events.

A subscription feature is not implemented here. It would require an actual hosted feed, per-user access design, revocation, and a clear indication of the last successful update. Treat a private feed URL as a credential. Do not place it in screenshots, analytics, source code, or a public project export.

### Authenticated iCloud connection

Confirm the supported third-party authorization route available to the chosen integration before building it. Apple documents account authorization for supported third-party applications, with app-specific passwords as a fallback. App-specific passwords require two-factor authentication. Ordinary app sign-in is not evidence that calendar access has been granted. See [Apple third-party account access](https://support.apple.com/en-us/121539) and [app-specific passwords](https://support.apple.com/en-us/102654).

If a supported CalDAV connection is selected, implement it on a backend. Discover the account's principal, calendar collections, supported reports, and permissions. Store credentials securely. Keep each resource URI, UID, and ETag, and use conditional updates to detect conflicting edits. CalDAV standardizes calendar access and ETags; WebDAV collection synchronization can supply incremental changes where the server supports it. These standards describe the protocol, not a guarantee of a particular iCloud integration's authorization eligibility. See [RFC 4791](https://www.rfc-editor.org/rfc/rfc4791.html) and [RFC 6578](https://www.rfc-editor.org/rfc/rfc6578).

The NextStep browser client must not collect an Apple Account password, app-specific password, or OAuth secret.

## Shared synchronization contract

These are recommended product decisions for the next implementation phase:

- Preserve separate statuses for file snapshot, connected, refreshing, stale, attention required, and disconnected. An error must not appear as an empty calendar or a successful sync.
- Show the last successful refresh and the coverage interval. Recheck busy intervals before publishing a changed schedule.
- Keep local coursework independent of provider caches. Disconnecting a calendar must not erase assignments or study rules.
- Import cancelled occurrences, recurring exceptions, timezone changes, and transparent events correctly. Test a moved recurring meeting, an all-day event, and daylight-saving transitions.
- Create an outbound job once for a specific approved plan revision. Give each change an idempotency key and reconcile uncertain outcomes before retrying.
- Return the provider's confirmed result to the UI. A download, OAuth redirect, queued job, or HTTP request alone is not confirmation that a calendar changed.
- Make future automatic changes visible in a concise activity history. Allow users to pin a block or stop automatic publication.
- During an offline or failed refresh, keep the last data visible with its stale status. Do not claim conflict-free placement against an unavailable calendar.
- Remove stored access credentials when the user disconnects. Let the user choose whether already-created study events remain in the destination calendar.

## Integration acceptance checks

Before calling either provider integration complete, test connection and revocation, calendar selection, a real initial read, refresh after an external edit, recurrence exceptions, cancelled events, repeated publication without duplicates, a moved block, a removed block, a conflict with a newer provider edit, a network timeout after a possible write, expired authorization, and a different user's data isolation. Use a dedicated test calendar for outbound tests, with the target and changes explicitly authorized.
