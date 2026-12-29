import type { GatewayServices } from '../../common/index.ts';
import { getCompiledDataPlane } from '../../compiled.ts';
import { createOpenAIWebSearchBackend, type WebSearchConfig } from '@floway-dev/gateway-web-search';
import type { StageScope } from '@floway-dev/pipeline';

// Scope belongs to the current producer. Never cache it on the connection-wide search service.
export const openAIBackendFor = (
  scope: Pick<StageScope<GatewayServices>, 'run' | 'cancel' | 'services'>,
  target: NonNullable<WebSearchConfig['openai']>,
) => createOpenAIWebSearchBackend(async payload => {
  const call = scope.run(getCompiledDataPlane().subRequests.alphaSearch, {
    'inbound.http.headers': [],
    payload,
  }, { ...scope.services.subRequestServices(), generalSearchTarget: target });
  try {
    const { response } = await call;
    if (!response.ok) {
      const { error } = response;
      if (error.kind === 'transport') throw error.error;
      if (error.kind === 'aborted') throw error.reason ?? new Error('Search cancelled');
      throw new Error(`Alpha Search returned HTTP ${error.head.status}`, { cause: error });
    }
    const { body } = response.value;
    if (body.kind !== 'json') throw new Error('Expected a JSON Alpha Search response');
    return body.value;
  } finally {
    scope.cancel(call);
  }
});

export const resolveSearchBackend = (scope: StageScope<GatewayServices>) =>
  scope.services.localWebSearch.resolveBackend(target => openAIBackendFor(scope, target));
