# Time tracking

The module uses existing Training accounts. Deployment creates empty MongoDB collections and indexes automatically. No seed, new environment secrets, or changes to course roles are needed. The web client and API should be deployed together using the existing HTTPS origin and `/api/v1` proxy.

## First use

1. An administrator opens **Time tracking → Setup → Edit projects** and enters one project or location per line. A removed project stays on historical shifts.
2. In **Employee access**, enable the supervisors and managers first. Then enable employees, assign each employee a reviewer and enter the hourly rate in EUR. Unassigned staff can be reviewed by management. Rates can be added later, before approval.
3. Employees can set up a personal monthly draft as described below, or select the work site or project in **Time tracking** and use **Check in** and **Check out**. **Add hours** records a completed shift. **Missed check-out** corrects an open shift and records it as manual. Close open shifts before disabling access.
4. In **Team review**, select the month in which the shift began. Check the start, end and paid duration. Approve, or return the shift with a reason. The employee can correct and resubmit a returned shift. A reviewer must refresh after a competing edit or review.
5. Management selects **Export payroll Excel**. The download includes every approved shift for the month, including the manager's own approved hours, independent of screen filters. **Summary** shows per-employee and overall totals. **Shifts** lists the time, break, rate, amount, entry source and approval for each shift. A month with no approvals exports an empty workbook with headers and a zero total.

## Personal monthly drafts

Employees with time tracking enabled can use a recurring weekday schedule. No daily check-in or check-out is needed for scheduled work.

1. Open **Time tracking → Monthly draft → Set up schedule**. Choose an active project, the first covered date, and a start time. The default is Monday through Friday from 08:00 to 17:00 in Europe/Berlin, including a one-hour break for eight paid hours. A start between 00:00 and 14:59 keeps the scheduled interval within one day.
2. **Skip public holidays in Hesse** is selected by default. It follows the [state calendar](https://innen.hessen.de/buerger-staat/feiertage). For example, January 2027 has 20 planned days and 160 paid hours when January 1 is skipped. Turn off this option if the calendar does not apply.
3. Select a weekday to adjust time or project, skip a day off or restore the schedule. An explicit adjustment can include a worked holiday. Use **Add hours** for an actual weekend or overnight shift. A day touched by an existing shift, including one returned for correction, is excluded from the draft total. Use **My shifts** for those records.
4. After the last planned shift ends, close any open shift and resolve inactive projects. Open **Review month**, verify the dates and actual hours, check the confirmation box and choose **Submit for review**. Leave unworked days out. There is nothing to submit if no planned days remain.
5. The supervisor receives the confirmed shifts for normal review. Confirmation alone never adds a payment to Excel. A returned shift can be corrected separately in **My shifts** while the original monthly confirmation remains on file.

The server builds each draft from the saved schedule and individual changes when a month is opened. No scheduler or background sign-in is needed. Changing the schedule applies to unconfirmed months from the selected first day. Pausing hides drafts until resumed and keeps past confirmations. Drafts are separate from attendance and are excluded from team review and payroll. If the preview changes before submission, refresh it and check the new totals. A single version-checked database write stores the confirmation and the pending shifts together.

## Permissions

| Access | Allowed actions |
| --- | --- |
| Active Training user with tracking enabled | Manage a personal schedule, confirm own draft, record own hours and see own history |
| Time supervisor | Also review their current direct reports, without pay details |
| Time manager | Also review any other employee, see approved amounts and export payroll |
| Training administrator | Management access plus project, team, hourly rate and pairing settings, even without personal tracking |
| Paired browser | See the paired employee's name, active projects and schedule settings. With a schedule, change unconfirmed draft days only. Without a schedule, submit completed shifts for review |

No reviewer can approve or return their own shifts. A second manager or administrator must review a manager's hours. Learner or instructor registration alone grants no time permissions. Switching off time tracking blocks new entries and time roles while preserving personal history. Disabling a Training account blocks sign-in.

The page is at `/time` for learners, `/instructor/time` for instructors and `/admin/time` for administrators.

## Optional assistant access

1. An administrator enables **Allow assistant pairing** only for the employee who needs it.
2. The assistant opens `/time-assistant` in a separate browser with no Training sign-in, selects **Get pairing code** and gives the one-time code to the employee.
3. Within ten minutes the employee opens **Time tracking → Assistant access** in their own signed-in browser and enters that code. Pair only a browser you trust. Never share a password or session cookie.
4. The assistant selects **Check connection** and verifies the displayed employee name. With an active schedule, select a date and choose **Adjust hours or project**, **Skip this day** or **Restore schedule**. The employee can see assistant changes in the draft and must personally confirm the month. A paused schedule blocks all assistant changes. Only employees who have never set a schedule can use the separate completed-shift submission form through pairing.
5. **Revoke access** disconnects the browser. Pairing another browser replaces the first. The credential expires after 30 days or earlier if browser cookies are lost. Turning off pairing or tracking, disabling the account or resetting the password also revokes access.

Pairing uses a random HttpOnly, SameSite=Strict cookie scoped to `/api/v1/time/assistant/browser`. Only digests are stored in MongoDB. Configure `CLIENT_URL` to match the deployed origin. The assistant cannot check in live, view history, change schedule settings, confirm a month, modify submitted entries, change pay or approve hours. Pairing does not schedule any submissions. Audit records include the entry source, draft changes and employee confirmation.

## Calculation and storage

- Times are recorded to the minute. The server supplies live clock times. Manual input uses Berlin wall time. Nonexistent or ambiguous times during clock changes are rejected. The duration is actual elapsed time, including on daylight-saving weekends.
- A completed shift must last 1 minute to 24 hours and end by the current minute. There can be one open shift per employee. Pending and approved shifts block overlaps. Returned entries do not reserve time.
- Each shift deducts 60 minutes, capped at its duration. The entire shift belongs to its start month in Europe/Berlin. Approval locks the recorded hours and the current hourly rate. The amount is rounded to the nearest cent per shift. The workbook sums those stored amounts. No tax, overtime premium or payment transfer is applied.
- For example, 08:00 to 17:00 at EUR 25.00 per hour yields 480 paid minutes and EUR 200.00. Set the correct rate before approving historical hours. Approved entries cannot be edited in this release.
- The API uses a versioned time account per employee for atomic overlap and review checks on standalone MongoDB. Monthly queries project the selected period. Monitor document sizes and archive older records before reaching MongoDB's document limit on large histories. Existing Training audit logs record submissions, corrections, reviews, exports, setup and pairing changes.
