# One Report and Monthly Report: shared reporting rules

Both reporting views now derive their task, time, attendance, capacity, QC and delivery summaries from `js/oneReportEngine.js`. Monthly Report projects its employee-level tables from the shared model; it no longer runs its separate time/attendance engine. Its additional role-specific activity views remain available.

## Calculation behaviour

- Saved sessions are deduplicated, overlapping and break intervals are corrected, and only the portion inside the selected report dates is credited. Historical aggregate records contribute hours but are not treated as check-ins or individual work sessions. Running timers appear only after their log is saved. Recorded net durations are capped by the non-overlapping non-break interval rather than double-deducting breaks. In-place source corrections invalidate the normalisation cache; newer duplicate revisions win deterministically. A session crossing midnight is split in exact integer seconds across daily rows, and aggregate hours are attributed to their recorded date separately from attendance.
- Attendance requires a check-in. A task log is not evidence of attendance. Missing check-ins are **unverified**, not confirmed absences. Official holidays, approved Saturday offs and full/half-day approved leave adjust capacity and the unverified-day count. Missing calendar sources are marked in report notes.
- Utilisation is logged time divided by adjusted scheduled capacity; a zero denominator is N/A. Current-month comparisons use the equivalent elapsed calendar days in the previous month. Completed-month comparisons use the full previous calendar month.
- On-time delivery includes only completions with both a recorded deadline and a recorded completion timestamp. A missing task record with a time log has unknown status, not an invented completion. QC results without an explicit approved/rework outcome are not treated as passes. Creator quality is separate from reviewer activity. QC score requires a recorded numeric score (0–100), not an inferred pass percentage; absent score/rating is N/A in UI and exports. Unclassified rework is not assumed to be client-requested.
- Employee scope is shared: admins/managers can view all staff, leads are restricted to themselves and their configured direct reports, and employees can view only themselves. The all-employee KPI totals count employee-task contributions; the Monthly Report task list now uses the same employee-task contribution grain. Logged work without an eligible assigned task appears separately in timing details and does not increase assigned or completion counts.
- Historical task state still depends on the source records available at report time. Immutable month-end snapshots have not been implemented.

## Reconciliation controls

Every report verifies that the employee, client, matrix, category, task, daily and scorecard hour totals reconcile in seconds; assignment, source, status, delivery and rework counts reconcile to the corresponding contribution rows; creator QC and attendance break totals match the scorecard. Any discrepancy adds a report warning. Client timing uses the same canonical client keys and apportions log time once, while assignment counts belong only to the task’s canonical client. Shoot group time is person-hours; elapsed duration is N/A when exact non-break intervals cannot be determined.

## Firebase monthly reviews

The new Goals & Feedback panel stores reviews at `report_reviews/{employeeFirebaseUid}/{YYYY-MM}`. The employee writes `employee`, and a permitted manager writes `manager`. The UI does not silently claim a local save was synced. An employee's previous local goals/self-assessment draft is recoverable when no cloud employee entry exists; it is only migrated after the employee chooses Save.

Before enabling production review storage:

1. Review and merge **only** the new top-level `report_reviews` section of `FIREBASE_RULES_READY_TO_COPY.json` into the currently deployed Realtime Database rules. Do not blindly overwrite production rules with the entire repository template.
2. Verify that employee login profiles contain their Firebase Authentication UID, and that designated managers have the trusted `reportAdmin`/`reportManager` custom claim or an approved verified-email identity covered by those review rules.
3. Test owner and manager reads, owner-only assessment writes, manager-only feedback writes, and unrelated-user denial using the Firebase Rules Emulator or a staging project. No production rules were deployed by this change.
4. The existing broad `worksync` rules require a separate server-side access review. Frontend role filtering is not a substitute for Firebase authorization of raw reports.

## Regression checks

`npx vitest run src/services/ReportReconciliation.test.ts src/services/OneReportEngine.test.ts src/services/OneReportEngine.deep.test.ts src/services/OneReportFullVerification.test.ts src/services/OneReportLeaveAndCalendar.test.ts src/services/MyMonthlyReport.test.ts`

The reconciliation suite covers identical calculations, leave and holidays, overlapping sessions/breaks, period boundaries, delivery deadlines, lead scoping, and separate employee/manager review write payloads. It uses controlled sample data, not production Firebase records.
