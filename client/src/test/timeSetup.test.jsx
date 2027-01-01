import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { TimeSetup } from '../pages/time/TimeSetup';

vi.mock('../api/client', () => ({ api: { get: vi.fn(), put: vi.fn() } }));

const employee = {
  id: '1', name: 'Alex', email: 'alex@example.org', role: 'learner', status: 'active', enabled: false,
  timeRole: 'employee', supervisorId: null, rateCents: null, assistantAllowed: false,
};
const supervisor = { ...employee, id: '2', name: 'Mo', email: 'mo@example.org', timeRole: 'supervisor', enabled: true };

describe('time tracking setup', () => {
  beforeEach(() => {
    api.get.mockResolvedValue({
      projects: ['North'],
      users: [employee, supervisor, { ...supervisor, id: '3', name: 'Jay', email: 'jay@example.org', status: 'disabled' }],
    });
    api.put.mockResolvedValue({});
  });

  it('saves an employee’s rate as cents, supervisor and explicit assistant permission', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(<TimeSetup onSaved={onSaved} />);
    await user.click(await screen.findByRole('button', { name: 'Manage Alex' }));
    const editor = within(screen.getByRole('dialog'));
    expect(editor.getByLabelText(/Allow assistant pairing/)).toBeDisabled();
    await user.click(editor.getByLabelText('Enable time tracking'));
    await user.click(editor.getByLabelText(/Allow assistant pairing/));
    expect(editor.queryByRole('option', { name: /Jay/ })).not.toBeInTheDocument();
    await user.selectOptions(editor.getByLabelText('Assigned supervisor'), '2');
    await user.type(editor.getByLabelText('Hourly rate (EUR)'), '40.55');
    await user.click(editor.getByRole('button', { name: 'Save access' }));
    expect(api.put).toHaveBeenCalledWith('/time/users/1', {
      enabled: true, timeRole: 'employee', rateCents: 4055, supervisorId: '2', assistantAllowed: true,
    });
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it('turns off pairing when disabling a profile and blocks inactive accounts', async () => {
    const user = userEvent.setup();
    render(<TimeSetup onSaved={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: 'Manage Jay' }));
    expect(screen.getByLabelText('Enable time tracking')).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Manage Mo' }));
    await user.click(screen.getByLabelText(/Allow assistant pairing/));
    await user.click(screen.getByLabelText('Enable time tracking'));
    await user.click(screen.getByRole('button', { name: 'Save access' }));
    expect(api.put).toHaveBeenCalledWith('/time/users/2', expect.objectContaining({
      enabled: false, assistantAllowed: false, rateCents: null, supervisorId: null,
    }));
  });

  it('prevents duplicate names and submits the full list of trimmed projects', async () => {
    const user = userEvent.setup();
    render(<TimeSetup onSaved={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: 'Edit projects' }));
    const field = screen.getByLabelText('Project or location names');
    await user.type(field, '{enter} NORTH ');
    await user.click(screen.getByRole('button', { name: 'Save projects' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/unique name/);
    expect(api.put).not.toHaveBeenCalled();
    await user.clear(field);
    await user.type(field, 'North {enter}{enter} South ');
    await user.click(screen.getByRole('button', { name: 'Save projects' }));
    expect(api.put).toHaveBeenCalledWith('/time/projects', { projects: ['North', 'South'] });
  });

  it('retains failed changes and explains management permissions', async () => {
    const user = userEvent.setup();
    api.put.mockRejectedValueOnce(new Error('Please retry'));
    render(<TimeSetup onSaved={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: 'Manage Mo' }));
    expect(screen.queryByRole('option', { name: /mo@example/ })).not.toBeInTheDocument();
    const role = screen.getByLabelText('Time role');
    await user.selectOptions(role, 'manager');
    expect(role).toHaveAccessibleDescription(/download payroll/);
    await user.click(screen.getByRole('button', { name: 'Save access' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Please retry');
    expect(role).toHaveValue('manager');
  });
});
