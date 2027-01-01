import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { Brand, ThemeToggle, TrainingButton, TrainingCard, TrainingInput } from '../branding/components';
import { FeedbackBanner } from '../components/FeedbackBanner';
import { DraftDayFields } from './time/DraftDayFields';
import { ProjectSelect } from './time/ShiftDialog';
import { duration } from './time/format';
import '../branding/theme/time-assistant.css';

const browserPath = '/time/assistant/browser';
const options = { token: null, skipRefresh: true };

function PairedForm({ access, onSubmit, busy }) {
  const { schedule, projects, name } = access;
  if (schedule && !schedule.active) {
    return (
      <>
        <h1>Schedule paused for {name}</h1>
        <FeedbackBanner>Ask the employee to resume their schedule before making changes.</FeedbackBanner>
      </>
    );
  }
  if (schedule) {
    return (
      <>
        <div>
          <h1>Edit draft for {name}</h1>
          <p>Change one weekday in the monthly draft. Only the employee can confirm the month and send it for supervisor review.</p>
        </div>
        <form className="form-stack time-shift-form" onSubmit={onSubmit}>
          <TrainingInput label="Draft date" name="date" type="date" required min={schedule.startDate}
            hint={`Monday to Friday from ${schedule.startDate}`} />
          <DraftDayFields schedule={schedule} projects={projects} />
          <TrainingButton type="submit" loading={busy}>Save draft change</TrainingButton>
        </form>
      </>
    );
  }
  return (
    <>
      <div>
        <h1>Add hours for {name}</h1>
        <p>Enter a completed shift for review. A one-hour break is deducted up to the length of the shift.</p>
      </div>
      {projects.length ? (
        <form className="form-stack time-shift-form" onSubmit={onSubmit}>
          <ProjectSelect projects={projects} />
          <TrainingInput label="Start" name="start" type="datetime-local" required />
          <TrainingInput label="End" name="end" type="datetime-local" required />
          <TrainingButton type="submit" loading={busy}>Submit for review</TrainingButton>
        </form>
      ) : <FeedbackBanner>Ask the administrator to add projects first.</FeedbackBanner>}
    </>
  );
}

export function TimeAssistantPage() {
  const [access, setAccess] = useState(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const check = useCallback(async (signal) => {
    setError('');
    try {
      const current = await api.get(browserPath, { ...options, signal });
      if (!signal?.aborted) setAccess(current);
      if (current.paired) setCode('');
    } catch (error) {
      if (!signal?.aborted) setError(error.message);
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    check(controller.signal);
    return () => controller.abort();
  }, [check]);

  const request = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api.post(browserPath + '/request', {}, options);
      setCode(result.code.match(/.{4}/g).join('-'));
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  };

  const submit = async (event) => {
    event.preventDefault();
    const { schedule } = access;
    if (busy || (schedule && !schedule.active)) return;
    const form = event.currentTarget;
    const { date, ...entry } = Object.fromEntries(new FormData(form));
    setError('');
    setNotice('');
    if (schedule) {
      const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
      if (!date || date < schedule.startDate || !weekday || weekday > 5) {
        return setError('Choose a weekday on or after the schedule start date.');
      }
      if (entry.action === 'adjust' && entry.start >= entry.end) {
        return setError('End must be after start on the same day.');
      }
    }
    setBusy(true);
    try {
      if (schedule) {
        await api.put(`${browserPath}/days/${date}`, entry, options);
        const change = entry.action === 'adjust' ? `${entry.project} · ${entry.start} – ${entry.end}`
          : entry.action === 'skip' ? 'Day skipped' : 'Schedule restored';
        setNotice(`${date} · ${change}. Draft saved for employee confirmation.`);
        form.elements.namedItem('date').value = '';
      } else {
        const result = await api.post(browserPath + '/entries', entry, options);
        setNotice(`${entry.project} · ${entry.start.replace('T', ' ')} – ${entry.end.replace('T', ' ')} · ${duration(result.paidMinutes)} after break. Pending review.`);
        form.reset();
      }
    } catch (error) {
      if (error.code === 'PAIR_REQUIRED') setAccess({ paired: false });
      setError(error.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="assistant-page">
      <div className="time-line"><Brand /><ThemeToggle compact /></div>
      <TrainingCard className="time-panel">
        <p className="eyebrow">Time tracking · Berlin time</p>
        {access?.paired ? <PairedForm access={access} onSubmit={submit} busy={busy} /> : (
          <>
            <div>
              <h1>Pair this browser</h1>
              <p>Ask the employee to pair this browser to help with time tracking.</p>
            </div>
            {code && (
              <div className="time-shift-summary">
                <strong className="time-code">{code}</strong>
                <span>Valid for 10 minutes. The employee must enter this code under Time tracking → My hours → Assistant access.</span>
              </div>
            )}
            <div className="time-actions">
              {access && <TrainingButton loading={busy} onClick={request}>{code ? 'New code' : 'Get pairing code'}</TrainingButton>}
              {(code || error) && <TrainingButton variant="secondary" disabled={busy} onClick={() => check()}>Check connection</TrainingButton>}
              {!access && !error && <span role="status">Checking connection…</span>}
            </div>
          </>
        )}
        {error && <FeedbackBanner tone="danger">{error}</FeedbackBanner>}
        {notice && <FeedbackBanner tone="success">{notice}</FeedbackBanner>}
      </TrainingCard>
    </main>
  );
}
