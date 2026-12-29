import type { Context } from 'hono';

import type { webSearchConfigSchema } from '../schemas.ts';
import type { AuthedContext, CtxWithJson } from '@floway-dev/gateway-runtime';
import { type WebSearchConfig, testWebSearchConfigConnection, loadWebSearchConfig, parseWebSearchConfigStrict, saveWebSearchConfig } from '@floway-dev/gateway-web-search';

export const getWebSearchConfigRoute = async (c: Context) => c.json(await loadWebSearchConfig());

export const putWebSearchConfigRoute = async (c: CtxWithJson<typeof webSearchConfigSchema>) => {
  const config = await saveWebSearchConfig(c.req.valid('json'));
  return c.json(config);
};

export type PreviewOpenAISearch = (c: AuthedContext, config: WebSearchConfig) => ReturnType<typeof testWebSearchConfigConnection>;

export const testWebSearchConfigRoute = (preview?: PreviewOpenAISearch) => async (c: CtxWithJson<typeof webSearchConfigSchema>) => {
  const config = parseWebSearchConfigStrict(c.req.valid('json'));
  const result = config.backend === 'openai' && preview
    ? await preview(c, config)
    : await testWebSearchConfigConnection(config);
  return c.json(result, result.ok ? 200 : 400);
};
