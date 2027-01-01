import { useState } from 'react';
import { Check, FileSpreadsheet, Pencil, Search, Undo2 } from 'lucide-react';
import { Badge, TrainingButton, TrainingCard, TrainingInput, TrainingSelect } from '../../branding/components';
import { duration, euros, shiftTime } from './format';

const statuses = {
  pending: { label: 'Pending', tone: 'warning' },
  approved: { label: 'Approved', tone: 'success' },
  returned: { label: 'Returned', tone: 'danger' },
  open: { label: 'In progress', tone: 'accent' },
};
const sources = { schedule: 'Work schedule', manual: 'Manual entry', assistant: 'Assistant entry', clock: 'Time clock' };

function ShiftRow({ shift, team, editable, onAction }) {
  const { status, name, project, paidMinutes, breakMinutes, rateCents, amountCents } = shift;
  return (
    <li className="time-row">
      <div className="time-detail">
        <strong>{team && `${name} · `}{project}</strong>
        <span>{shiftTime(shift)}</span>
        <small>{sources[shift.source]}{shift.confirmedMonth && ` · Month confirmed by employee (${shift.confirmedMonth})`}{shift.reviewerName && ` · Reviewed by ${shift.reviewerName}`}</small>
      </div>
      {status !== 'open' && (
        <div className="time-detail">
          <strong>{duration(paidMinutes)}</strong>
          <small>{breakMinutes} min break</small>
          {Number.isInteger(amountCents) && <small>{euros(amountCents)} at {euros(rateCents)}/h</small>}
        </div>
      )}
      <div className="time-status">
        <Badge tone={statuses[status].tone}>{statuses[status].label}</Badge>
        {shift.reason && <span>{shift.reason}</span>}
      </div>
      {team && status === 'pending' && (
        <div className="time-actions">
          <TrainingButton variant="secondary" size="small" icon={<Undo2 size={16} />} onClick={() => onAction('return', shift)}>Return</TrainingButton>
          <TrainingButton size="small" icon={<Check size={16} />} onClick={() => onAction('approve', shift)}>Approve</TrainingButton>
        </div>
      )}
      {!team && editable && status === 'returned' && (
        <TrainingButton variant="secondary" size="small" icon={<Pencil size={16} />} onClick={() => onAction('returned', shift)}>Correct hours</TrainingButton>
      )}
    </li>
  );
}

export function ShiftList({ shifts, team, editable, onAction, onExport, busy, filters, setFilters }) {
  const [limit, setLimit] = useState(50);
  const { query, status } = filters;
  const selected = team ? shifts.filter((shift) =>
    `${shift.name} ${shift.project}`.toLowerCase().includes(query.trim().toLowerCase())) : shifts;
  const visible = selected.filter((shift) => !team || !status || shift.status === status);
  const total = (key) => duration(selected.reduce((sum, shift) =>
    shift.status === key ? sum + shift.paidMinutes : sum, 0));
  return (
    <TrainingCard className="time-panel">
      <div className="time-line">
        <div>
          <h2>{team ? 'Team shifts' : 'My shifts'}</h2>
          <p>Approved {total('approved')} · Pending {total('pending')}</p>
        </div>
        {onExport && <TrainingButton variant="secondary" icon={<FileSpreadsheet size={18} />} loading={busy} onClick={onExport}>Export payroll Excel</TrainingButton>}
      </div>
      {onExport && <p>Excel includes all employees’ approved shifts starting in the selected month, regardless of the filters below.</p>}
      {team && (
        <div className="time-filters">
          <div className="search-field">
            <Search size={20} aria-hidden="true" />
            <TrainingInput type="search" aria-label="Search employee or project" placeholder="Search employee or project" value={query} onChange={(event) => setFilters({ status, query: event.target.value })} />
          </div>
          <TrainingSelect aria-label="Filter by status" value={status} onChange={(event) => setFilters({ query, status: event.target.value })}>
            <option value="">All statuses</option>
            {Object.entries(statuses).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
          </TrainingSelect>
        </div>
      )}
      {visible.length ? (
        <ul className="time-rows">
          {visible.slice(0, limit).map((shift) => <ShiftRow key={shift.id} shift={shift} team={team} editable={editable} onAction={onAction} />)}
        </ul>
      ) : <p className="time-empty" role="status">{shifts.length ? 'No shifts match these filters.' : 'No shifts for the selected month.'}</p>}
      {visible.length > limit && (
        <TrainingButton variant="secondary" onClick={() => setLimit(limit + 50)}>Show more shifts ({visible.length - limit} remaining)</TrainingButton>
      )}
    </TrainingCard>
  );
}
