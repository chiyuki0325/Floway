import { createGatewayServices } from '../pipelines/common/index.ts';
import { openAIBackendFor } from '../pipelines/search/alpha-search/backend.ts';
import { resolveClientSettings } from '@floway-dev/gateway-contracts';
import {
  apiKeyFromContext,
  authMethodFromContext,
  backgroundSchedulerFromContext,
  gatewayRuntimeBindingsFromContext,
  getRuntimeLocation,
  userFromContext,
  type AuthedContext,
} from '@floway-dev/gateway-runtime';
import { testWebSearchConfigConnection, type WebSearchConfig } from '@floway-dev/gateway-web-search';
import { createHostScope } from '@floway-dev/pipeline';

// The admin preview runs against the unsaved target with the operator's model
// grants. No persisted API key, conversation, dump or search usage is created.
export const previewOpenAISearch = async (c: AuthedContext, config: WebSearchConfig) => {
  if (!config.openai) throw new Error('Missing OpenAI search target');
  const user = userFromContext(c);
  const bindings = gatewayRuntimeBindingsFromContext(c);
  const apiKey = authMethodFromContext(c) === 'api-key' ? apiKeyFromContext(c) : undefined;
  const services = createGatewayServices({
    auth: {
      user,
      upstreamIds: apiKey?.upstreamIds ?? null,
      clientSettings: resolveClientSettings({}),
      apiKey: apiKey ?? {
        id: crypto.randomUUID(),
        name: 'Search preview',
        userId: user.id,
        key: '',
        serverSecret: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        upstreamIds: null,
        enabled: true,
        deletedAt: null,
        dumpRetentionSeconds: null,
      },
    },
    startedAt: Date.now(),
    runtimeLocation: getRuntimeLocation(c.req.raw),
    bindings,
    dump: null,
  });
  const host = createHostScope({ signal: c.req.raw.signal, waitUntil: backgroundSchedulerFromContext(c) });
  try {
    return await testWebSearchConfigConnection(config, openAIBackendFor({ run: host.run, cancel: host.cancel, services }, config.openai));
  } finally {
    host.close();
  }
};
