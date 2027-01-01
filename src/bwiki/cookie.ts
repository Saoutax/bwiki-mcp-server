/**
 * 会话 cookie 处理。
 *
 * 会话文件同时保存 passport cookie 与 wiki 会话 cookie，两者均可认证，优先后者。
 */
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { DEFAULT_SESSION_FILE } from '../config/load-config.ts';

const storedSessionSchema = z.object({
    passportCookie: z.string().default(''),
    wikiCookie: z.string().default(''),
    userId: z.string().min(1),
    refreshToken: z.string().optional(),
    savedAt: z.number().optional(),
});
type StoredSession = z.infer<typeof storedSessionSchema>;

/**
 * 读取会话文件，缺失或不可用时返回 null。
 *
 * 文件缺失与格式错误视为同一种情况，
 * 因为下一步动作相同。wiki cookie 与 passport cookie 任一存在即算有凭证。
 */
const readSessionFile = async (
    file: string = DEFAULT_SESSION_FILE,
): Promise<StoredSession | null> => {
    try {
        const result = storedSessionSchema.safeParse(JSON.parse(await readFile(file, 'utf8')));
        if (!result.success) {
            return null;
        }
        const parsed = result.data;
        return parsed.wikiCookie || parsed.passportCookie ? parsed : null;
    } catch {
        return null;
    }
};

/** The stored cookies as `name=value` pairs, in the order to try them. */
const wikiCookiePartsFor = (session: StoredSession): string[] => {
    const candidates = [session.wikiCookie, session.passportCookie];
    const parts: string[] = [];
    for (const raw of candidates) {
        if (!raw) {
            continue;
        }
        for (const pair of raw
            .split(';')
            .map(c => c.trim())
            .filter(Boolean)) {
            const eq = pair.indexOf('=');
            const name = eq > 0 ? pair.slice(0, eq) : '';
            const value = eq > 0 ? pair.slice(eq + 1) : '';
            if (name && value && !parts.includes(pair)) {
                parts.push(pair);
            }
        }
    }
    return parts;
};

/** True when the cookie string carries something that could be sent. */
const hasUsableCookie = (session: StoredSession): boolean => wikiCookiePartsFor(session).length > 0;

export { readSessionFile, wikiCookiePartsFor, hasUsableCookie };
export type { StoredSession };
