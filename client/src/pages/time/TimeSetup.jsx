import { useEffect, useState } from 'react';
import { MapPin, Pencil, Search, UsersRound } from 'lucide-react';
import { api } from '../../api/client';
import {
  Badge, ErrorState, LoadingState, TrainingButton, TrainingCard, TrainingInput, TrainingModal, TrainingSelect,
} from '../../branding/components';
import { FeedbackBanner } from '../../components/FeedbackBanner';
import { euros } from './format';
import '../../branding/theme/time-setup.css';

const permissions = {
  employee: 'Can submit personal shifts.',
  supervisor: 'Can review assigned employees’ shifts. Rates and payroll are private.',
  manager: 'Can review all teams, see pay amounts and download payroll.',
};

function ProfileFields({ user, users }) {
  const active = user.status === 'active';
  const [enabled, setEnabled] = useState(active && user.enabled);
  const [role, setRole] = useState(user.timeRole);
  const supervisors = users.filter((item) => item.id !== user.id && item.status === 'active'
    && (item.role === 'admin' || (item.enabled && ['manager', 'supervisor'].includes(item.timeRole))));

  const inactiveSupervisor = user.supervisorId && !supervisors.some((item) => item.id === user.supervisorId);

  return (
    <>
      <label className="check-control">
        <input type="checkbox" name="enabled" checked={enabled} disabled={!active} onChange={(event) => setEnabled(event.target.checked)} />
        Enable time tracking
      </label>
      {!active && <FeedbackBanner>Activate this account in Users before enabling time tracking.</FeedbackBanner>}
      <TrainingSelect label="Time role" name="timeRole" value={role} onChange={(event) => setRole(event.target.value)}
        hint={user.role === 'admin' ? 'Training administrators always have management access.' : permissions[role]}>
        <option value="employee">Employee</option>
        <option value="supervisor">Supervisor</option>
        <option value="manager">Manager</option>
      </TrainingSelect>
      <TrainingSelect label="Assigned supervisor" name="supervisorId" defaultValue={user.supervisorId || ''}
        hint={inactiveSupervisor ? 'The previous supervisor is unavailable. Select another reviewer or choose management only.' : undefined}>
        {inactiveSupervisor && <option value={user.supervisorId} disabled>Unavailable supervisor</option>}
        <option value="">Management only</option>
        {supervisors.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.email}</option>)}
      </TrainingSelect>
      <TrainingInput label="Hourly rate (EUR)" name="rate" type="number" step="0.01" min="0.01" max="10000"
        defaultValue={user.rateCents == null ? '' : (user.rateCents / 100).toFixed(2)}
        hint="Set a rate before approving shifts." />
      <label className="check-control">
        <input type="checkbox" name="assistantAllowed" disabled={!enabled} defaultChecked={user.assistantAllowed} />
        Allow assistant pairing for draft changes or, without a schedule, completed shift submissions.
      </label>
    </>
  );
}

function projectNames(value) {
  return value.split('\n').map((line) => line.trim()).filter(Boolean);
}

function ProjectFields({ projects }) {
  const [value, setValue] = useState(projects.join('\n'));
  const names = projectNames(value);
  const removed = projects.filter((name) => !names.includes(name));
  return (
    <>
      <TrainingInput multiline rows={7} label="Project or location names" name="projects"
        value={value} onChange={(event) => setValue(event.target.value)}
        hint="One name per line. Use up to 200 distinct names, each 100 characters or fewer." />
      {removed.length > 0 && <FeedbackBanner title="These options will disappear from check-in">{removed.join(', ')}</FeedbackBanner>}
    </>
  );
}

