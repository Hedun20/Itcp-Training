import { api } from './client';

export const timeApi = {
  month: (month, signal) => api.get('/time', { query: { month }, signal }),
  schedule: (settings) => api.put('/time/schedule', settings),
  changeDay: (date, change) => api.put(`/time/schedule/days/${date}`, change),
  confirmMonth: ({ month, version }) => api.post('/time/schedule/confirm', { month, version, confirmed: true }),
  checkIn: (project) => api.post('/time/check-in', { project }),
  checkOut: (id) => api.post('/time/check-out', { id }),
  submit: (entry, id) => id ? api.put(`/time/entries/${id}`, entry) : api.post('/time/entries', entry),
  review: ({ id, revision }, decision, reason) => api.post(`/time/entries/${id}/review`, { revision, decision, reason }),
  payroll: (month) => api.download('/time/payroll.xlsx', { query: { month } }),
};
