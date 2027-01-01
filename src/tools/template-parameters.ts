import type { TranscludeToken } from 'wikiparser-template';
import parserExports = require('wikiparser-template');
import { z } from 'zod';
import { DEFAULT_CONTENT_MAX_BYTES } from '../results/truncation.ts';
import type { ToolContext } from '../runtime/context.ts';
import type { Tool } from '../runtime/tool.ts';
import { resolveSiteInfo } from '../wikis/siteInfo.ts';
import type { SiteInfo } from '../wikis/siteInfoCache.ts';
import { formatEditComment } from '../wikis/utils.ts';
import { submitEdit } from './update-page.ts';

const parser = parserExports.default;
parser.config = {};
const base = parser.getConfig();
// WikiParser's AST nodes serialize to their original wikitext.
const serialize = (node: { toString(): string }): string => node.toString();

const inspect = (source: string, template: string, site: SiteInfo) => {
    const config = {
        ...base,
        nsid: { ...base.nsid, ...site.namespaceNames },
        ext: [...new Set(['nowiki', 'pre', ...(site.extensionTags ?? [])])],
    };
    const parse = (text: string) => parser.parse(text, false, undefined, config);
    const root = parse(source);
    const name = parser.normalizeTitle(template, 10, false, config).getTitle();
    const matches = root.querySelectorAll<TranscludeToken>('template').filter(t => t.name === name);
    return { root, matches, parse };
};

const readSchema = { title: z.string().min(1), template: z.string().trim().min(1) };
const editSchema = {
    ...readSchema,
    occurrence: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('One-based occurrence in source order; required for repeated templates.'),
    parameter: z.string().trim().min(1),
    value: z.string().nullable().describe('New wikitext, or null to remove the named parameter.'),
    latestId: z.number().int().positive(),
    comment: z.string().optional(),
};

const load = async (ctx: ToolContext, title: string, template: string) => {
    const mwn = await ctx.mwn();
    const page = await mwn.read(title, { rvprop: 'ids|content|contentmodel', redirects: false });
    const rev = page.revisions?.[0];
    if (page.invalid) {
        return { error: ctx.format.invalidInput('Invalid page title: ' + title) };
    }
    if (page.missing) {
        return { error: ctx.format.notFound('Page not found: ' + title) };
    }
    if (!rev?.revid || typeof rev.content !== 'string') {
        return {
            error: ctx.format.error('upstream_failure', 'Current revision text unavailable.'),
        };
    }
    if (rev.contentmodel !== 'wikitext') {
        return { error: ctx.format.invalidInput('Only wikitext pages are supported.') };
    }
    // A dense AST can block the entire stdio server; apply the existing default
    // content budget as a fixed parsing limit, without truncating editable text.
    if (Buffer.byteLength(rev.content, 'utf8') > DEFAULT_CONTENT_MAX_BYTES) {
        return {
            error: ctx.format.invalidInput(
                'Page source exceeds the 75000-byte template parsing limit. To avoid blocking other calls, no partial template parse or edit was attempted. Use get-page and update-page instead.',
            ),
        };
    }
    const site = await resolveSiteInfo(ctx, ctx.activeWiki.get().key);
    if (!site.extensionTags) {
        return {
            error: ctx.format.error(
                'upstream_failure',
                'Cannot identify this wiki’s extension tags. Retry after site information is available.',
            ),
        };
    }
    return {
        mwn,
        source: rev.content,
        latestId: rev.revid,
        ...inspect(rev.content, template, site),
    };
};
const getTemplateParameters: Tool<typeof readSchema> = {
    name: 'get-template-parameters',
    description:
        'Read literal invocations of one template, including nested invocations, in page source order. Returns the revision ID for a targeted edit. Does not expand redirects or templates. Page source must be at most 75000 UTF-8 bytes.',
    annotations: { readOnlyHint: true },
    inputSchema: readSchema,
    async handle({ title, template }, ctx) {
        const result = await load(ctx, title, template);
        if (result.error) {
            return result.error;
        }
        return ctx.format.ok({
            latestRevisionId: result.latestId,
            occurrences: result.matches.map((t, i) => ({
                occurrence: i + 1,
                parameters: t
                    .getAllArgs()
                    .map(p => ({ name: p.name, value: p.getValue(), positional: p.anon })),
            })),
        });
    },
};
const updateTemplateParameter: Tool<typeof editSchema> = {
    name: 'update-template-parameter',
    description:
        'Set or remove one named parameter on one literal template invocation. Supply the revision returned by get-template-parameters. Positional arguments and duplicate parameter names are not changed. Page source and replacement parameter must each be at most 75000 UTF-8 bytes.',
    annotations: { readOnlyHint: false, destructiveHint: true },
    inputSchema: editSchema,
    async handle({ title, template, occurrence, parameter, value, latestId, comment }, ctx) {
        if (
            value !== null &&
            Buffer.byteLength(parameter + value, 'utf8') > DEFAULT_CONTENT_MAX_BYTES
        ) {
            return ctx.format.invalidInput(
                'Replacement parameter exceeds the 75000-byte template parsing limit.',
            );
        }
        const r = await load(ctx, title, template);
        if (r.error) {
            return r.error;
        }
        if (r.latestId !== latestId) {
            return ctx.format.conflict('Revision changed; read the template again.');
        }
        if (serialize(r.root) !== r.source) {
            return ctx.format.invalidInput('Source cannot be round-tripped without changes.');
        }
        if (occurrence === undefined && r.matches.length > 1) {
            return ctx.format.invalidInput('Multiple matches; supply occurrence.');
        }
        const target = r.matches[(occurrence ?? 1) - 1];
        if (!target) {
            return ctx.format.notFound('No matching template occurrence.');
        }
        const args = [...target.getArgs(parameter)];
        const old = args[0];
        if (args.length > 1 || old?.anon) {
            return ctx.format.invalidInput('Duplicate or positional parameter; no edit made.');
        }
        if (value === null) {
            old?.remove();
        } else {
            const probe = r.parse('{{Probe|' + parameter + '=' + value + '}}');
            const item = probe.querySelector<TranscludeToken>('template');
            const [arg] = item?.getAllArgs() ?? [];
            if (
                !item ||
                serialize(item) !== serialize(probe) ||
                item.getAllArgs().length !== 1 ||
                !arg ||
                arg.anon ||
                arg.name !== parameter ||
                serialize(arg.lastChild) !== value
            ) {
                return ctx.format.invalidInput(
                    'Name or value changes the surrounding template structure.',
                );
            }
            if (old) {
                const raw = serialize(old.lastChild);
                const lead = raw.length - raw.trimStart().length;
                old.setValue(
                    raw.slice(0, lead) + value + raw.slice(Math.max(lead, raw.trimEnd().length)),
                );
            } else {
                target.setValue(parameter, value);
            }
        }
        const text = serialize(r.root);
        if (text === r.source) {
            return ctx.format.ok({ title, latestRevisionId: latestId, unchanged: true });
        }
        const summary = formatEditComment(ctx, 'update-template-parameter', comment);
        return submitEdit(
            ctx,
            r.mwn,
            {
                action: 'edit',
                title,
                text,
                baserevid: latestId,
                nocreate: true,
                ...(summary === undefined ? {} : { summary }),
            },
            { title },
        );
    },
};
export { getTemplateParameters, updateTemplateParameter };