function SetupEditor({ user, setup, onClose, onSaved }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setError('');
    setSaving(true);
    try {
      if (user) {
        if (!data.has('supervisorId')) throw new Error('Choose a supervisor or management only.');
        const rate = data.get('rate');
        await api.put(`/time/users/${user.id}`, {
          enabled: data.has('enabled'),
          timeRole: data.get('timeRole'),
          supervisorId: data.get('supervisorId') || null,
          rateCents: rate ? Math.round(Number(rate) * 100) : null,
          assistantAllowed: data.has('assistantAllowed'),
        });
      } else {
        const projects = projectNames(data.get('projects'));
        if (projects.length > 200 || projects.some((name) => name.length > 100)) {
          throw new Error('Use up to 200 names of at most 100 characters each.');
        }
        if (new Set(projects.map((name) => name.toLowerCase())).size !== projects.length) {
          throw new Error('Each project or location must have a unique name.');
        }
        await api.put('/time/projects', { projects });
      }
      onClose();
      onSaved(user ? `Time settings saved for ${user.name}.` : 'Projects and locations saved.');
    } catch (failure) {
      setError(failure.message);
      setSaving(false);
    }
  }

  return (
    <TrainingModal open onClose={saving ? undefined : onClose} eyebrow="Time tracking"
      title={user ? user.name : 'Edit projects and locations'}
      description={user ? user.email : 'These choices appear at check-in for all employees.'}
      footer={<>
        <TrainingButton variant="ghost" disabled={saving} onClick={onClose}>Cancel</TrainingButton>
        <TrainingButton form="time-setup" type="submit" loading={saving}>{user ? 'Save access' : 'Save projects'}</TrainingButton>
      </>}
    >
      <form className="form-stack time-setup-form" id="time-setup" onSubmit={submit}>
        {user ? <ProfileFields user={user} users={setup.users} /> : <ProjectFields projects={setup.projects} />}
        {error && <FeedbackBanner tone="danger">{error}</FeedbackBanner>}
      </form>
    </TrainingModal>
  );
}

export function TimeSetup({ onSaved }) {
  const [setup, setSetup] = useState(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    api.get('/time/setup', { signal: controller.signal }).then(setSetup).catch((failure) => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [reload]);

  if (error) return <ErrorState message={error} onRetry={() => setReload((count) => count + 1)} />;
  if (!setup) return <LoadingState compact label="Loading time settings…" />;

  const { projects, users } = setup;
  const visible = users.filter((user) => `${user.name} ${user.email}`.toLowerCase().includes(query.trim().toLowerCase()));
  const names = new Map(users.map((user) => [user.id, user.name]));

  return (
    <div className="time-setup">
      <TrainingCard className="time-setup-panel">
        <header>
          <h2><MapPin size={20} aria-hidden="true" /> Projects and locations</h2>
          <TrainingButton variant="secondary" size="small" icon={<Pencil size={15} />} onClick={() => setEditing({})}>Edit projects</TrainingButton>
        </header>
        {projects.length ? (
          <ul className="time-setup-projects">{projects.map((name) => <li key={name}>{name}</li>)}</ul>
        ) : <p className="muted">Add a project or location so employees can check in.</p>}
      </TrainingCard>
      <TrainingCard className="time-setup-panel">
        <header>
          <h2><UsersRound size={20} aria-hidden="true" /> Employee access</h2>
          <div className="search-field">
            <Search size={18} aria-hidden="true" />
            <TrainingInput type="search" aria-label="Find employee" placeholder="Search name or email" value={query} onChange={(event) => setQuery(event.target.value)} />
          </div>
        </header>
        {!visible.length && <p className="muted">No matching accounts.</p>}
        <ul className="time-setup-users">
          {visible.map((user) => (
            <li key={user.id}>
              <div><strong>{user.name}</strong><small>{user.email}</small></div>
              <div>
                <Badge tone={user.enabled ? 'success' : 'neutral'}>{user.enabled ? user.timeRole : 'Off'}</Badge>
                {user.role === 'admin' && <Badge tone="accent">Admin</Badge>}
                {user.supervisorId && <small>Reports to {names.get(user.supervisorId) || 'unavailable supervisor'}</small>}
              </div>
              <span>{user.rateCents == null ? 'No rate' : `${euros(user.rateCents)}/h`}</span>
              <TrainingButton variant="secondary" size="small" aria-label={`Manage ${user.name}`} onClick={() => setEditing({ user })}>Manage</TrainingButton>
            </li>
          ))}
        </ul>
      </TrainingCard>
      {editing && <SetupEditor user={editing.user} setup={setup} onClose={() => setEditing(null)} onSaved={onSaved} />}
    </div>
  );
}
