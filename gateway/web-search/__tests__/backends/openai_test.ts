import { expect, test, vi } from 'vitest';

import { createOpenAIWebSearchBackend, type RunAlphaSearch } from '../../src/backends/openai.ts';

const hit = {
  type: 'text_result',
  url: 'https://docs.example.com/a',
  title: 'Example',
  snippet: 'Some text',
  ref_id: 'turn0search0',
};

test('general search forwards query constraints and filters the returned sources before limiting results', async () => {
  const run = vi.fn<RunAlphaSearch>().mockResolvedValue({
    results: [
      { ...hit, url: 'https://notexample.com/a' },
      { ...hit, url: 'https://ads.example.com/' },
      hit,
      { ...hit, url: 'https://docs.example.com/b' },
    ],
  });
  const result = await createOpenAIWebSearchBackend(run).search({
    query: ' docs ',
    allowedDomains: ['example.com'],
    blockedDomains: ['ads.example.com'],
    recencyDays: 7,
    maxResults: 1,
  });
  expect(run).toHaveBeenCalledWith({
    id: expect.any(String),
    commands: { search_query: [{ q: 'docs', recency: 7 }] },
    settings: { filters: { allowed_domains: ['example.com'], blocked_domains: ['ads.example.com'] } },
  });
  expect(result).toEqual({ type: 'ok', results: [{ source: hit.url, title: hit.title, content: [{ type: 'text', text: hit.snippet }] }] });
});

test('an output-only response cannot supply general search citations', async () => {
  const backend = createOpenAIWebSearchBackend(async () => ({ output: 'text' }));
  expect(await backend.search({ query: 'docs' })).toMatchObject({ type: 'error', errorCode: 'unavailable' });
});

test('open reads the page from output and respects the UTF-8 byte limit', async () => {
  const run = vi.fn<RunAlphaSearch>().mockResolvedValue({ results: [{ ...hit, snippet: 'Total lines: 1' }], output: '内容' });
  const result = await createOpenAIWebSearchBackend(run).fetchPage({ urls: [hit.url], maxBytes: 4 });
  expect(run).toHaveBeenCalledWith({ id: expect.any(String), commands: { open: [{ ref_id: hit.url }] } });
  expect(result).toMatchObject({ pages: [{ content: '内', truncated: true, fullContentBytes: 6 }] });
});

test('image searches preserve the source and image URLs separately', async () => {
  const image = 'https://static.example.com/thumb.jpg';
  const run = vi.fn<RunAlphaSearch>().mockResolvedValue({
    results: [{ type: 'image_result', source_website_url: hit.url, image_url: image, caption: 'Photo' }],
  });
  expect(await createOpenAIWebSearchBackend(run).searchImages({ query: 'docs' })).toEqual({
    type: 'ok',
    images: [{ sourceUrl: hit.url, imageUrl: image, description: 'Photo' }],
  });
  expect(run.mock.calls[0]?.[0].commands).toEqual({ image_query: [{ q: 'docs' }] });
});
