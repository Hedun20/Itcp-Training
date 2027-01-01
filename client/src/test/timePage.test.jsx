import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { TimePage } from '../pages/time/TimePage';
import { berlinTime, shiftTime } from '../pages/time/format';

vi.mock('../api/client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), download: vi.fn() } }));
vi.mock('../components/TimeAssistant', () => ({ TimeAssistant: () => <p>Pair a browser</p> }));

const dashboard = {
  enabled: true, isAdmin: false, canManage: false, canReview: false, assistantAllowed: false,
  projects: ['North', 'South'], openShift: null, shifts: [], team: [],
};
const shift = {
  id: 's1', revision: 1, project: 'North', userId: 'u1', name: 'Casey', source: 'manual', status: 'pending',
  startAt: '2026-03-31T22:30:00Z', endAt: '2026-04-01T07:30:00Z', breakMinutes: 60, paidMinutes: 480,
};
const button = (name) => screen.findByRole('button', { name });

describe('Time tracking', () => {
  beforeEach(() => {
    api.get.mockResolvedValue(dashboard);
    api.post.mockResolvedValue({});
    api.put.mockResolvedValue({});
  });

  it('requires a project, restores a running shift and submits only the current shift id at check-out', async () => {
    const user = userEvent.setup();
    const openShift = { ...shift, endAt: null, status: 'open', source: 'clock' };
    api.get.mockResolvedValueOnce(dashboard).mockResolvedValueOnce({ ...dashboard, openShift });
    render(<TimePage />);
    const checkIn = await button('Check in');
    expect(screen.queryByText('Pair a browser')).not.toBeInTheDocument();
    expect(screen.queryByText(/Team review/)).not.toBeInTheDocument();
    await user.click(checkIn);
    expect(api.post).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByLabelText(/Project or location/), 'North');
    await user.click(checkIn);
    expect(api.post).toHaveBeenCalledWith('/time/check-in', { project: 'North' });
    await user.click(await button('Check out'));
    expect(api.post).toHaveBeenCalledWith('/time/check-out', { id: 's1' });
    expect(api.get).toHaveBeenLastCalledWith('/time', expect.objectContaining({ query: { month: '2026-04' } }));
  });

  it('allows a missed check-out to be corrected with Berlin wall times', async () => {
    const user = userEvent.setup();
    api.get.mockResolvedValueOnce({ ...dashboard, projects: [], openShift: { ...shift, endAt: null, status: 'open' } });
    render(<TimePage />);
    await user.click(await button('Missed check-out'));
    const form = within(screen.getByRole('dialog'));
    expect(form.getByLabelText(/Start/)).toHaveValue('2026-04-01T00:30');
    fireEvent.change(form.getByLabelText(/End/), { target: { value: '2026-04-01T09:30' } });
    await user.click(form.getByRole('button', { name: 'Submit for review' }));
    expect(api.put).toHaveBeenCalledWith('/time/entries/s1', { project: 'North', start: '2026-04-01T00:30', end: '2026-04-01T09:30' });
  });

  it('submits completed manual hours only with an end later than the start', async () => {
    const user = userEvent.setup();
    render(<TimePage />);
    await user.click(await button('Add hours'));
    const form = within(screen.getByRole('dialog'));
    await user.selectOptions(form.getByLabelText(/Project or location/), 'North');
    fireEvent.change(form.getByLabelText(/Start/), { target: { value: '2026-04-04T22:00' } });
    fireEvent.change(form.getByLabelText(/End/), { target: { value: '2026-04-04T06:00' } });
    await user.click(form.getByRole('button', { name: 'Submit for review' }));
    expect(form.getByRole('alert')).toHaveTextContent('End must be after start');
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.change(form.getByLabelText(/End/), { target: { value: '2026-04-05T06:00' } });
    await user.click(form.getByRole('button', { name: 'Submit for review' }));
    expect(api.post).toHaveBeenCalledWith('/time/entries', { project: 'North', start: '2026-04-04T22:00', end: '2026-04-05T06:00' });
  });

  it('shows return reasons, keeps edits on failure and resubmits for review', async () => {
    const user = userEvent.setup();
    api.get.mockResolvedValueOnce({ ...dashboard, assistantAllowed: true, shifts: [{ ...shift, status: 'returned', reason: 'Wrong site' }] });
    api.put.mockRejectedValueOnce(new Error('Shift overlaps another entry'));
    render(<TimePage />);
    expect(await screen.findByText('Pair a browser')).toBeInTheDocument();
    expect(screen.getByText('Wrong site')).toBeInTheDocument();
    await user.click(await button('Correct hours'));
    const form = within(screen.getByRole('dialog'));
    await user.selectOptions(form.getByLabelText(/Project or location/), 'South');
    await user.click(form.getByRole('button', { name: 'Resubmit' }));
    expect(form.getByRole('alert')).toHaveTextContent('Shift overlaps another entry');
    await user.click(form.getByRole('button', { name: 'Resubmit' }));
    expect(api.put).toHaveBeenLastCalledWith('/time/entries/s1', { project: 'South', start: '2026-04-01T00:30', end: '2026-04-01T09:30' });
    expect(await screen.findByText('Hours submitted for review.')).toBeInTheDocument();
  });

  it('limits supervisors to the review workflow and sends the reviewed revision', async () => {
    const user = userEvent.setup();
    api.get.mockResolvedValue({ ...dashboard, canReview: true, team: [shift] });
    render(<TimePage />);
    await user.click(await button(/Team review/));
    expect(screen.queryByText(/Export payroll/)).not.toBeInTheDocument();
    expect(screen.queryByText('Setup')).not.toBeInTheDocument();
    await user.click(await button('Return'));
    await user.type(screen.getByLabelText(/What needs correcting/), ' Wrong date ');
    await user.click(await button('Return for correction'));
    expect(api.post).toHaveBeenCalledWith('/time/entries/s1/review', { revision: 1, decision: 'return', reason: 'Wrong date' });
    await user.click(await button('Approve'));
    await user.click(await button('Approve hours'));
    expect(api.post).toHaveBeenCalledWith('/time/entries/s1/review', { revision: 1, decision: 'approve', reason: undefined });
  });

  it('downloads the selected month for a manager even when personal tracking is off', async () => {
    const user = userEvent.setup();
    api.get.mockResolvedValue({ ...dashboard, enabled: false, canManage: true, canReview: true });
    api.download.mockResolvedValue(new Blob(['test']));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const createObjectURL = vi.fn(() => 'blob:example');
    const original = URL.createObjectURL;
    URL.createObjectURL = createObjectURL;
    try {
      render(<TimePage />);
      await user.click(await button(/Team review/));
      expect(screen.queryByText('Check in')).not.toBeInTheDocument();
      await user.click(await button('Previous month'));
      const month = api.get.mock.lastCall[1].query.month;
      expect(month).not.toBe(berlinTime().slice(0, 7));
      await user.click(await button('Export payroll Excel'));
      expect(api.download).toHaveBeenCalledWith('/time/payroll.xlsx', { query: { month } });
      expect(click.mock.instances[0].download).toBe(`itcp-payroll-${month}.xlsx`);
    } finally {
      click.mockRestore();
      URL.createObjectURL = original;
    }
  });

  it('displays the correct local day and time across an overnight shift and daylight saving change', () => {
    expect(berlinTime('2026-03-29T01:15Z')).toBe('2026-03-29T03:15');
    expect(shiftTime({ startAt: '2026-03-28T22:00Z', endAt: '2026-03-29T04:30Z' })).toMatch(/28 Mar .*23:00.*29 Mar .*06:30/);
  });
});
