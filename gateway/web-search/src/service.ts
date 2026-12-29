import { resolveConfiguredWebSearchBackend } from './backend.ts';
import { loadWebSearchConfig } from './config.ts';
import { fetchPageAndRecordUsage } from './fetch-page.ts';
import type { SearchResponseLength, WebSearchExecutionSession, WebSearchFilters } from './operations.ts';
import { runWebImageSearchAndRecordUsage, runWebSearchAndRecordUsage } from './search.ts';
import type {
  ConfiguredWebSearchBackend,
  WebSearchBackend,
  WebSearchBackendName,
  WebSearchBackendRequest,
  WebSearchBackendResult,
  WebSearchConfig,
  WebSearchFetchPageRequest,
  WebSearchFetchPageResult,
  WebSearchImageBackendResult,
} from './types.ts';
import type { Repo } from '@floway-dev/gateway-repo';

type OpenAISearchFactory = (target: NonNullable<WebSearchConfig['openai']>) => WebSearchBackend;

export interface LocalWebSearchService {
  loadConfig(): Promise<WebSearchConfig>;
  resolveBackend(openai?: OpenAISearchFactory): Promise<ConfiguredWebSearchBackend>;
  search(opts: {
    readonly backend: WebSearchBackend;
    readonly backendName: WebSearchBackendName;
    readonly keyId: string;
    readonly request: WebSearchBackendRequest;
  }): Promise<WebSearchBackendResult>;
  searchImages(opts: {
    readonly backend: WebSearchBackend;
    readonly backendName: WebSearchBackendName;
    readonly keyId: string;
    readonly request: WebSearchBackendRequest;
  }): Promise<WebSearchImageBackendResult>;
  fetchPage(opts: {
    readonly backend: WebSearchBackend;
    readonly backendName: WebSearchBackendName;
    readonly keyId: string;
    readonly request: WebSearchFetchPageRequest;
  }): Promise<WebSearchFetchPageResult>;
  createSession(opts: {
    readonly openai?: OpenAISearchFactory;
    readonly apiKeyId: string;
    readonly filters: WebSearchFilters;
    readonly includeSearchActionSources: boolean;
    readonly responseLength?: SearchResponseLength;
    readonly signal?: AbortSignal;
  }): WebSearchExecutionSession;
}

export interface CreateLocalWebSearchServiceOptions {
  readonly repo: Repo;
}

// Cache API-key backends across rounds. OpenAI sub-requests must always use
// the current producer's cancellation scope and access grants.
export const createLocalWebSearchService = ({
  repo,
}: CreateLocalWebSearchServiceOptions): LocalWebSearchService => {
  let configPromise: Promise<WebSearchConfig> | null = null;
  let cachedBackend: ConfiguredWebSearchBackend | null = null;

  const loadConfig = (): Promise<WebSearchConfig> => {
    if (configPromise !== null) return configPromise;
    configPromise = loadWebSearchConfig(repo).catch(error => {
      configPromise = null;
      throw error;
    });
    return configPromise;
  };

  const resolveBackend = async (openai?: OpenAISearchFactory): Promise<ConfiguredWebSearchBackend> => {
    if (cachedBackend !== null) return cachedBackend;
    const config = await loadConfig();
    if (config.backend === 'openai') {
      if (!config.openai || !openai) throw new Error('OpenAI search requires a scoped executor and target.');
      return resolveConfiguredWebSearchBackend(config, openai(config.openai));
    }
    cachedBackend ??= resolveConfiguredWebSearchBackend(config);
    return cachedBackend;
  };

  const service: LocalWebSearchService = {
    loadConfig,
    resolveBackend,
    search: opts => runWebSearchAndRecordUsage({ ...opts, repo }),
    searchImages: opts => runWebImageSearchAndRecordUsage({ ...opts, repo }),
    fetchPage: opts => fetchPageAndRecordUsage({ ...opts, repo }),
    createSession: opts => ({
      apiKeyId: opts.apiKeyId,
      filters: opts.filters,
      includeSearchActionSources: opts.includeSearchActionSources,
      ...(opts.responseLength !== undefined ? { responseLength: opts.responseLength } : {}),
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
      pageCache: new Map(),
      getBackend: () => resolveBackend(opts.openai),
      repo,
    }),
  };

  return service;
};
