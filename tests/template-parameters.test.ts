import { expect, it, vi } from 'vitest';
import { ResponseFormatterImpl } from '../src/results/response.ts';
import type { ToolContext } from '../src/runtime/context.ts';
import {
    getTemplateParameters,
    updateTemplateParameter,
} from '../src/tools/template-parameters.ts';
const selector = { title: 'Example', template: 'Box', latestId: 9, parameter: 'name' };
const fixture = (content: string) => {
    const submit = vi.fn(async () => ({
        edit: { result: 'Success', title: 'Example', newrevid: 10 },
    }));
    const read = vi.fn(async () => ({
        revisions: [{ revid: 9, contentmodel: 'wikitext', content }],
    }));
    const ctx = {
        mwn: async () => ({ read }),
        format: new ResponseFormatterImpl(),
        activeWiki: { get: () => ({ key: 'demo' }) },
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
        editSummary: { attribution: false },
        moderation: { afterWrite: async () => undefined },
    } as unknown as ToolContext;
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
