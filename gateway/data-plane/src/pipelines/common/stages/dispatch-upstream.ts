import type { GatewayServices } from '../space.ts';
import {
  acquireUpstreamConcurrency,
  type UpstreamConcurrencyLease,
} from '@floway-dev/gateway-runtime';
import {
  createStream,
  defineBranch,
  dynamic,
  isStream,
  optional,
  required,
  service,
  type Err,
  type HttpHeaders,
  type Result,
  type StageScope,
  type Stream,
} from '@floway-dev/pipeline';
import {
  abortedError,
  operationOk,
  PROTOCOL_OPS,
  upstreamRegistry,
  type OperationError,
  type OperationStreamError,
  type ProtocolError,
  type ProtocolOp,
  type ProtocolOperationResult,
  type ProtocolOpMap,
  type ProtocolResponse,
  type ProtocolStreamEvent,
  type UpstreamModel,
  type UpstreamPipeline,
  type UpstreamServices,
  type UpstreamSnapshot,
} from '@floway-dev/upstream';

type UpstreamDispatchTestRequest<Op extends ProtocolOp> =
  & {
    readonly upstream: UpstreamSnapshot;
    readonly model: UpstreamModel;
    readonly 'inbound.http.headers': HttpHeaders;
  }
  & ProtocolOpMap[Op]['request'];

type UpstreamDispatchTestResponse<Op extends ProtocolOp> = {
  readonly response: ProtocolOperationResult<Op>;
  readonly 'outbound.http.dialStartedAt'?: number;
};

export type UpstreamDispatchTestHandler<Op extends ProtocolOp = ProtocolOp> = (
  req: UpstreamDispatchTestRequest<Op>,
  scope: StageScope<GatewayServices>,
) => Promise<UpstreamDispatchTestResponse<Op>>;

export type UpstreamDispatchTestOverrides = ReadonlyMap<
  string,
  Partial<{ readonly [Op in ProtocolOp]: UpstreamDispatchTestHandler<Op> }>
>;

let testOverrides: UpstreamDispatchTestOverrides | null = null;

// Test-only override hook: redirects statically compiled `dispatch-upstream`
// stages (including nested sub-requests such as `alphaSearch` and
// `openaiImages*`) to stub handlers without re-compiling production pipelines.
export const setDispatchUpstreamOverridesForTesting = (
  overrides: UpstreamDispatchTestOverrides | null,
): UpstreamDispatchTestOverrides | null => {
  const previous = testOverrides;
  testOverrides = overrides;
  return previous;
};

const buildUpstreamTargetsForOp = <Op extends ProtocolOp>(
  op: Op,
): Readonly<Record<string, UpstreamPipeline<Op, UpstreamServices>>> => {
  const registrations = upstreamRegistry.list();
  if (registrations.length === 0) {
    throw new Error(`upstreamRegistry is empty when composing dispatch-upstream for "${op}"`);
  }
  const targets: Record<string, UpstreamPipeline<Op, UpstreamServices>> = {};
  for (const registration of registrations) {
    const pipeline = registration.pipelines[op];
    if (pipeline !== undefined) {
      targets[registration.kind] = pipeline;
    }
  }
  return targets;
};

// Routes upstream execution strictly through registered upstream pipelines in
// `upstreamRegistry` so gateway data-plane stays decoupled from concrete
// `@floway-dev/upstream-*` packages. Callers inject their protocol error
// builder so this branch carries zero protocol-specific error shapes.
export const createDispatchUpstreamStage = <Op extends ProtocolOp>(
  op: Op,
  options: {
    readonly unsupportedUpstreamError: (upstreamKind: string) => Err<OperationError<ProtocolError<Op>>>;
  },
) =>
  defineBranch({
    name: `gateway:${PROTOCOL_OPS[op].slug}:dispatch-upstream`,
    services: service<GatewayServices>(),
    request: {
      upstream: required<UpstreamSnapshot>(),
      model: required<UpstreamModel>(),
      payload: required<ProtocolOpMap[Op]['request']['payload']>(),
      'inbound.http.headers': required<HttpHeaders>(),
    },
    shortCircuit: {
      response: required<ProtocolOperationResult<Op>>(),
      'outbound.http.dialStartedAt': optional<number>(),
    },
    to: dynamic({
      response: {
        needs: {
          response: required<ProtocolOperationResult<Op>>(),
          'outbound.http.dialStartedAt': optional<number>(),
        },
      },
    }),
    execute: async (req, scope) => {
      const dispatch = async (): Promise<UpstreamDispatchTestResponse<Op>> => {
        if (testOverrides !== null) {
          const handler = testOverrides.get(req.upstream.kind)?.[op] as
            | UpstreamDispatchTestHandler<Op>
            | undefined;
          if (handler === undefined) {
            return { response: options.unsupportedUpstreamError(req.upstream.kind) };
          }
          const res = await handler(req as UpstreamDispatchTestRequest<Op>, scope);
          if (!res.response.ok) {
            scope.services.dump?.markUpstreamAttemptError(req.upstream.id);
          }
          return res;
        }
        const target = scope.to[req.upstream.kind];
        if (target === undefined) {
          return { response: options.unsupportedUpstreamError(req.upstream.kind) };
        }
        const res = await target(req);
        if (!res.response.ok) {
          scope.services.dump?.markUpstreamAttemptError(req.upstream.id);
        }
        return res;
      };

      const upstreamId = req.upstream.id;
      const limit = req.upstream.maxConcurrentRequests ?? null;
      const tracker = scope.services.upstreamConcurrency;
      // A nested sub-request already holds this upstream's slot through its
      // ancestor; queueing it again would deadlock when the limit is 1.
      if (limit === null || tracker.held.has(upstreamId)) return await dispatch();

      let observedActive = 0;
      let observedQueued = 0;
      let lease: UpstreamConcurrencyLease;
      try {
        lease = await acquireUpstreamConcurrency({
          upstreamId,
          maxConcurrentRequests: limit,
          signal: scope.signal,
          onObservation: (active, queued) => {
            observedActive = active;
            observedQueued = queued;
          },
        });
      } catch (error) {
        if (scope.signal.aborted) return { response: abortedError(scope.signal) };
        throw error;
      }
      tracker.held.add(upstreamId);
      const waitMs = lease.waitMs;
      scope.detach(async services => {
        await services.gatewayRepo.upstreamConcurrency.record({
          upstreamId,
          limit,
          active: observedActive,
          queued: observedQueued,
          waitMs,
          at: Date.now(),
        });
      });

      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        tracker.held.delete(upstreamId);
        lease.release();
      };

      try {
        const res = await dispatch();
        if (!res.response.ok) {
          release();
          return res;
        }
        const { head, body } = res.response.value;
        if (!isStream(body)) {
          release();
          return res;
        }
        const stream = body as Stream<ProtocolStreamEvent<Op>, OperationStreamError>;
        const wrapped = createStream<Result<ProtocolStreamEvent<Op>, OperationStreamError>>(
          scope,
          producer => (async function* () {
            const reader = producer.open(stream);
            try {
              for await (const item of reader) yield item;
            } finally {
              reader.discard();
              release();
            }
          })(),
          { moveResources: [stream], onDisposeUnopened: release },
        );
        return { ...res, response: operationOk(head, wrapped as ProtocolResponse<Op>) };
      } catch (error) {
        release();
        throw error;
      }
    },
  }).to(() => buildUpstreamTargetsForOp(op));
