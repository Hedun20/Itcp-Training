import { useCallback, useEffect, useState } from 'react';
import { CalendarPlus, ChevronLeft, ChevronRight, Clock3, LogIn, LogOut, RefreshCw, Settings2, UsersRound } from 'lucide-react';
import { timeApi } from '../../api/time';
import { ErrorState, LoadingState, TrainingButton, TrainingCard } from '../../branding/components';
import { FeedbackBanner } from '../../components/FeedbackBanner';
import { PageHeader } from '../../components/PageHeader';
import { TimeAssistant } from '../../components/TimeAssistant';
import { ProjectSelect, ShiftDialog } from './ShiftDialog';
import { MonthlyDraft } from './MonthlyDraft';
import { ShiftList } from './ShiftList';
import { TimeSetup } from './TimeSetup';
import { berlinTime, shiftTime } from './format';

function MonthPicker({ month, change, disabled }) {
  const date = new Date(`${month}-01T00:00:00Z`);
  const step = (delta) => {
    date.setUTCMonth(date.getUTCMonth() + delta);
    change(date.toISOString().slice(0, 7));
  };
  return (
    <div className="time-month" role="group" aria-label="Reporting month">
      <TrainingButton iconOnly variant="ghost" icon={<ChevronLeft />} disabled={disabled || month <= '2000-01'} onClick={() => step(-1)}>Previous month</TrainingButton>
      <strong aria-live="polite">{date.toLocaleDateString('en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' })}</strong>
      <TrainingButton iconOnly variant="ghost" icon={<ChevronRight />} disabled={disabled || month >= berlinTime().slice(0, 7)} onClick={() => step(1)}>Next month</TrainingButton>
    </div>
  );
}

