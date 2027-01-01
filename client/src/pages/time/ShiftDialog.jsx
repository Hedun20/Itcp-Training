import { useState } from 'react';
import { timeApi } from '../../api/time';
import { TrainingButton, TrainingInput, TrainingModal, TrainingSelect } from '../../branding/components';
import { FeedbackBanner } from '../../components/FeedbackBanner';
import { berlinTime, duration, shiftTime } from './format';

export function ProjectSelect({ projects, initial = '', ...props }) {
  return (
    <TrainingSelect label="Project or location" name="project" required defaultValue={initial} {...props}>
      <option value="" disabled>Choose a project or location</option>
      {projects.map((name) => <option key={name}>{name}</option>)}
    </TrainingSelect>
  );
}

const titles = {
  approve: 'Approve hours',
  return: 'Return for correction',
  add: 'Add hours',
  returned: 'Correct hours',
  open: 'Enter missed check-out',
};

export function ShiftDialog({ action, shift, projects, onClose, onSaved }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const review = action === 'approve' || action === 'return';
  const retired = shift && !projects.includes(shift.project);
  const submit = async (event) => {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    if (action === 'return' && !fields.reason.trim()) return setError('Enter the correction needed.');
    if (!review && fields.end <= fields.start) return setError('End must be after start. For an overnight shift, change the end date.');
    setSaving(true);
    setError('');
    try {
      if (review) {
        await timeApi.review(shift, action, fields.reason?.trim());
        onSaved(action === 'approve' ? 'Hours approved for payroll.' : 'Hours returned for correction.');
      } else {
        await timeApi.submit(fields, shift?.id);
        onSaved('Hours submitted for review.', fields.start.slice(0, 7));
      }
    } catch (error) {
      setError(error.message);
      setSaving(false);
    }
  };

  return (
    <TrainingModal
      open
      onClose={saving ? undefined : onClose}
      eyebrow="Time tracking · Berlin time"
      title={titles[action]}
      description={review
        ? `${shift.name} · ${shift.project}`
        : 'Enter a completed shift of up to 24 hours. A one-hour break is deducted automatically, up to the length of the shift.'}
      footer={<>
        <TrainingButton variant="ghost" onClick={onClose} disabled={saving}>Cancel</TrainingButton>
        <TrainingButton form="time-shift" type="submit" loading={saving}>
          {review ? titles[action] : action === 'returned' ? 'Resubmit' : 'Submit for review'}
        </TrainingButton>
      </>}
    >
      <form className="form-stack time-shift-form" id="time-shift" onSubmit={submit}>
        {review ? (
          <>
            <div className="time-shift-summary">
              <strong>{shiftTime(shift)}</strong>
              <span>{duration(shift.paidMinutes)} after {shift.breakMinutes} min break</span>
            </div>
            {action === 'return'
              ? <TrainingInput multiline required name="reason" label="What needs correcting?" maxLength={500} />
              : <FeedbackBanner>Approval includes this shift in payroll and locks the hours against further edits.</FeedbackBanner>}
          </>
        ) : (
          <>
            {shift?.reason && <FeedbackBanner title="Requested correction">{shift.reason}</FeedbackBanner>}
            <ProjectSelect projects={retired ? [shift.project, ...projects] : projects} initial={shift?.project} disabled={saving}
              hint={retired ? `${shift.project} is inactive. You can keep it for this shift.` : undefined} />
            <div className="form-grid">
              <TrainingInput label="Start" name="start" type="datetime-local" min="2000-01-01T00:00" required disabled={saving}
                defaultValue={shift && berlinTime(shift.startAt)} />
              <TrainingInput label="End" name="end" type="datetime-local" min="2000-01-01T00:00" required disabled={saving}
                defaultValue={shift?.endAt ? berlinTime(shift.endAt) : ''} />
            </div>
          </>
        )}
        {error && <FeedbackBanner tone="danger">{error}</FeedbackBanner>}
      </form>
    </TrainingModal>
  );
}
