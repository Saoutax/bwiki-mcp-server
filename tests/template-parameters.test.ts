import { expect, it, vi } from 'vitest';
import { DEFAULT_EDIT_SUMMARY } from '../src/config/edit-summary.ts';
import { ResponseFormatterImpl } from '../src/results/response.ts';
import { DEFAULT_CONTENT_MAX_BYTES } from '../src/results/truncation.ts';
import type { EditService } from '../src/services/edit-service.ts';
import {
    getTemplateParameters,
    updateTemplateParameter,
} from '../src/tools/template-parameters.ts';
import { SiteInfoCacheImpl } from '../src/wikis/site-info-cache.ts';
import { resolveSiteInfo } from '../src/wikis/site-info.ts';
import { stubMwn, testContext, wikiConfig } from './fixtures/wiki.ts';

const selector = { title: 'Example', template: 'Box', latestId: 9, parameter: 'name' };
const fixture = (content: string, invalid = false) => {
    const submit = vi.fn<EditService['submit']>(async () => ({
        edit: { result: 'Success', title: 'Example', newrevid: 10 },
    }));
    const read = async () => ({
        invalid,
        revisions: [{ revid: 9, contentmodel: 'wikitext', content }],
    });
    const ctx = testContext({
        mwn: async () => stubMwn({ read }),
        format: new ResponseFormatterImpl(),
        activeWiki: { get: () => ({ key: 'demo', config: wikiConfig }) },
        siteInfoCache: {
            isFresh: () => true,
            get: () => ({
                server: 'https://example.org',
                articlepath: '/wiki',
                namespaceNames: { 模板: 10 },
                extensionTags: ['nowiki', 'pre'],
            }),
        },
        edit: { submit },
        editSummary: { ...DEFAULT_EDIT_SUMMARY, attribution: false },
    });
    return { ctx, submit };
};
it('reads nested invocations in source order, excluding comments and nowiki', async () => {
    const { ctx, submit } = fixture(
        '<!--{{Box}}--><nowiki>{{Box}}</nowiki>{{模板:Box|name={{Box|name=inside}}}}',
    );
    const read = await getTemplateParameters.handle(selector, ctx);
    expect(read.structuredContent).toMatchObject({
        latestRevisionId: 9,
        occurrences: [
            { occurrence: 1, parameters: [{ name: 'name', value: '{{Box|name=inside}}' }] },
            { occurrence: 2, parameters: [{ name: 'name', value: 'inside' }] },
        ],
    });
    expect(submit).not.toHaveBeenCalled();
});
it.each([
    [
        'start {{Box| name = old \n|spare=a}} end',
        '{{Nested|x=y}}',
        'start {{Box| name = {{Nested|x=y}} \n|spare=a}} end',
    ],
    ['{{Box|spare=a}}', 'new', '{{Box|spare=a|name=new}}'],
    ['{{Box|name=old|spare=a}}', null, '{{Box|spare=a}}'],
    ['{{Box|name=x}} {{Box|name=y}}', 'z', '{{Box|name=x}} {{Box|name=z}}'],
] as const)('edits only the selected parameter: %s', async (source, value, text) => {
    const { ctx, submit } = fixture(source);
    const result = await updateTemplateParameter.handle(
        { ...selector, value, occurrence: source.startsWith('{{Box|name=x') ? 2 : 1 },
        ctx,
    );
    expect(result.isError).not.toBe(true);
    expect(submit).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ action: 'edit', baserevid: 9, nocreate: true, text }),
    );
});
it.each([
    ['{{Box}}{{Box}}', 'new', 9],
    ['{{Box|name=a|name=b}}', null, 9],
    ['{{Box}}', 'x|other=1', 9],
    ['{{Box}}', 'x', 8],
] as const)(
    'rejects ambiguous, structural or stale edits: %s %s',
    async (source, value, latestId) => {
        const { ctx, submit } = fixture(source);
        expect(
            (await updateTemplateParameter.handle({ ...selector, value, latestId }, ctx)).isError,
        ).toBe(true);
        expect(submit).not.toHaveBeenCalled();
    },
);

it('classifies an invalid title without writing', async () => {
    const { ctx, submit } = fixture('', true);
    const result = await updateTemplateParameter.handle({ ...selector, value: 'x' }, ctx);
    expect(result.content).toEqual([
        {
            type: 'text',
            text: JSON.stringify({
                category: 'invalid_input',
                message: 'Invalid page title: Example',
            }),
        },
    ]);
    expect(submit).not.toHaveBeenCalled();
});
it('refuses oversized page source and replacement in bytes', async () => {
    const oversized = '中'.repeat(DEFAULT_CONTENT_MAX_BYTES / 3 + 1);
    const { ctx, submit } = fixture(oversized);
    expect((await getTemplateParameters.handle(selector, ctx)).isError).toBe(true);
    expect((await updateTemplateParameter.handle({ ...selector, value: 'new' }, ctx)).isError).toBe(
        true,
    );
    const small = fixture('{{Box}}');
    expect(
        (await updateTemplateParameter.handle({ ...selector, value: oversized }, small.ctx))
            .isError,
    ).toBe(true);
    expect(submit).not.toHaveBeenCalled();
    expect(small.submit).not.toHaveBeenCalled();
});
it('caches partial site info only for the existing retry interval', async () => {
    let time = 0;
    const cache = new SiteInfoCacheImpl(() => time);
    const general = { server: 'https://example.org', articlepath: '/wiki/$1' };
    const request = vi
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce({ query: { general } })
        .mockResolvedValueOnce({ query: { general, extensiontags: ['<ref>'] } });
    const ctx = { ...testContext({ mwn: async () => stubMwn({ request }) }), siteInfoCache: cache };
    expect((await resolveSiteInfo(ctx, 'demo')).extensionTags).toBeUndefined();
    expect(cache.isFresh('demo')).toBe(true);
    time = 60001;
    expect(cache.isFresh('demo')).toBe(false);
    expect((await resolveSiteInfo(ctx, 'demo')).extensionTags).toEqual(['ref']);
    expect(request).toHaveBeenCalledTimes(2);
});
