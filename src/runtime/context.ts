import type { Mwn } from 'mwn';
import type { LoginGate } from '../bwiki/login-gate.ts';
import type { EditSummarySettings } from '../config/edit-summary.ts';
import type { ErrorClassifier } from '../errors/classify-error.ts';
import type { ResponseFormatter } from '../results/response.ts';
import type { EditService } from '../services/edit-service.ts';
import type { ModerationService } from '../services/moderation-service.ts';
import type { RevisionNormalizer } from '../services/revision-normalize.ts';
import type { SectionService } from '../services/section-service.ts';
import type { ActiveWiki } from '../wikis/active-wiki.ts';
import type { SiteInfoCache } from '../wikis/site-info-cache.ts';
import type { UploadDirs } from '../wikis/upload-dirs.ts';
import type { WikiCache } from '../wikis/wiki-cache.ts';
import type { WikiProbe } from '../wikis/wiki-probe.ts';
import type { WikiRegistry } from '../wikis/wiki-registry.ts';
import type { Logger } from './logger.ts';

interface ToolContext {
    readonly mwn: (wikiKey?: string) => Promise<Mwn>;
    readonly wikis: WikiRegistry;
    readonly activeWiki: ActiveWiki;
    readonly uploadDirs: UploadDirs;
    readonly wikiCache: WikiCache;
    readonly siteInfoCache: SiteInfoCache;
    readonly wikiProbe: WikiProbe;
    readonly loginGate: LoginGate;
    readonly sections: SectionService;
    readonly edit: EditService;
    readonly moderation: ModerationService;
    readonly revision: RevisionNormalizer;
    readonly format: ResponseFormatter;
    readonly errors: ErrorClassifier;
    readonly logger: Logger;
    readonly transport: 'http' | 'stdio';
    /** 编辑摘要生成设置；写工具经 formatEditComment 读取。 */
    readonly editSummary: EditSummarySettings;
}

interface ManagementContext extends ToolContext {
    readonly reconcile: () => Promise<void>;
}

export type { ToolContext, ManagementContext };
