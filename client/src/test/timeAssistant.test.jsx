import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { ThemeProvider } from '../branding/theme/ThemeProvider';
import { TimeAssistant } from '../components/TimeAssistant';
import { TimeAssistantPage } from '../pages/TimeAssistantPage';

vi.mock('../api/client', () => ({ api: { get: vi.fn(), post: vi.fn(), delete: vi.fn() } }));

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
});
