import { type LoginGate, LoginGateImpl } from '../bwiki/login-gate.ts';
import type { EditSummarySettings } from '../config/edit-summary.ts';
import { type Config, DEFAULT_SESSION_FILE } from '../config/load-config.ts';
import { getRuntimeToken } from '../runtime/request-context.ts';
import { type ActiveWiki, ActiveWikiImpl } from './active-wiki.ts';
import { type MwnProvider, MwnProviderImpl } from './mwn-provider.ts';
import { type SiteInfoCache, SiteInfoCacheImpl } from './site-info-cache.ts';
import { type UploadDirs, UploadDirsImpl } from './upload-dirs.ts';
import { type WikiProbe, WikiProbeImpl } from './wiki-probe.ts';
import { type WikiRegistry, WikiRegistryImpl } from './wiki-registry.ts';

interface AppState {
    readonly wikiRegistry: WikiRegistry;
    readonly activeWiki: ActiveWiki;
    readonly uploadDirs: UploadDirs;
    readonly mwnProvider: MwnProvider;
    readonly siteInfoCache: SiteInfoCache;
    readonly wikiProbe: WikiProbe;
    readonly loginGate: LoginGate;
    readonly editSummary: EditSummarySettings;
    readonly editTags: readonly string[];
    readonly moderationAwareness: boolean;
}

const createAppState = (config: Config): AppState => {
    const wikiRegistry = new WikiRegistryImpl(config.wikis, config.allowWikiManagement !== false);
    const activeWiki = new ActiveWikiImpl(config.defaultWiki, wikiRegistry);
    const uploadDirs = new UploadDirsImpl(config.uploadDirs);
    const mwnProvider = new MwnProviderImpl(wikiRegistry, activeWiki, getRuntimeToken);
    const siteInfoCache = new SiteInfoCacheImpl();
    const wikiProbe = new WikiProbeImpl(wikiRegistry);
    const loginGate = new LoginGateImpl(DEFAULT_SESSION_FILE, mwnProvider);
    return {
        wikiRegistry,
        activeWiki,
        uploadDirs,
        mwnProvider,
        siteInfoCache,
        wikiProbe,
        loginGate,
        editSummary: config.editSummary,
        editTags: config.editTags,
        moderationAwareness: config.moderationAwareness,
    };
};

export { createAppState };
export type { AppState };
