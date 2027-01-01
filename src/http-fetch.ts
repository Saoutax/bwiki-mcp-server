import { Readable } from 'node:stream';
import fetch, { FetchError, type Response } from 'node-fetch';
import { FARM_HOST } from './config/load-config.ts';
import { isErrnoException } from './errors/is-errno-exception.ts';
import {
    type FetchSpec,
    firstRequest,
    type HopRequest,
    type HopResponse,
    nextHop,
} from './request-chain.ts';
import { refererFor, USER_AGENT } from './runtime/constants.ts';
import { assertPublicDestination, buildPinnedAgent, SsrfValidationError } from './ssrf-guard.ts';

/** The request, plus its cancellation. */
type FetchOptions = FetchSpec & { signal?: AbortSignal };

/** A failing source's explanation is worth reporting; its length is the source's choice. */
const MAX_ERROR_BODY_BYTES = 8 * 1024;

// 表示"服务端无法访问源站"的 syscall 错误码，应转交 wiki 侧 copy-upload。
// DNS 失败来自 assertPublicDestination 的解析，早于 node-fetch，故为普通 Error。
const RESCUABLE_SYSCALL_CODES = new Set([
    'ENOTFOUND',
    'EAI_AGAIN',
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'EHOSTUNREACH',
    'ENETUNREACH',
]);

const DEFAULT_UPLOAD_MAX_BYTES = 100 * 1024 * 1024; // 100 MB
const FETCH_TIMEOUT_MS = 30_000;

// 服务端抓取的内存上限，超限时转交 wiki 侧 copy-upload，不报错。
// 导出以便上传工具与站点上限取较小者（见 wikis/upload-limit.ts）。
const resolveUploadMaxBytes = (): number => {
    const raw = process.env.MCP_UPLOAD_MAX_BYTES;
    if (raw === undefined || raw === '') {
        return DEFAULT_UPLOAD_MAX_BYTES;
    }
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        return DEFAULT_UPLOAD_MAX_BYTES;
    }
    return parsed;
};

/** A fetched URL responded with a non-2xx status: the source was reachable but rejected the request. */
class HttpStatusError extends Error {
    public readonly status: number;
    /** The response body, kept apart from the message for callers that report the source's own diagnostics. */
    public readonly body?: string;
    public constructor(status: number, url: string, body?: string) {
        super(`HTTP error! status: ${status} for URL: ${url}.${body ? ` Response: ${body}` : ''}`);
        this.name = 'HttpStatusError';
        this.status = status;
        this.body = body;
    }
}

/** A fetched body exceeded the server-side size cap for the fetch that asked for it. */
class FileTooLargeError extends Error {
    public readonly size: number;
    public readonly limit: number;
    /** `limitName` names the setting behind the cap, when a setting is what set it. */
    public constructor(size: number, limit: number, limitName?: string) {
        const source = limitName === undefined ? '' : ` (${limitName})`;
        super(`Fetched body is ${size} bytes, over the ${limit}-byte limit${source}.`);
        this.name = 'FileTooLargeError';
        this.size = size;
        this.limit = limit;
    }
}

/** 按重定向链逐跳请求，未交付的响应统一在此释放。 */
const fetchCore = async (baseUrl: string, options?: FetchOptions): Promise<Response> => {
    let request = firstRequest(baseUrl, options);
    for (;;) {
        const response = await sendHop(request, options?.signal);
        const decision = nextHop(request, readHop(response));
        if (decision.kind === 'deliver') {
            return await delivered(response);
        }
        destroyBody(response);
        if (decision.kind === 'refuse') {
            throw decision.error;
        }
        request = decision.request;
    }
};

/**
 * 仅对 BWiki 目标返回 Referer。
 *
 * 此通道也承载 `upload-file-from-url`，向无关主机伪造来源是不正确的。
 */
const refererHeaderFor = (targetUrl: string): Record<string, string> => {
    const referer = refererFor(targetUrl);
    if (referer === undefined) {
        return {};
    }
    return new URL(referer).hostname === FARM_HOST ? { Referer: referer } : {};
};

