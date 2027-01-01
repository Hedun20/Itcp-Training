import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { ThemeProvider } from '../branding/theme/ThemeProvider';
import { TimeAssistant } from '../components/TimeAssistant';
import { TimeAssistantPage } from '../pages/TimeAssistantPage';

vi.mock('../api/client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } }));

const access = {
  paired: true, name: 'Casey', projects: ['Home', 'North'],
  schedule: { active: true, project: 'Home', startDate: '2027-01-01', startTime: '08:00', excludeHolidays: true },
};

describe('Assistant shift entry', () => {
  it('lets the employee pair a browser and revoke its access', async () => {
    const user = userEvent.setup();
    api.get.mockResolvedValueOnce({ expiresAt: null });
    api.post.mockResolvedValueOnce({ expiresAt: '2027-02-01T10:00:00Z' });
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <TimeAssistant />
      </MemoryRouter>,
    );
    await user.click(screen.getByText('Assistant access'));
    await user.type(await screen.findByLabelText(/Pairing code/), 'ABCD-EF12-3456');
    await user.click(screen.getByRole('button', { name: 'Pair browser' }));
    expect(api.post).toHaveBeenCalledWith('/time/assistant/pair', { code: 'ABCDEF123456' });
    await user.click(await screen.findByRole('button', { name: 'Revoke access' }));
    expect(api.delete).toHaveBeenCalledWith('/time/assistant');
    expect(await screen.findByText('Browser access revoked.')).toBeInTheDocument();
  });

  it('submits only completed shift data from the paired browser without a Training token or refresh', async () => {
    const user = userEvent.setup();
    const path = '/time/assistant/browser';
    const options = { token: null, skipRefresh: true };
    api.get.mockResolvedValueOnce({ paired: false }).mockResolvedValueOnce({ paired: true, projects: ['North'], name: 'Casey' });
    api.post.mockResolvedValueOnce({ code: 'ABCDEF123456' }).mockResolvedValueOnce({ paidMinutes: 480 });
    render(<ThemeProvider><TimeAssistantPage /></ThemeProvider>);
    await user.click(await screen.findByRole('button', { name: 'Get pairing code' }));
    expect(api.post).toHaveBeenCalledWith(`${path}/request`, {}, options);
    expect(screen.getByText('ABCD-EF12-3456')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Project or location/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Check connection' }));
    expect(api.get).toHaveBeenLastCalledWith(path, expect.objectContaining(options));
    await user.selectOptions(await screen.findByLabelText(/Project or location/), 'North');
    fireEvent.change(screen.getByLabelText(/Start/), { target: { value: '2026-03-01T08:00' } });
    fireEvent.change(screen.getByLabelText(/End/), { target: { value: '2026-03-01T17:00' } });
    await user.click(screen.getByRole('button', { name: 'Submit for review' }));
    expect(api.post).toHaveBeenLastCalledWith(`${path}/entries`, {
      project: 'North', start: '2026-03-01T08:00', end: '2026-03-01T17:00',
    }, options);
    expect(await screen.findByText(/8h 00m after break. Pending review/)).toBeInTheDocument();
  });

  it('only edits draft weekdays with an active schedule, including skip and restore', async () => {
    const user = userEvent.setup();
    api.get.mockResolvedValueOnce(access);
    render(<ThemeProvider><TimeAssistantPage /></ThemeProvider>);
    const date = await screen.findByLabelText(/Draft date/);
    const save = screen.getByRole('button', { name: 'Save draft change' });
    expect(screen.queryByRole('button', { name: /Submit|Confirm/ })).not.toBeInTheDocument();
    expect(date).toHaveAttribute('min', '2027-01-01');
    expect(screen.getByLabelText(/Start/)).toHaveValue('08:00');
    expect(screen.getByLabelText(/End/)).toHaveValue('17:00');
    fireEvent.change(date, { target: { value: '2027-01-02' } });
    await user.click(save);
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a weekday');
    fireEvent.change(date, { target: { value: '2027-01-04' } });
    fireEvent.change(screen.getByLabelText(/End/), { target: { value: '07:30' } });
    await user.click(save);
    expect(screen.getByRole('alert')).toHaveTextContent('End must be after start');
    expect(api.put).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/End/), { target: { value: '15:30' } });
    await user.selectOptions(screen.getByLabelText(/Project or location/), 'North');
    await user.click(save);
    const options = { token: null, skipRefresh: true };
    expect(api.put).toHaveBeenLastCalledWith('/time/assistant/browser/days/2027-01-04', {
      action: 'adjust', project: 'North', start: '08:00', end: '15:30',
    }, options);
    expect(await screen.findByText(/Draft saved for employee confirmation/)).toBeInTheDocument();
    for (const action of ['skip', 'reset']) {
      expect(date).toHaveValue('');
      fireEvent.change(date, { target: { value: '2027-01-05' } });
      await user.selectOptions(screen.getByLabelText(/Change/), action);
      await user.click(save);
      expect(api.put).toHaveBeenLastCalledWith('/time/assistant/browser/days/2027-01-05', { action }, options);
    }
    expect(api.post).not.toHaveBeenCalled();
  });

  it('blocks both forms while the employee schedule is paused', async () => {
    api.get.mockResolvedValueOnce({ ...access, schedule: { active: false } });
    render(<ThemeProvider><TimeAssistantPage /></ThemeProvider>);
    expect(await screen.findByText(/Schedule paused for Casey/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Draft date|Start|Project or location/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Submit|Confirm|Save/ })).not.toBeInTheDocument();
  });
});