function TimeClock({ projects, shift, onAction, onSaved, busy, setBusy, onError }) {
  const submit = async (event) => {
    event.preventDefault();
    const project = new FormData(event.currentTarget).get('project');
    setBusy(true);
    try {
      if (shift) {
        await timeApi.checkOut(shift.id);
        onSaved('Checked out. Your hours are pending review.', berlinTime(shift.startAt).slice(0, 7));
      } else {
        const started = await timeApi.checkIn(project);
        onSaved(`Checked in at ${project}.`, berlinTime(started.startAt).slice(0, 7));
      }
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <TrainingCard className="time-panel">
      <div className="time-line">
        <div>
          <h2>{shift ? 'Checked in' : 'Start a shift'}</h2>
          <p>One hour is deducted for a break, up to the length of the shift.</p>
        </div>
        <TrainingButton variant="secondary" size="small" icon={<CalendarPlus size={17} />} disabled={!projects.length || busy} onClick={() => onAction('add')}>Add hours</TrainingButton>
      </div>
      {shift || projects.length ? (
        <form className="time-clock" onSubmit={submit}>
          {shift ? (
            <div className="time-detail">
              <strong>{shift.project}</strong>
              <span>Started {shiftTime(shift)}</span>
            </div>
          ) : <ProjectSelect projects={projects} disabled={busy} />}
          <div className="time-actions">
            {shift && <TrainingButton variant="secondary" disabled={busy} onClick={() => onAction('open', shift)}>Missed check-out</TrainingButton>}
            <TrainingButton type="submit" loading={busy} icon={shift ? <LogOut size={18} /> : <LogIn size={18} />}>
              {shift ? 'Check out' : 'Check in'}
            </TrainingButton>
          </div>
        </form>
      ) : <FeedbackBanner>Ask an administrator to add a project or location before you start.</FeedbackBanner>}
    </TrainingCard>
  );
}

export function TimePage() {
  const [month, setMonth] = useState(() => berlinTime().slice(0, 7));
  const [version, setVersion] = useState(0);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState('mine');
  const [filters, setFilters] = useState({ query: '', status: '' });
  const [dialog, setDialog] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const closeDialog = useCallback(() => setDialog(null), []);

  useEffect(() => {
    const controller = new AbortController();
    timeApi.month(month, controller.signal).then((result) => {
      if (!controller.signal.aborted) setData(result);
    }).catch((error) => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [month, version]);

  const reload = (nextMonth = month) => {
    setData(null);
    setError('');
    setFeedback(null);
    setMonth(nextMonth);
    setVersion((previous) => previous + 1);
  };
  const saved = (message, nextMonth) => {
    closeDialog();
    reload(nextMonth);
    setFeedback({ tone: 'success', message });
  };
  const showError = (error) => setFeedback({ tone: 'danger', message: error.message });
  const openDialog = (action, shift) => {
    setFeedback(null);
    setDialog({ action, shift });
  };
  const exportPayroll = async () => {
    setBusy(true);
    try {
      const file = await timeApi.payroll(month);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = `itcp-payroll-${month}.xlsx`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      setFeedback({ tone: 'success', message: `Payroll download started for ${month}.` });
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
    }
  };

  const selectTab = (name) => {
    setFeedback(null);
    setTab(name);
  };
  const team = tab === 'team' && data?.canReview;
  const setup = tab === 'setup' && data?.isAdmin;
  const personalSchedule = !team && data?.enabled && (
    <MonthlyDraft month={month} schedule={data.schedule} draft={data.draft} projects={data.projects}
      busy={busy} onSaved={saved} openShift={data.openShift} />
  );
  const pending = data?.team.filter((shift) => shift.status === 'pending').length;
  return (
    <div className="page-stack time-page">
      <PageHeader eyebrow="Berlin time" title="Time tracking" actions={!setup && (
        <div className="time-actions">
          <MonthPicker month={month} change={reload} disabled={busy} />
          <TrainingButton iconOnly variant="secondary" icon={<RefreshCw size={18} />} disabled={busy} onClick={() => reload()}>Refresh shifts</TrainingButton>
        </div>
      )} />
      {data && (data.canReview || data.isAdmin) && (
        <TrainingCard className="editor-tabs time-tabs" aria-label="Time tracking views">
          <button type="button" disabled={busy} aria-pressed={!team && !setup} onClick={() => selectTab('mine')}><Clock3 />My hours</button>
          {data.canReview && <button type="button" disabled={busy} aria-pressed={team} onClick={() => selectTab('team')}><UsersRound />Team review{pending > 0 && ` (${pending})`}</button>}
          {data.isAdmin && <button type="button" disabled={busy} aria-pressed={setup} onClick={() => selectTab('setup')}><Settings2 />Setup</button>}
        </TrainingCard>
      )}
      {feedback && <FeedbackBanner tone={feedback.tone} onDismiss={() => setFeedback(null)}>{feedback.message}</FeedbackBanner>}
      {error ? <ErrorState message={error} onRetry={() => reload()} /> : !data ? <LoadingState label="Loading shifts…" /> : setup ? (
        <TimeSetup onSaved={saved} />
      ) : (
        <>
          {data.schedule?.active && !data.openShift && personalSchedule}
          {!team && (data.enabled
            ? <TimeClock projects={data.projects} shift={data.openShift} onAction={openDialog} onSaved={saved} busy={busy} setBusy={setBusy} onError={showError} />
            : <FeedbackBanner>{data.isAdmin ? 'Use Setup to enable time tracking for your own account.' : 'Ask an administrator to enable time tracking for your account.'}</FeedbackBanner>)}
          {(!data.schedule?.active || data.openShift) && personalSchedule}
          {!team && data.enabled && data.assistantAllowed && <TimeAssistant schedule={data.schedule} />}
          <ShiftList key={tab} filters={filters} setFilters={setFilters} shifts={team ? data.team : data.shifts} team={team} editable={data.enabled}
            onAction={openDialog} busy={busy} onExport={team && data.canManage ? exportPayroll : null} />
          {dialog && <ShiftDialog {...dialog} projects={data.projects} onClose={closeDialog} onSaved={saved} />}
        </>
      )}
    </div>
  );
}
