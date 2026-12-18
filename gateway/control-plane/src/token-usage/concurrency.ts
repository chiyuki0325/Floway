import type { upstreamConcurrencyQuery } from '../schemas.ts';
import { readMonitoringOverviewWindow } from '../shared/monitoring-overview.ts';
import type { UpstreamConcurrencyOverviewResponse } from '@floway-dev/gateway-contracts';
import { getRepo } from '@floway-dev/gateway-repo';
import { userFromContext, type CtxWithQuery } from '@floway-dev/gateway-runtime';

type Ctx = CtxWithQuery<typeof upstreamConcurrencyQuery>;

export const upstreamConcurrencyOverview = async (c: Ctx) => {
  if (!userFromContext(c).isAdmin) return c.json({ error: 'Admin privileges required' }, 403);
  const window = readMonitoringOverviewWindow(c.req.valid('query'));
  if (window.type === 'error') return c.json({ error: window.error }, 400);
  const query = c.req.valid('query');
  const rows = await getRepo().upstreamConcurrency.query({
    start: window.value.start,
    end: window.value.end,
    ...(query.filter_upstream !== undefined ? { upstreamIds: query.filter_upstream } : {}),
  });
  const response: UpstreamConcurrencyOverviewResponse = {
    records: rows.map(row => ({
      hour: row.hour,
      upstream_id: row.upstreamId,
      limit: row.limit,
      samples: row.samples,
      active_average: row.samples === 0 ? 0 : row.activeSum / row.samples,
      active_max: row.activeMax,
      queued_average: row.samples === 0 ? 0 : row.queuedSum / row.samples,
      queued_max: row.queuedMax,
      wait_ms_average: row.samples === 0 ? 0 : row.waitMsSum / row.samples,
    })),
  };
  return c.json(response);
};
