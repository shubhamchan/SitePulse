import { useState } from 'react';
import { api } from '../../lib/api.js';
import { useAsync } from '../../lib/useAsync.js';
import { useRealtime } from '../../lib/realtime.js';
import { toQuery } from '../../components/DashboardShell.jsx';

/** Loads the filter options and the dashboard data; reloads when a daily report is saved. */
export function useDash(path, initial = {}) {
  const [filters, setFilters] = useState(initial);
  const meta = useAsync(() => api.get('/dashboards/meta'), []);
  const query = toQuery(filters);
  const data = useAsync(() => (path ? api.get(`${path(filters, meta.data)}${query ? `?${query}` : ''}`) : Promise.resolve(null)), [query, meta.data && path ? path(filters, meta.data) : '']);
  useRealtime('dashboard:update', () => data.reload({ silent: true }));
  return { filters, setFilters, meta: meta.data, query, ...data };
}
