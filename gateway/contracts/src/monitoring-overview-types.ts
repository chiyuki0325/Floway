export interface MonitoringKeyMetadata {
  id: string;
  name: string;
  createdAt: string;
}

export interface MonitoringUserMetadata {
  id: number;
  username: string;
}

export interface MonitoringOverviewScope {
  actorId: number;
  ownedKeyIds: string[];
  visibility: 'owned-keys' | 'all' | { userIds: number[]; upstreamIds: string[] };
}

export interface MonitoringOverviewSnapshot<Bucket> {
  cursor: string;
  reset: boolean;
  start: string;
  end: string;
  buckets: Bucket[];
  scope: MonitoringOverviewScope;
  metadataVisibility: { complete: boolean; userIds: number[]; upstreamIds: string[] };
  users: MonitoringUserMetadata[];
  upstreams: Array<{ id: string; name: string; hue: number }>;
  keys: MonitoringKeyMetadata[];
}

export interface UpstreamConcurrencyOverviewRecord {
  hour: string;
  upstream_id: string;
  limit: number;
  samples: number;
  active_average: number;
  active_max: number;
  queued_average: number;
  queued_max: number;
  wait_ms_average: number;
}

export interface UpstreamConcurrencyOverviewResponse {
  records: UpstreamConcurrencyOverviewRecord[];
}
