import { isUrlAllowed } from '../operations.ts';
import { DEFAULT_WEB_SEARCH_RESULT_COUNT, type WebSearchBackend, type WebSearchBackendRequest } from '../types.ts';
import { resolveFetchPageMaxBytes, toWebSearchTextBlocks, validateWebSearchQuery } from './shared.ts';
import { truncateUtf8 } from './truncate.ts';
import { isJsonObject } from '@floway-dev/json-shared';
import type { OpenAIAlphaSearchPayload } from '@floway-dev/protocols/openai-alpha-search';
import type { OpenAIResponsesWebSearchResult } from '@floway-dev/protocols/openai-responses';

// https://github.com/openai/codex/blob/2f19a57704fb7b1db032bc38cf995034254eaebb/codex-rs/codex-api/src/search.rs
export type RunAlphaSearch = (payload: OpenAIAlphaSearchPayload) => Promise<unknown>;

export const isAlphaSearchResult = (item: unknown): item is OpenAIResponsesWebSearchResult =>
  isJsonObject(item) && (
    (item.type === 'text_result' && (item.ref_id === undefined || typeof item.ref_id === 'string') && typeof item.url === 'string' && typeof item.title === 'string' && typeof item.snippet === 'string')
    || (item.type === 'image_result' && typeof item.image_url === 'string' && typeof item.source_website_url === 'string'
      && (item.caption == null || typeof item.caption === 'string') && (item.thumbnail_url == null || typeof item.thumbnail_url === 'string'))
  );

const isWebUrl = (url: string) => URL.canParse(url) && ['http:', 'https:'].includes(new URL(url).protocol);

const queryResults = async (run: RunAlphaSearch, request: WebSearchBackendRequest, images: boolean) => {
  const validated = validateWebSearchQuery(request.query);
  if (validated.type === 'error') return validated.result;
  const { allowedDomains, blockedDomains, userLocation, recencyDays, maxResults = DEFAULT_WEB_SEARCH_RESULT_COUNT } = request;
  const query = { q: validated.query, ...(recencyDays === undefined ? {} : { recency: recencyDays }) };
  const filters = {
    ...(allowedDomains ? { allowed_domains: allowedDomains } : {}),
    ...(blockedDomains ? { blocked_domains: blockedDomains } : {}),
  };
  const location = userLocation && Object.fromEntries(Object.entries(userLocation).filter(([, value]) => value !== undefined));
  const body = await run({
    id: crypto.randomUUID(),
    commands: images ? { image_query: [query] } : { search_query: [query] },
    settings: {
      ...(allowedDomains || blockedDomains ? { filters } : {}),
      ...(location ? { user_location: { type: 'approximate', ...location } } : {}),
      ...(images ? { image_settings: { max_results: maxResults } } : {}),
    },
  });
  if (!isJsonObject(body) || !Array.isArray(body.results) || !body.results.every(isAlphaSearchResult)) {
    return { type: 'error', errorCode: 'unavailable', message: 'Alpha Search did not return structured results.' } as const;
  }
  return {
    type: 'ok' as const,
    results: body.results.filter(item => {
      const url = item.type === 'text_result' ? item.url : item.source_website_url;
      return isWebUrl(url) && isUrlAllowed(url, {
        ...(allowedDomains ? { allowedDomains } : {}),
        ...(blockedDomains ? { blockedDomains } : {}),
      });
    }).filter(item => item.type === (images ? 'image_result' : 'text_result')).slice(0, maxResults),
  };
};

export const createOpenAIWebSearchBackend = (run: RunAlphaSearch): WebSearchBackend => ({
  async search(request) {
    const result = await queryResults(run, request, false);
    if (result.type === 'error') return result;
    return {
      type: 'ok',
      results: result.results.flatMap(item => item.type === 'text_result'
        ? [{ source: item.url, title: item.title, content: toWebSearchTextBlocks(item.snippet) }]
        : []),
    };
  },
  async searchImages(request) {
    const result = await queryResults(run, request, true);
    if (result.type === 'error') return result;
    return {
      type: 'ok',
      images: result.results.flatMap(item => item.type === 'image_result' && isWebUrl(item.image_url)
        ? [{ imageUrl: item.image_url, sourceUrl: item.source_website_url, ...(item.caption ? { description: item.caption } : {}) }]
        : []),
    };
  },
  async fetchPage({ urls, maxBytes }) {
    const limit = resolveFetchPageMaxBytes(maxBytes);
    const pages = [];
    const failures = [];
    for (const url of urls) {
      if (!isWebUrl(url)) {
        failures.push({ url, errorCode: 'invalid_tool_input' as const });
        continue;
      }
      const body = await run({ id: crypto.randomUUID(), commands: { open: [{ ref_id: url }] } });
      const item = isJsonObject(body) && Array.isArray(body.results) ? body.results.find(isAlphaSearchResult) : undefined;
      if (!isJsonObject(body) || typeof body.output !== 'string' || !body.output || item?.type !== 'text_result') {
        failures.push({ url, errorCode: 'unavailable' as const });
        continue;
      }
      // An open result's snippet can be just a line count. The page is in output.
      pages.push({ url, title: item.title, ...truncateUtf8(body.output, limit) });
    }
    return { type: 'ok', pages, failures };
  },
});
