import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { Brand, ThemeToggle, TrainingButton, TrainingCard, TrainingInput } from '../branding/components';
import { FeedbackBanner } from '../components/FeedbackBanner';
import { ProjectSelect } from './time/ShiftDialog';
import { duration } from './time/format';
import '../branding/theme/time-assistant.css';

const browserPath = '/time/assistant/browser';
const options = { token: null, skipRefresh: true };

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
    const form = event.currentTarget;
    const entry = Object.fromEntries(new FormData(form));
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api.post(browserPath + '/entries', entry, options);
      setNotice(`${entry.project} · ${entry.start.replace('T', ' ')} – ${entry.end.replace('T', ' ')} · ${duration(result.paidMinutes)} after break. Pending review.`);
      form.reset();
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
        <div>
          <p className="eyebrow">Time tracking · Berlin time</p>
          <h1>{access?.paired ? `Add hours for ${access.name}` : 'Pair this browser'}</h1>
          <p>Assistant access only allows completed shifts to be sent for review. A one-hour break is deducted up to the length of each shift.</p>
        </div>
        {access?.paired ? access.projects.length ? (
          <form className="form-stack time-shift-form" onSubmit={submit}>
            <ProjectSelect projects={access.projects} />
            <TrainingInput label="Start" name="start" type="datetime-local" required />
            <TrainingInput label="End" name="end" type="datetime-local" required />
            <TrainingButton type="submit" loading={busy}>Submit for review</TrainingButton>
          </form>
        ) : <FeedbackBanner>Ask the administrator to add projects first.</FeedbackBanner> : (
          <>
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
