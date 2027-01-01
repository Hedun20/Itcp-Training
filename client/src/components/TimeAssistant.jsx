import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { TrainingButton, TrainingCard, TrainingInput } from '../branding/components';
import { FeedbackBanner } from './FeedbackBanner';
import '../branding/theme/time-assistant.css';

export function TimeAssistant({ schedule }) {
  const [expires, setExpires] = useState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    api.get('/time/assistant', { signal: controller.signal })
      .then(({ expiresAt }) => setExpires(expiresAt))
      .catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, []);

  const change = async (event) => {
    event.preventDefault();
    const code = new FormData(event.currentTarget).get('code')?.replace(/[\s-]/g, '');
    setError('');
    setNotice('');
    setBusy(true);
    try {
      if (expires) {
        await api.delete('/time/assistant');
        setExpires(null);
        setNotice('Browser access revoked.');
      } else {
        const result = await api.post('/time/assistant/pair', { code });
        setExpires(result.expiresAt);
        setNotice('Browser paired. You can revoke access at any time.');
      }
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <TrainingCard className="time-panel">
      <details className="time-pair">
        <summary>Assistant access {expires && '· Paired'}</summary>
        <form className="form-stack" onSubmit={change}>
          <p>{schedule
            ? schedule.active
              ? 'The paired browser can see project names and your schedule, and edit individual draft days. Only you can confirm your month.'
              : 'Your schedule is paused. The paired browser can edit draft days only after you resume your schedule.'
            : 'One paired browser can see project names and submit your completed shifts for review.'}
            {' '}It cannot read your timesheet, see rates or approve hours.</p>
          {expires ? (
            <p>Paired until {new Date(expires).toLocaleString('en-GB', { timeZone: 'Europe/Berlin' })} Berlin time.</p>
          ) : expires === null && (
            <>
              <p>Ask your assistant to open <Link className="text-link" to="/time-assistant" target="_blank" rel="noopener">/time-assistant</Link> in its browser.
                Only enter a code from a browser you trust. Access lasts 30 days.</p>
              <TrainingInput label="Pairing code" required name="code" placeholder="ABCD-EF12-3456" autoComplete="off" maxLength={14} />
            </>
          )}
          {expires !== undefined && <TrainingButton type="submit" variant="secondary" loading={busy}>
            {expires ? 'Revoke access' : 'Pair browser'}
          </TrainingButton>}
          {error && <FeedbackBanner tone="danger">{error}</FeedbackBanner>}
          {notice && <FeedbackBanner tone="success">{notice}</FeedbackBanner>}
        </form>
      </details>
    </TrainingCard>
  );
}