/** One hop, through the SSRF guard and an agent pinned to what it resolved. */
const sendHop = async (request: HopRequest, signal?: AbortSignal): Promise<Response> => {
    const addresses = await assertPublicDestination(request.url);
    const agent = buildPinnedAgent(request.url, addresses);
    // 已中止的请求若带 body，node-fetch 会销毁流并触发未处理的 error 事件。
    // 在此提前拒绝，抛出 signal 自身的原因以保留 AbortError。
    signal?.throwIfAborted();
    return await fetch(request.url, {
        headers: { 'User-Agent': USER_AGENT, ...refererHeaderFor(request.url), ...request.headers },
        method: request.method,
        ...(request.body === undefined ? {} : { body: request.body }),
        redirect: 'manual',
        agent,
        signal,
    });
};

/** The two fields the decision reads. */
const readHop = (response: Response): HopResponse => ({
    status: response.status,
    location: response.headers.get('location'),
});

/** A 2xx passes through; anything else becomes the source's own diagnostics. */
const delivered = async (response: Response): Promise<Response> => {
    if (response.ok) {
        return response;
    }
    const errorBody = await readTruncated(response, MAX_ERROR_BODY_BYTES).catch(() => '');
    throw new HttpStatusError(response.status, response.url, errorBody);
};

/**
 * 最多读取 `maxBytes`，其余丢弃。截断而非拒绝，以免掩盖原错误。
 * nothing.
 */
const readTruncated = async (response: Response, maxBytes: number): Promise<string> => {
    const chunks: Buffer[] = [];
    let total = 0;
    if (response.body !== null) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- node-fetch v3 body is always a Node.js Readable; narrowing to AsyncIterable<Buffer> is safe at this boundary
        for await (const chunk of response.body as AsyncIterable<Buffer>) {
            chunks.push(chunk);
            total += chunk.length;
            if (total >= maxBytes) {
                break;
            }
        }
    }
    destroyBody(response);
    return Buffer.concat(chunks).toString('utf8').slice(0, maxBytes);
};

const makeApiRequest = async <T>(
    url: string,
    params?: Record<string, string>,
    options?: { signal?: AbortSignal },
): Promise<T> => {
    const response = await fetchCore(url, {
        params,
        headers: { Accept: 'application/json' },
        signal: options?.signal,
    });
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- HTTP response body; trusted JSON envelope at this boundary
    return (await response.json()) as T;
};

/**
 * 以 form-encoded 方式 POST，经 SSRF 校验后返回响应文本。
 *
 * 非 2xx 抛 HttpStatusError，超限抛 FileTooLargeError。
 */
const postForm = async (
    url: string,
    form: Record<string, string>,
    options?: { headers?: Record<string, string>; signal?: AbortSignal; maxBytes?: number },
): Promise<string> => {
    const response = await fetchCore(url, {
        body: new URLSearchParams(form).toString(),
        headers: { ...options?.headers, 'Content-Type': 'application/x-www-form-urlencoded' },
        signal: options?.signal,
    });
    if (options?.maxBytes === undefined) {
        return await response.text();
    }
    return (await readCapped(response, options.maxBytes)).toString('utf8');
};

/**
 * 在字节上限内读入响应体，按声明长度与累计长度各校验一次。
 * 拒绝前先释放响应体，否则会占用连接。
 */
const readCapped = async (
    response: Response,
    maxBytes: number,
    limitName?: string,
): Promise<Buffer> => {
    try {
        const declared = Number(response.headers.get('content-length'));
        if (Number.isFinite(declared) && declared > maxBytes) {
            throw new FileTooLargeError(declared, maxBytes, limitName);
        }
        const chunks: Buffer[] = [];
        let total = 0;
        if (response.body !== null) {
            // node-fetch v3 的 body 是可异步迭代的 Node Readable。
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- node-fetch v3 body is always a Node.js Readable; narrowing to AsyncIterable<Buffer> is safe at this boundary
            for await (const chunk of response.body as AsyncIterable<Buffer>) {
                total += chunk.length;
                if (total > maxBytes) {
                    throw new FileTooLargeError(total, maxBytes, limitName);
                }
                chunks.push(chunk);
            }
        }
        return Buffer.concat(chunks);
    } catch (error) {
        destroyBody(response);
        throw error;
    }
};

