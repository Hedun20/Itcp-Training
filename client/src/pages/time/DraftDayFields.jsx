import { useState } from 'react';
import { TrainingInput, TrainingSelect } from '../../branding/components';
import { ProjectSelect } from './ShiftDialog';
import { scheduledEnd } from './format';

export function DraftDayFields({ schedule, projects, day }) {
  const [action, setAction] = useState(projects.length ? 'adjust' : 'skip');
  const project = day?.project || schedule.project;
  return (
    <>
      <TrainingSelect label="Change" name="action" value={action} onChange={(event) => setAction(event.target.value)}>
        <option value="adjust" disabled={!projects.length}>Adjust hours or project</option>
        <option value="skip">Skip this day</option>
        <option value="reset">Restore schedule</option>
      </TrainingSelect>
      {action === 'adjust' ? (
        <>
          <ProjectSelect projects={projects} initial={projects.includes(project) ? project : ''} />
          <div className="form-grid">
            <TrainingInput label="Start" name="start" type="time" required defaultValue={day?.start || schedule.startTime} />
            <TrainingInput label="End" name="end" type="time" required defaultValue={day?.end || scheduledEnd(schedule.startTime)} />
          </div>
          <p>Use Berlin time on the same day. The break deduction is one hour, capped at the shift length.</p>
        </>
      ) : <p>{action === 'skip'
        ? 'This date will be excluded from the draft. Use this for leave or a day off.'
        : 'Clear changes for this date and use the standard schedule and holiday settings.'}</p>}
    </>
  );
}
