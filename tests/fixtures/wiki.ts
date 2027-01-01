import { Mwn } from 'mwn';
import { z } from 'zod';
import { DEFAULT_EDIT_SUMMARY } from '../../src/config/edit-summary.ts';
import type { WikiConfig } from '../../src/config/load-config.ts';
import type { ToolContext } from '../../src/runtime/context.ts';
import { createToolContext } from '../../src/runtime/create-context.ts';
import { logger } from '../../src/runtime/logger.ts';
import { createAppState } from '../../src/wikis/state.ts';

const wikiConfig: WikiConfig = {
    sitename: 'Test',
    server: 'https://example.invalid',
    articlepath: '/wiki/$1',
    scriptpath: '/w',
};
const unexpectedRequest = (): never => {
    throw new Error('Unexpected network request from test fixture');
};
// Start from an actual Mwn instance so unchanged methods have their normal types;
// block the transport to make accidental network access fail loudly.
const stubMwn = (overrides: Partial<Record<keyof Mwn, unknown>>): Mwn =>
    Object.assign(
        new Mwn({ apiUrl: 'https://example.invalid/api.php' }),
        { rawRequest: unexpectedRequest, request: unexpectedRequest },
        overrides,
    );
type Service = 'edit' | 'loginGate' | 'activeWiki' | 'siteInfoCache';
type Overrides = Partial<Omit<ToolContext, Service>> & { [K in Service]?: Partial<ToolContext[K]> };
const testContext = (overrides: Overrides): ToolContext => {
    const state = createAppState({
        wikis: { test: wikiConfig },
        defaultWiki: 'test',
        uploadDirs: [],
        editSummary: DEFAULT_EDIT_SUMMARY,
        editTags: [],
        moderationAwareness: false,
    });
    const ctx = createToolContext({ state, logger, transport: 'stdio' });
    return {
        ...ctx,
        mwn: unexpectedRequest,
        ...overrides,
        activeWiki: Object.assign(ctx.activeWiki, overrides.activeWiki),
        siteInfoCache: Object.assign(ctx.siteInfoCache, overrides.siteInfoCache),
        edit: Object.assign(ctx.edit, overrides.edit),
        loginGate: Object.assign(ctx.loginGate, overrides.loginGate),
    };
};
const asRecord = (value: unknown): Record<string, unknown> =>
    z.record(z.string(), z.unknown()).parse(value);
const errorEnvelope = (result: {
    content: readonly unknown[];
}): { category: string; message: string } => {
    const { text } = z.object({ text: z.string() }).parse(result.content[0]);
    return z.object({ category: z.string(), message: z.string() }).parse(JSON.parse(text));
};
export { asRecord, errorEnvelope, stubMwn, testContext, wikiConfig };
