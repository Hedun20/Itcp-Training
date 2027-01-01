import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { TimePage } from '../pages/time/TimePage';
import { berlinTime } from '../pages/time/format';

vi.mock('../api/client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));

const schedule = { active: true, project: 'Remote', startDate: '2027-01-01', startTime: '08:00', excludeHolidays: true };
const day = { project: 'Remote', start: '08:00', end: '17:00', status: 'planned', source: 'schedule', paidMinutes: 480 };
const draft = {
  month: '2027-01', version: 'v1', confirmed: false, canConfirm: true, paidMinutes: 900,
  days: [
    { ...day, date: '2027-01-01', status: 'holiday', paidMinutes: 0 },
    { ...day, date: '2027-01-04' },
    { ...day, date: '2027-01-05', status: 'recorded', paidMinutes: 0 },
    { ...day, date: '2027-01-06', status: 'skipped', source: 'manual', paidMinutes: 0 },
    { ...day, date: '2027-01-07', source: 'assistant', end: '16:00', paidMinutes: 420 },
  ],
};
const dashboard = { enabled: true, schedule, draft, projects: ['Remote', 'South'], openShift: null, shifts: [], team: [] };
const button = name => screen.findByRole('button', { name });
const dialog = () => within(screen.getByRole('dialog'));

describe('Personal monthly drafts', () => {
  beforeEach(() => {
    api.get.mockResolvedValue(dashboard);
    api.put.mockResolvedValue({});
    api.post.mockResolvedValue({});
  });

  it('sets up editable 8-hour weekdays with Hesse holidays skipped and no automatic submission', async () => {
    const user = userEvent.setup();
    api.get.mockResolvedValueOnce({ ...dashboard, schedule: null, draft: null });
    render(<TimePage />);
    await user.click(await button('Set up schedule'));
    const form = dialog();
    const first = berlinTime().slice(0, 7) + '-01';
    expect(form.getByLabelText(/First day/)).toHaveValue(first);
    expect(form.getByLabelText(/Start time/)).toHaveValue('08:00');
    expect(form.getByLabelText(/Skip public holidays in Hesse/)).toBeChecked();
    expect(form.getByText(/08:00 – 17:00/)).toBeInTheDocument();
    fireEvent.change(form.getByLabelText(/Start time/), { target: { value: '09:30' } });
    expect(form.getByText(/09:30 – 18:30/)).toBeInTheDocument();
    await user.selectOptions(form.getByLabelText(/Project or location/), 'Remote');
    await user.click(form.getByRole('button', { name: 'Save schedule' }));
    expect(api.put).toHaveBeenCalledWith('/time/schedule', { ...schedule, startDate: first, startTime: '09:30' });
    expect(await screen.findByText('Work schedule saved.')).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('keeps already recorded days locked and edits only the chosen date', async () => {
    const user = userEvent.setup();
    render(<TimePage />);
    expect(await screen.findByText('15h 00m · 2 planned days')).toBeInTheDocument();
    expect(screen.getByText(/Assistant changes/)).toHaveTextContent('Thu 7 Jan');
    expect(screen.getByRole('button', { name: /Tue 5 Jan · Recorded/ })).toBeDisabled();
    await user.click(await button(/Edit 2027-01-07/));
    const form = dialog();
    expect(form.getByLabelText(/End/)).toHaveValue('16:00');
    fireEvent.change(form.getByLabelText(/End/), { target: { value: '07:30' } });
    await user.click(await button('Save change'));
    expect(form.getByRole('alert')).toHaveTextContent('End must be after start');
    expect(api.put).not.toHaveBeenCalled();
    await user.selectOptions(form.getByLabelText(/Project or location/), 'South');
    fireEvent.change(form.getByLabelText(/End/), { target: { value: '18:30' } });
    await user.click(await button('Save change'));
    expect(api.put).toHaveBeenCalledWith('/time/schedule/days/2027-01-07', {
      action: 'adjust', project: 'South', start: '08:00', end: '18:30',
    });
    for (const action of ['skip', 'reset']) {
      await user.click(await button(/Edit 2027-01-04/));
      await user.selectOptions(dialog().getByLabelText('Change'), action);
      await user.click(await button('Save change'));
      expect(api.put).toHaveBeenLastCalledWith('/time/schedule/days/2027-01-04', { action });
    }
    expect(api.post).not.toHaveBeenCalled();
  });

  it('requires explicit personal attestation and submits the reviewed version only once', async () => {
    const user = userEvent.setup();
    api.get.mockResolvedValueOnce(dashboard).mockResolvedValueOnce({ ...dashboard, draft: { ...draft, confirmed: true, canConfirm: false } });
    render(<TimePage />);
    await user.click(await button('Review month'));
    const form = dialog();
    expect(form.getAllByRole('listitem')).toHaveLength(2);
    expect(form.getByText(/Edited by assistant/)).toBeInTheDocument();
    expect(form.queryByText(/Wed 6 Jan/)).not.toBeInTheDocument();
    const submit = form.getByRole('button', { name: 'Submit for review' });
    expect(submit).toBeDisabled();
    expect(api.post).not.toHaveBeenCalled();
    await user.click(form.getByRole('checkbox', { name: /I confirm/ }));
    await user.click(submit);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith('/time/schedule/confirm', { month: '2027-01', version: 'v1', confirmed: true });
    expect(await screen.findByText(/Month confirmed/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Review month|Edit 2027/ })).not.toBeInTheDocument();
  });

  it('clears attestation when the reviewed draft changes', async () => {
    const user = userEvent.setup();
    api.post.mockRejectedValueOnce(new Error('Refresh to review changes.'));
    render(<TimePage />);
    await user.click(await button('Review month'));
    const check = dialog().getByRole('checkbox', { name: /I confirm/ });
    await user.click(check);
    await user.click(await button('Submit for review'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Refresh to review changes');
    expect(check).not.toBeChecked();
    expect(await button('Submit for review')).toBeDisabled();
  });

  it('blocks unfinished drafts, hides the personal calendar on team review and shows the employee confirmation', async () => {
    const user = userEvent.setup();
    api.get.mockResolvedValueOnce({
      ...dashboard, draft: { ...draft, canConfirm: false }, canReview: true, team: [{
        id: 'a', project: 'North', status: 'pending', name: 'Casey', source: 'schedule', confirmedMonth: draft.month,
        startAt: '2027-01-05T07:00:00Z', endAt: '2027-01-05T16:00:00Z', paidMinutes: 480, breakMinutes: 60,
      }],
    });
    render(<TimePage />);
    expect(await button('Review month')).toBeDisabled();
    await user.click(await button(/Team review/));
    expect(screen.queryByText('Monthly draft')).not.toBeInTheDocument();
    expect(screen.getByText(/Work schedule · Month confirmed by employee/)).toBeInTheDocument();
  });

  it('allows pausing when a project is retired and prevents confirming unresolved conflicts', async () => {
    const user = userEvent.setup();
    api.get.mockResolvedValueOnce({
      ...dashboard, projects: [], draft: { ...draft, canConfirm: false, days: [{ ...day, date: '2027-01-04', status: 'conflict' }] },
    });
    render(<TimePage />);
    expect(await button('Review month')).toBeDisabled();
    await user.click(await button('Edit schedule'));
    await user.click(dialog().getByLabelText('Generate monthly drafts'));
    await user.click(await button('Pause schedule'));
    expect(api.put).toHaveBeenCalledWith('/time/schedule', { ...schedule, active: false });
  });
});
