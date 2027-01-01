import type { CallToolResult } from '@modelcontextprotocol/server';
import type { ApiEditPageParams } from 'types-mediawiki-api';
import { z } from 'zod';
import type { ToolContext } from '../runtime/context.ts';
import type { Tool } from '../runtime/tool.ts';
import { MODERATION_WRITE_NOTICE } from '../services/moderation-service.ts';
import { buildPageUrl, formatEditComment } from '../wikis/utils.ts';

const inputSchema = {
    source: z
        .string()
        .describe('Page content in the format specified by the contentModel parameter'),
    title: z.string().describe('Wiki page title'),
    comment: z.string().optional().describe('Reason for creating the page'),
    contentModel: z
        .string()
        .optional()
        .describe(
            "Content model of the new page. If omitted, MediaWiki picks the default for the title's namespace.",
        ),
    bot: z
        .boolean()
        .optional()
        .describe(
            'Marks the edit as a bot edit, which Special:RecentChanges hides by default. Takes effect only when the authenticated account has the `bot` right (granted by the bot group, or by the high-volume grant on a bot password or OAuth consumer); without it the edit saves unflagged and the response reports botMarked: false. Use when performing bulk or automated edit runs, or when the user requests it.',
        ),
} as const;

const createPage: Tool<typeof inputSchema> = {
    name: 'create-page',
    description:
        "Creates a new wiki page with the provided content and returns the new page's title, page ID, and first revision ID. Fails if a page with the given title already exists; for existing pages, use update-page. The optional contentModel parameter selects a non-default content format (e.g. javascript, css); when omitted, MediaWiki picks the default for the title's namespace. On wikis with the Moderation extension, an account without skip-moderation has its creation queued for review: the response then reports moderated: true and the page stays absent until the edit is approved. Source carries the whole page in one call: there is no length limit here beyond the wiki's own maximum page size (reported as maxarticlesize by get-site-info, 2 MB on BWiki), so content of any ordinary size — a source file, a module, a long article — belongs in a single create-page rather than being split. Splitting is only for content that exceeds that maximum, by pairing create-page with chained update-page(operation='append') calls, each adding a chunk.",
    inputSchema,
    annotations: {
        title: 'Create page',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
    },
    failureVerb: 'create page',
    target: a => a.title,

    async handle(
        { source, title, comment, contentModel, bot },
        ctx: ToolContext,
    ): Promise<CallToolResult> {
        const mwn = await ctx.mwn();
        const baseOptions: ApiEditPageParams = {};
        if (contentModel !== undefined) {
            baseOptions.contentmodel = contentModel;
        }
        // mwn.create 在展开 options 之前硬编码 bot: true，只有显式给出 false 才能覆盖。
        // mwn 的参数预处理会丢弃值为 false 的字段，故非 bot 创建最终不带 bot 参数。
        baseOptions.bot = bot === true;
        const options = ctx.edit.applyTags<ApiEditPageParams>(baseOptions);
        const result = await mwn.create(
            title,
            source,
            formatEditComment(ctx, 'create-page', comment),
            options,
        );

        const pending = await ctx.moderation.afterWrite(mwn, result.title);
        return ctx.format.ok({
            pageId: result.pageid,
            title: result.title,
            latestRevisionId: result.newrevid,
            latestRevisionTimestamp: result.newtimestamp,
            contentModel: result.contentmodel,
            ...(pending !== undefined
                ? { moderated: true, moderationNotice: MODERATION_WRITE_NOTICE }
                : {}),
            ...(bot === true ? { botMarked: await ctx.edit.botRight(mwn) } : {}),
            url: await buildPageUrl(ctx, result.title),
        });
    },
};

export { createPage };
