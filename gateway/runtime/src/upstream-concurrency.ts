// In-process admission control for upstream requests. Each runtime isolate
// owns its own counters; observations persisted by callers describe the queue
// that isolate observed, not a cluster-wide figure.
export interface UpstreamConcurrencySnapshot {
  upstreamId: string;
  maxConcurrentRequests: number | null;
  activeRequests: number;
  queuedRequests: number;
}

export interface UpstreamConcurrencyLease {
  readonly queued: boolean;
  readonly waitMs: number;
  release(): void;
}

// Per-request lineage of upstream slots already held by an ancestor call.
// `subRequestServices()` seeds a fresh tracker from its parent so nested
// sub-requests to the same upstream bypass the queue instead of deadlocking
// against their own ancestor.
export interface UpstreamConcurrencyTracker {
  readonly held: Set<string>;
}

export const createUpstreamConcurrencyTracker = (
  inherited?: Iterable<string>,
): UpstreamConcurrencyTracker => ({
  held: new Set(inherited),
});

type Waiter = {
  resolve: (lease: UpstreamConcurrencyLease) => void;
  reject: (error: unknown) => void;
  signal?: AbortSignal;
  settled: boolean;
  enqueuedAt: number;
  onAbort?: () => void;
};

type State = {
  maxConcurrentRequests: number | null;
  activeRequests: number;
  waiters: Waiter[];
};

const states = new Map<string, State>();

const abortReason = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException('The request was aborted', 'AbortError');

const getState = (upstreamId: string, maxConcurrentRequests: number | null): State => {
  let state = states.get(upstreamId);
  if (state === undefined) {
    state = { maxConcurrentRequests, activeRequests: 0, waiters: [] };
    states.set(upstreamId, state);
  } else {
    state.maxConcurrentRequests = maxConcurrentRequests;
  }
  return state;
};

const pendingWaiters = (state: State): number =>
  state.waiters.reduce((count, waiter) => count + (waiter.settled ? 0 : 1), 0);

const makeLease = (state: State, queued: boolean, waitMs: number): UpstreamConcurrencyLease => {
  state.activeRequests++;
  let released = false;
  return {
    queued,
    waitMs,
    release: () => {
      if (released) return;
      released = true;
      state.activeRequests--;
      pump(state);
    },
  };
};

const pump = (state: State): void => {
  while (
    state.waiters.length > 0
    && (state.maxConcurrentRequests === null || state.activeRequests < state.maxConcurrentRequests)
  ) {
    const waiter = state.waiters.shift()!;
    if (waiter.settled) continue;
    waiter.settled = true;
    if (waiter.signal !== undefined) waiter.signal.removeEventListener('abort', waiter.onAbort!);
    waiter.resolve(makeLease(state, true, performance.now() - waiter.enqueuedAt));
  }
};

export const acquireUpstreamConcurrency = ({
  upstreamId,
  maxConcurrentRequests,
  signal,
  onObservation,
}: {
  upstreamId: string;
  maxConcurrentRequests: number | null;
  signal?: AbortSignal;
  onObservation?: (active: number, queued: number) => void;
}): Promise<UpstreamConcurrencyLease> => {
  const state = getState(upstreamId, maxConcurrentRequests);
  onObservation?.(state.activeRequests, pendingWaiters(state));
  if (maxConcurrentRequests === null || state.activeRequests < maxConcurrentRequests) {
    return Promise.resolve(makeLease(state, false, 0));
  }
  if (signal?.aborted === true) return Promise.reject(abortReason(signal));

  return new Promise<UpstreamConcurrencyLease>((resolve, reject) => {
    const waiter: Waiter = {
      resolve,
      reject,
      ...(signal !== undefined ? { signal } : {}),
      settled: false,
      enqueuedAt: performance.now(),
    };
    waiter.onAbort = () => {
      if (waiter.settled) return;
      waiter.settled = true;
      const index = state.waiters.indexOf(waiter);
      if (index >= 0) state.waiters.splice(index, 1);
      reject(abortReason(signal!));
    };
    signal?.addEventListener('abort', waiter.onAbort, { once: true });
    state.waiters.push(waiter);
  });
};

export const upstreamConcurrencySnapshots = (): UpstreamConcurrencySnapshot[] => [...states.entries()]
  .map(([upstreamId, state]) => ({
    upstreamId,
    maxConcurrentRequests: state.maxConcurrentRequests,
    activeRequests: state.activeRequests,
    queuedRequests: pendingWaiters(state),
  }))
  .filter(snapshot =>
    snapshot.maxConcurrentRequests !== null
    || snapshot.activeRequests > 0
    || snapshot.queuedRequests > 0);
