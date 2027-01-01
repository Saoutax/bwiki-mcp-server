import { describe, expect, it, vi } from 'vitest';
import { fetchGuardedBytes } from '../src/http-fetch.ts';
import { ResponseFormatterImpl } from '../src/results/response.ts';
import type { ToolContext } from '../src/runtime/context.ts';
import { comparePages } from '../src/tools/compare-pages.ts';
import { getFileData } from '../src/tools/get-file-data.ts';
import { stubMwn, testContext, wikiConfig } from './fixtures/wiki.ts';

vi.mock(import('../src/http-fetch.ts'), async importOriginal => ({
    ...(await importOriginal()),
    fetchGuardedBytes: vi.fn<typeof fetchGuardedBytes>(),
}));

const context = (reply: unknown): ToolContext =>
    testContext({
        activeWiki: { get: () => ({ key: 'test', config: wikiConfig }) },
        mwn: async () => stubMwn({ request: async () => reply }),
        siteInfoCache: {
            get: () => ({ server: 'https://wiki.test', articlepath: '/wiki/$1' }),
            isFresh: () => true,
        },
        format: new ResponseFormatterImpl(),
    });

describe('compare-pages compares content, not revision IDs', () => {
    it.each([
        [true, { body: '' }, false],
        [false, { diffsize: 0 }, false],
        [false, { diffsize: 5 }, true],
        [false, { fromsize: 3, tosize: 4 }, true],
        [true, { fromsize: 4, tosize: 3 }, true],
    ] as const)('reports changed=%s for %j', async (includeDiff, diff, changed) => {
        const result = await comparePages.handle(
            { fromRevision: 5, toRevision: 7, includeDiff },
            context({ compare: { fromrevid: 5, torevid: 7, fromsize: 3, tosize: 3, ...diff } }),
        );
        expect(result.structuredContent).toMatchObject({ changed });
    });
});

it('rejects an HTML response to an image request, despite the original image metadata', async () => {
    vi.mocked(fetchGuardedBytes).mockResolvedValue({
        bytes: Buffer.from('not an image'),
        contentType: 'text/html',
    });
    const ctx = context({
        query: {
            pages: [
                {
                    title: 'File:A.png',
                    imageinfo: [{ mime: 'image/png', thumburl: 'https://cdn.test/thumb.png' }],
                },
            ],
        },
    });
    const result = await getFileData.handle({ title: 'A.png', format: 'image' }, ctx);
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('text/html'),
    });
});

it('normalizes a valid mixed-case image media type', async () => {
    vi.mocked(fetchGuardedBytes).mockResolvedValue({
        bytes: Buffer.from('image bytes'),
        contentType: 'IMAGE/PnG',
    });
    const ctx = context({
        query: {
            pages: [
                {
                    title: 'File:A.png',
                    imageinfo: [{ mime: 'IMAGE/PNG', url: 'https://cdn.test/a.png' }],
                },
            ],
        },
    });
    const result = await getFileData.handle({ title: 'A.png', format: 'image' }, ctx);
    expect(result.isError).not.toBe(true);
    expect(result.content).toContainEqual(
        expect.objectContaining({ type: 'image', mimeType: 'image/png' }),
    );
});
