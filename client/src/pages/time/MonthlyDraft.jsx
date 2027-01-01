import { useState } from 'react';
import { CalendarDays, Pencil, Settings2 } from 'lucide-react';
import { timeApi } from '../../api/time';
import { TrainingButton, TrainingCard, TrainingInput, TrainingModal } from '../../branding/components';
import { FeedbackBanner } from '../../components/FeedbackBanner';
import { DraftDayFields } from './DraftDayFields';
import { ProjectSelect } from './ShiftDialog';
import { berlinTime, duration, scheduledEnd } from './format';
import '../../branding/theme/time-draft.css';

const shortDate = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const monthTitle = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const labels = { skipped: 'Skipped', recorded: 'Recorded', holiday: 'Holiday', conflict: 'Inactive project' };
const shortLabels = { skipped: 'Off', recorded: 'In log', holiday: 'Hol', conflict: 'Fix' };
const changes = { manual: 'Edited by you', assistant: 'Edited by assistant' };

function ScheduleFields({ schedule, projects, month, active, setActive }) {
  const [startTime, setStartTime] = useState(schedule?.startTime || '08:00');
  const inactiveProject = schedule && !projects.includes(schedule.project);
  const end = scheduledEnd(startTime);
  return (
    <>
      {schedule && <label className="check-control">
        <input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} />
        Generate monthly drafts
      </label>}
      {active ? (
        <>
          <ProjectSelect projects={projects} initial={inactiveProject ? '' : schedule?.project}
            hint={inactiveProject ? 'The previous project is inactive. Choose another project.' : undefined} />
          <div className="form-grid">
            <TrainingInput label="First day" type="date" name="startDate" min="2000-01-01" max="2099-12-31"
              required defaultValue={schedule?.startDate || `${month}-01`} />
            <TrainingInput label="Start time" type="time" name="startTime" min="00:00" max="14:59" required
              value={startTime} onChange={(event) => setStartTime(event.target.value)} />
          </div>
          <div className="time-shift-summary" role="status">
            <strong>{end ? `Monday – Friday · ${startTime} – ${end}` : 'Choose a start time before 15:00.'}</strong>
            <span>8 paid hours per day after a 1-hour break. Only you can confirm a month for supervisor review.</span>
          </div>
          <label className="check-control">
            <input type="checkbox" name="excludeHolidays" defaultChecked={schedule?.excludeHolidays ?? true} />
            Skip public holidays in Hesse
          </label>
        </>
      ) : <FeedbackBanner>Pausing stops automatic drafts and assistant entries. Submitted hours stay on file.</FeedbackBanner>}
    </>
  );
}

function ReviewList({ days }) {
  return (
    <ul className="draft-review">
      {days.map((day) => (
        <li key={day.date}>
          <div className="time-detail">
            <strong>{shortDate.format(new Date(day.date))} · {day.project}</strong>
            <small>{day.start} – {day.end}{changes[day.source] && ` · ${changes[day.source]}`}</small>
          </div>
          <strong>{duration(day.paidMinutes)}</strong>
        </li>
      ))}
    </ul>
  );
}

function DraftDialog({ mode, day, schedule, month, draft, projects, planned, onSaved, onClose }) {
  const [active, setActive] = useState(true);
  const [attested, setAttested] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const review = mode === 'review';
  const title = day ? shortDate.format(new Date(day.date)) : review
    ? monthTitle.format(new Date(`${month}-01`)) : 'Work schedule';
  const button = day ? 'Save change' : review ? 'Submit for review' : active ? 'Save schedule' : 'Pause schedule';

  const submit = async (event) => {
    event.preventDefault();
    if (saving || (review && (!draft.canConfirm || !attested))) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setError('');
    if (day && fields.action === 'adjust' && fields.end <= fields.start) {
      return setError('End must be after start on the same day.');
    }
    setSaving(true);
    try {
      if (day) {
        await timeApi.changeDay(day.date, fields);
        onSaved(`Draft updated for ${title}.`);
      } else if (review) {
        await timeApi.confirmMonth(draft);
        onSaved(`${title} confirmed. Your hours are pending supervisor review.`);
      } else {
        const settings = active
          ? { ...fields, active, excludeHolidays: !!fields.excludeHolidays }
          : { ...schedule, active };
        await timeApi.schedule(settings);
        onSaved(active ? 'Work schedule saved.' : 'Work schedule paused.');
      }
    } catch (failure) {
      setError(failure.message);
      if (review) setAttested(false);
      setSaving(false);
    }
  };

  return (
    <TrainingModal open onClose={saving ? undefined : onClose} eyebrow="Monthly draft · Berlin time"
      title={title} description={review
        ? `${planned.length} shifts · ${duration(draft.paidMinutes)} after breaks. Check each shift before confirming.`
        : day ? 'This change applies to one draft day.' : 'These settings apply to all unconfirmed months from the first day.'}
      footer={<>
        <TrainingButton variant="ghost" disabled={saving} onClick={onClose}>Cancel</TrainingButton>
        <TrainingButton form="draft-form" type="submit" disabled={review && !attested} loading={saving}>{button}</TrainingButton>
      </>}
    >
      <form className="form-stack time-shift-form draft-form" id="draft-form" onSubmit={submit}>
        {day ? <DraftDayFields schedule={schedule} projects={projects} day={day} /> : review ? (
          <>
            <ReviewList days={planned} />
            <label className="check-control">
              <input type="checkbox" checked={attested} required onChange={(event) => setAttested(event.target.checked)} />
              I confirm these are the hours I worked.
            </label>
          </>
        ) : <ScheduleFields schedule={schedule} projects={projects} month={month} active={active} setActive={setActive} />}
        {error && <FeedbackBanner tone="danger">{error}</FeedbackBanner>}
      </form>
    </TrainingModal>
  );
}

