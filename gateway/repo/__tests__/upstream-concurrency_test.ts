import { test } from 'vitest';

import { SqlRepo } from '../src/sql.ts';
import { createSqliteTestDb } from './test-sqlite.ts';
import { saveUpstreamForTest } from './upstreams.ts';
import { assertEquals } from '@floway-dev/test-utils';
import type { UpstreamRecord } from '@floway-dev/upstream-shared';

const upstream = (overrides: Partial<UpstreamRecord> & Pick<UpstreamRecord, 'id' | 'kind' | 'createdAt' | 'sortOrder'>): UpstreamRecord => ({
  name: overrides.id,
  enabled: true,
  usageRefreshIntervalMinutes: 0,
  updatedAt: overrides.createdAt,
  config: {},
  state: null,
  optionOverrides: {},
  disabledPublicModelIds: [],
  proxyFallbackList: [],
  modelPrefix: null,
  hue: 210,
  ...overrides,
});

test('persists max_concurrent_requests across upstream writes', async () => {
  const repo = new SqlRepo(await createSqliteTestDb());
  const record = upstream({
    id: 'up_concurrency',
    kind: 'custom',
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  await saveUpstreamForTest(repo.upstreams, record);
  assertEquals((await repo.upstreams.getById(record.id))?.maxConcurrentRequests, null);

  await saveUpstreamForTest(repo.upstreams, { ...record, maxConcurrentRequests: 3 });
  assertEquals((await repo.upstreams.getById(record.id))?.maxConcurrentRequests, 3);

  await saveUpstreamForTest(repo.upstreams, { ...record, maxConcurrentRequests: null });
  assertEquals((await repo.upstreams.getById(record.id))?.maxConcurrentRequests, null);
});

test('aggregates hourly upstream concurrency observations', async () => {
  const repo = new SqlRepo(await createSqliteTestDb());
  const at = Date.UTC(2026, 0, 1, 5, 30);
  await repo.upstreamConcurrency.record({ upstreamId: 'up_a', limit: 2, active: 1, queued: 0, waitMs: 0, at });
  await repo.upstreamConcurrency.record({ upstreamId: 'up_a', limit: 2, active: 2, queued: 1, waitMs: 4, at: at + 1000 });
  await repo.upstreamConcurrency.record({ upstreamId: 'up_b', limit: 1, active: 1, queued: 0, waitMs: 0, at });

  const rows = await repo.upstreamConcurrency.query({ start: '2026-01-01T05', end: '2026-01-01T06' });
  assertEquals(rows, [
    {
      hour: '2026-01-01T05',
      upstreamId: 'up_a',
      limit: 2,
      samples: 2,
      activeSum: 3,
      activeMax: 2,
      queuedSum: 1,
      queuedMax: 1,
      waitMsSum: 4,
    },
    {
      hour: '2026-01-01T05',
      upstreamId: 'up_b',
      limit: 1,
      samples: 1,
      activeSum: 1,
      activeMax: 1,
      queuedSum: 0,
      queuedMax: 0,
      waitMsSum: 0,
    },
  ]);

  const filtered = await repo.upstreamConcurrency.query({
    start: '2026-01-01T05',
    end: '2026-01-01T06',
    upstreamIds: ['up_b'],
  });
  assertEquals(filtered.map(row => row.upstreamId), ['up_b']);

  await repo.upstreamConcurrency.deleteBefore(Date.UTC(2026, 0, 1, 6));
  assertEquals((await repo.upstreamConcurrency.query({ start: '2026-01-01T05', end: '2026-01-01T07' })).length, 0);
});