/** 释放不会被读取的响应体所持有的连接。 */
const destroyBody = (response: Response): void => {
    // v3 的类型声明为 NodeJS.ReadableStream（无 destroy），故用 instanceof 收窄。
    if (response.body instanceof Readable) {
        response.body.destroy();
    }
};

const fetchPageHtml = async (
    url: string,
    options?: { signal?: AbortSignal },
): Promise<string | null> => {
    try {
        const response = await fetchCore(url, { signal: options?.signal });
        return await response.text();
    } catch {
        return null;
    }
};

/**
 * 经 SSRF 校验抓取 URL 字节，受大小、超时与调用方取消限制。
 * 不向源站发送 wiki 凭证；返回的 content-type 已去掉参数部分。
 */
const fetchGuardedBytes = async (
    url: string,
    options?: {
        maxBytes?: number;
        timeoutMs?: number;
        headers?: Record<string, string>;
        signal?: AbortSignal;
        /** 超限错误里指向的设置名，便于调用方把错误翻译成用户可见的提示。 */
        limitName?: string;
    },
): Promise<{ bytes: Buffer; contentType?: string }> => {
    const maxBytes = options?.maxBytes ?? resolveUploadMaxBytes();
    const timeoutMs = options?.timeoutMs ?? FETCH_TIMEOUT_MS;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    // 调用方取消与内部超时任一触发即中止；AbortSignal.any 在 Node 22 可用。
    const signal =
        options?.signal === undefined
            ? timeoutSignal
            : AbortSignal.any([options.signal, timeoutSignal]);

    const response = await fetchCore(url, { headers: options?.headers, signal });
    const bytes = await readCapped(response, maxBytes, options?.limitName);
    const contentType = readContentType(response);
    return { bytes, ...(contentType === undefined ? {} : { contentType }) };
};

/** 响应头里的 MIME 类型，去掉 charset 等参数。 */
const readContentType = (response: Response): string | undefined => {
    const raw = response.headers.get('content-type');
    if (raw === null) {
        return undefined;
    }
    const value = raw.split(';')[0]?.trim();
    return value === undefined || value === '' ? undefined : value;
};

/**
 * 经 SSRF 校验抓取 URL 字节，受大小与超时限制，不向源站发送 wiki 凭证。
 * 异常类型见 shouldRescueToWiki() 的判断。
 */
const fetchFileBytes = async (
    url: string,
    options?: { maxBytes?: number; timeoutMs?: number; signal?: AbortSignal },
): Promise<Buffer> => {
    const { bytes } = await fetchGuardedBytes(url, {
        maxBytes: options?.maxBytes,
        timeoutMs: options?.timeoutMs,
        signal: options?.signal,
        limitName: 'MCP_UPLOAD_MAX_BYTES',
    });
    return bytes;
};

/**
 * 服务端抓取失败时是否转交 wiki 侧 copy-upload。
 * 源站不可达或超限时转交；源站已拒绝请求、SSRF 策略拒绝或调用方已取消时不转交。
 */
const shouldRescueToWiki = (error: unknown, signal?: AbortSignal): boolean => {
    // SSRF 拒绝是最终结论：转交 wiki 侧等于绕过本机的地址策略。
    // 调用方取消同理，不应再发起新的上游请求。
    if (error instanceof SsrfValidationError || signal?.aborted === true) {
        return false;
    }
    if (error instanceof HttpStatusError) {
        return false;
    }
    if (error instanceof FileTooLargeError || error instanceof FetchError) {
        return true;
    }
    if (isErrnoException(error)) {
        // 内部超时导致的 AbortError 属"不可达"，转交 wiki 侧。
        if (error.name === 'AbortError') {
            return true;
        }
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- isErrnoException narrows to Error; `code` is optional and read only for the membership test below
        const code = (error as { code?: unknown }).code;
        if (typeof code === 'string' && RESCUABLE_SYSCALL_CODES.has(code)) {
            return true;
        }
    }
    return false;
};

export {
    HttpStatusError,
    FileTooLargeError,
    makeApiRequest,
    postForm,
    fetchPageHtml,
    fetchGuardedBytes,
    fetchFileBytes,
    resolveUploadMaxBytes,
    shouldRescueToWiki,
};