function Calendar({ days, project, onEdit, busy }) {
  return (
    <div className="draft-calendar">
      {['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((day) => <span className="draft-weekday" key={day}>{day}</span>)}
      {days.map(day => {
        const date = new Date(day.date);
        const changed = changes[day.source];
        const editable = day.status !== 'recorded';
        const hours = day.paidMinutes % 60 ? duration(day.paidMinutes) : `${day.paidMinutes / 60}h`;
        const interval = `${day.start} – ${day.end}`;
        const details = day.status === 'planned' ? `${interval} · ${day.project}` : labels[day.status];
        const label = [shortDate.format(date), details, changed].filter(Boolean).join(' · ');
        return (
          <button type="button" className={`draft-date draft-date--${day.status}${changed ? ' draft-date--changed' : ''}`}
            key={day.date} style={{ gridColumn: date.getUTCDay() }} disabled={busy || !editable}
            title={label} aria-label={editable ? `Edit ${day.date} · ${label}` : label} onClick={() => onEdit(day)}>
            <span>{date.getUTCDate()}{changed && <Pencil aria-hidden="true" size={12} />}</span>
            {day.status === 'planned' ? (
              <>
                <strong>{hours}</strong>
                <small>{interval}{day.project !== project && ` · ${day.project}`}</small>
              </>
            ) : (
              <strong><span className="draft-full">{labels[day.status]}</span><span className="draft-short">{shortLabels[day.status]}</span></strong>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function MonthlyDraft({ schedule, month, draft, projects, busy, onSaved, openShift }) {
  const [modal, setModal] = useState(null);
  const active = schedule?.active;
  const needsCheckout = openShift && berlinTime(openShift.startAt).slice(0, 7) <= month;
  const planned = draft?.days.filter(day => day.status === 'planned') || [];
  const conflicts = draft?.days.some(day => day.status === 'conflict');
  const changed = draft?.days.filter(day => day.source === 'assistant') || [];
  const last = planned.at(-1);
  return (
    <TrainingCard className="time-panel draft-panel">
      <div className="time-line">
        <div>
          <h2><CalendarDays size={20} aria-hidden="true" /> Monthly draft</h2>
          {active ? <p>{schedule.project} · Mon – Fri · {schedule.startTime} – {scheduledEnd(schedule.startTime)} · 1h&nbsp;break</p>
            : <p>{schedule ? 'Schedule paused.' : 'Plan 8 paid hours each weekday. Review and confirm once a month.'}</p>}
        </div>
        <TrainingButton size="small" variant="secondary" icon={<Settings2 size={16} />}
          disabled={busy || (!projects.length && !active)} onClick={() => setModal({ mode: 'settings' })}>
          {active ? 'Edit schedule' : schedule ? 'Resume schedule' : 'Set up schedule'}
        </TrainingButton>
      </div>
      {draft?.confirmed ? (
        <details className="draft-confirmed">
          <summary>Month confirmed · {duration(draft.paidMinutes)} submitted for review</summary>
          <ReviewList days={planned} />
        </details>
      ) : active && draft?.days.length ? (
        <>
          <div className="time-line">
            <div className="time-detail">
              <strong>{duration(draft.paidMinutes)} · {planned.length} planned {planned.length === 1 ? 'day' : 'days'}</strong>
              <span>Select a date to adjust hours or skip a day. Existing shifts stay in My shifts.</span>
            </div>
            <TrainingButton disabled={busy || !draft.canConfirm || !planned.length || conflicts || !!needsCheckout}
              onClick={() => setModal({ mode: 'review' })}>Review month</TrainingButton>
          </div>
          <Calendar days={draft.days} project={schedule.project} busy={busy} onEdit={(day) => setModal({ mode: 'day', day })} />
          {changed.length > 0 && <p>Assistant changes · {changed.map(day => shortDate.format(new Date(day.date))).join(', ')}</p>}
          {conflicts ? <FeedbackBanner tone="danger">An inactive project needs attention. Select a day marked “Fix” or edit the schedule.</FeedbackBanner>
            : needsCheckout ? <p>Close your open shift to confirm the month.</p>
              : !draft.canConfirm && <p>{last
              ? `Confirmation opens after the last planned shift on ${shortDate.format(new Date(last.date))} at ${last.end} Berlin time. Refresh then.`
              : 'No planned hours to submit for this month.'}</p>}
        </>
      ) : active && <p>No draft days this month. Your schedule starts on {schedule.startDate}.</p>}
      {modal && <DraftDialog {...modal} projects={projects} schedule={schedule} month={month} draft={draft}
        planned={planned} onSaved={onSaved} onClose={() => setModal(null)} />}
    </TrainingCard>
  );
}
