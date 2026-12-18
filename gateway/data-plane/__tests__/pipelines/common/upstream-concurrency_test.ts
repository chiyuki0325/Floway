import { describe, expect, it } from 'vitest';

import { createGatewayServices, type GatewayServices } from '../../../src/pipelines/common/services.ts';
import { getCompiledDataPlane } from '../../../src/pipelines/compiled.ts';
import {
  createTestPipelineEnv,
  makeTestUpstreamModel,
  withUpstreamHandlers,
} from './test-fixtures.ts';
import { MODEL_CATALOG_REVISION } from '@floway-dev/gateway-catalog';
import { saveUpstreamForTest } from '@floway-dev/gateway-repo/testing';
import {
  createHostScope,
  createStream,
  ok,
  type HttpHeaders,
  type Result,
} from '@floway-dev/pipeline';
import type { HttpRequestBody } from '@floway-dev/protocols/common';
import type { OpenAIChatCompletionsStreamEventEx } from '@floway-dev/protocols/openai-chat-completions';
import {
  operationOk,
  type OperationStreamError,
  type UpstreamRecord,
} from '@floway-dev/upstream';

const jsonBody = (value: unknown): HttpRequestBody => ({ kind: 'json', value });

const startChatRequest = (services: GatewayServices, body: HttpRequestBody) => {
  const background: Promise<unknown>[] = [];
  const host = createHostScope({
    signal: new AbortController().signal,
    waitUntil: promise => { background.push(promise); },
  });
  const call = host.run(getCompiledDataPlane().httpRoutes.openaiChatCompletions.entry, {
    'inbound.http.url': 'http://localhost/v1/chat/completions',
    'inbound.http.method': 'POST',
    'inbound.http.headers': [['content-type', 'application/json']] as HttpHeaders,
    'inbound.http.body': body,
  }, services);
  return { host, call, background };
};

const makeServices = (env: ReturnType<typeof createTestPipelineEnv>): GatewayServices =>
  createGatewayServices({
    auth: env.services.auth,
    startedAt: Date.now(),
    runtimeLocation: 'LOCAL',
    bindings: env.bindings,
    dump: null,
  });

describe('upstream concurrency queue', () => {
  it('queues a non-Responses upstream request behind an in-flight streaming response', async () => {
    const env = createTestPipelineEnv();
    const upstreamId = 'up_chat_concurrency';
    const record: UpstreamRecord = {
      id: upstreamId,
      kind: 'custom',
      name: 'Concurrency Test Upstream',
      enabled: true,
      usageRefreshIntervalMinutes: 0,
      sortOrder: 0,
      config: {},
      state: null,
      optionOverrides: {},
      disabledPublicModelIds: [],
      proxyFallbackList: [],
      modelPrefix: null,
      hue: 120,
      maxConcurrentRequests: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await saveUpstreamForTest(env.repo.upstreams, record);
    const stored = (await env.repo.upstreams.getById(upstreamId))!;
    await env.repo.upstreams.publishModelsRefresh({
      id: upstreamId,
      version: stored.version,
      revision: MODEL_CATALOG_REVISION,
      fetchedAt: Date.now(),
      models: [{
        source: 'auto',
        model: makeTestUpstreamModel({ id: 'gpt-concurrency', endpoints: { openaiChatCompletions: {} } }),
      }],
    });

    let dispatches = 0;
    await withUpstreamHandlers({
      custom: {
        openaiChatCompletions: async (_req, scope) => {
          dispatches += 1;
          const stream = createStream<Result<OpenAIChatCompletionsStreamEventEx, OperationStreamError>>(
            scope,
            () => (async function* () {
              yield ok({
                id: 'chatcmpl_concurrency',
                object: 'chat.completion.chunk' as const,
                created: 1,
                model: 'gpt-concurrency',
                choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: 'stop' }],
              });
            })(),
          );
          return { response: operationOk({ status: 200, headers: [] }, stream) };
        },
      },
    }, async () => {
      const body = jsonBody({
        model: 'gpt-concurrency',
        stream: true,
        messages: [{ role: 'user', content: 'hi' }],
      });
      const first = startChatRequest(makeServices(env), body);
      const firstResponse = await first.call;
      expect(firstResponse['inbound.http.response'].head.status).toBe(200);
      expect(dispatches).toBe(1);

      const second = startChatRequest(makeServices(env), body);
      let secondSettled = false;
      void second.call.then(() => { secondSettled = true; });
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(dispatches).toBe(1);
      expect(secondSettled).toBe(false);

      first.host.cancel(first.call);
      first.host.close();
      await Promise.allSettled(first.background);

      const secondResponse = await second.call;
      expect(secondResponse['inbound.http.response'].head.status).toBe(200);
      expect(dispatches).toBe(2);
      const secondBody = secondResponse['inbound.http.response'].body;
      if (secondBody.kind === 'sse') {
        for await (const _item of second.host.open(secondBody.stream)) {
          // Drain the response so the upstream lease is released.
        }
      }
      second.host.cancel(second.call);
      second.host.close();
      await Promise.allSettled(second.background);
    });
  });
});
