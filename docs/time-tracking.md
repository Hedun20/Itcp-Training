# Time tracking

The module uses existing Training accounts. Deployment creates empty MongoDB collections and indexes automatically. No seed, new environment secrets, or changes to course roles are needed. The web client and API should be deployed together using the existing HTTPS origin and `/api/v1` proxy.

## First use

1. An administrator opens **Time tracking → Setup → Edit projects** and enters one project or location per line. A removed project stays on historical shifts.
2. In **Employee access**, enable the supervisors and managers first. Then enable employees, assign each employee a reviewer and enter the hourly rate in EUR. Unassigned staff can be reviewed by management. Rates can be added later, before approval.
3. Employees open **Time tracking**, select the work site or project, and use **Check in** and **Check out**. **Add hours** records a completed shift. **Missed check-out** corrects an open shift and records it as manual. Close open shifts before disabling access.
4. In **Team review**, select the month in which the shift began. Check the start, end and paid duration. Approve, or return the shift with a reason. The employee can correct and resubmit a returned shift. A reviewer must refresh after a competing edit or review.
5. Management selects **Export payroll Excel**. The download includes every approved shift for the month, including the manager's own approved hours, independent of screen filters. **Summary** shows per-employee and overall totals. **Shifts** lists the time, break, rate, amount, entry source and approval for each shift. A month with no approvals exports an empty workbook with headers and a zero total.

## Permissions

| Access | Allowed actions |
| --- | --- |
| Active Training user with tracking enabled | Record own hours and see own history |
| Time supervisor | Also review their current direct reports, without pay details |
| Time manager | Also review any other employee, see approved amounts and export payroll |
| Training administrator | Management access plus project, team, hourly rate and pairing settings, even without personal tracking |
| Paired browser | See the paired employee's name and active projects, submit completed shifts for that employee |

No reviewer can approve or return their own shifts. A second manager or administrator must review a manager's hours. Learner or instructor registration alone grants no time permissions. Switching off time tracking blocks new entries and time roles while preserving personal history. Disabling a Training account blocks sign-in.

The page is at `/time` for learners, `/instructor/time` for instructors and `/admin/time` for administrators.

## Optional assistant access

1. An administrator enables **Allow assistant pairing** only for the employee who needs it.
2. The assistant opens `/time-assistant` in a separate browser with no Training sign-in, selects **Get pairing code** and gives the one-time code to the employee.
3. Within ten minutes the employee opens **Time tracking → Assistant access** in their own signed-in browser and enters that code. Pair only a browser you trust. Never share a password or session cookie.
4. The assistant selects **Check connection**, verifies the displayed employee name and enters the actual project and completed interval provided by the employee. The shift is marked **Assistant entry** and follows the same review process.
5. **Revoke access** disconnects the browser. Pairing another browser replaces the first. The credential expires after 30 days or earlier if browser cookies are lost. Turning off pairing or tracking, disabling the account or resetting the password also revokes access.

Pairing uses a random HttpOnly, SameSite=Strict cookie scoped to `/api/v1/time/assistant/browser`. Only digests are stored in MongoDB. Configure `CLIENT_URL` to match the deployed origin. The assistant cannot check in live, view history, modify existing entries, change pay or approve hours. Pairing does not schedule any submissions.

## Calculation and storage

- Times are recorded to the minute. The server supplies live clock times. Manual input uses Berlin wall time. Nonexistent or ambiguous times during clock changes are rejected. The duration is actual elapsed time, including on daylight-saving weekends.
- A completed shift must last 1 minute to 24 hours and end by the current minute. There can be one open shift per employee. Pending and approved shifts block overlaps. Returned entries do not reserve time.
- Each shift deducts 60 minutes, capped at its duration. The entire shift belongs to its start month in Europe/Berlin. Approval locks the recorded hours and the current hourly rate. The amount is rounded to the nearest cent per shift. The workbook sums those stored amounts. No tax, overtime premium or payment transfer is applied.
- For example, 08:00 to 17:00 at EUR 25.00 per hour yields 480 paid minutes and EUR 200.00. Set the correct rate before approving historical hours. Approved entries cannot be edited in this release.
- The API uses a versioned time account per employee for atomic overlap and review checks on standalone MongoDB. Monthly queries project the selected period. Monitor document sizes and archive older records before reaching MongoDB's document limit on large histories. Existing Training audit logs record submissions, corrections, reviews, exports, setup and pairing changes.
