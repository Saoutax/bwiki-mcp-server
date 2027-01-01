/**
 * 命令行登录。不经 MCP，供打包产物直接调用。
 *
 * 只取 bilibili 凭证并落盘，不向 wiki 发任何请求：wiki 账号与 bilibili
 * 绑定，凭证有效即可用；时效性由 MCP 启动时的 sessionGate 校验。
 */

import { DEFAULT_SESSION_FILE } from '../config/load-config.ts';
import { loginViaOfficialPage } from './passport-login.ts';
import { removeSessionFile, writeSessionFile } from './session-file.ts';

/** 写入会话文件（原子、0600）。 */
const writeSession = async (cookie: string, userId: string, file: string): Promise<void> => {
    await writeSessionFile(file, {
        passportCookie: cookie,
        // 留空：api.php 直接接受 passport cookie，无需先换 wiki 会话。
        wikiCookie: '',
        userId,
        savedAt: Date.now(),
    });
};

const runLogin = async (argv: readonly string[]): Promise<number> => {
    const file = argv[0] || DEFAULT_SESSION_FILE;

    console.log('正在打开 bilibili 登录页，请在浏览器中完成登录…');

    let result;
    try {
        result = await loginViaOfficialPage();
    } catch (error) {
        console.error(`登录失败：${error instanceof Error ? error.message : String(error)}`);
        return 1;
    }

    if (!result.userId) {
        console.error('未取到 bilibili 用户 ID，会话未保存。请重试。');
        return 1;
    }

    try {
        await writeSession(result.cookie, result.userId, file);
    } catch (error) {
        console.error(
            `写入会话文件失败：${error instanceof Error ? error.message : String(error)}`,
        );
        return 1;
    }

    console.log(`登录成功，用户 ID：${result.userId}`);
    console.log(`会话已保存到：${file}`);
    return 0;
};

const runLogout = async (argv: readonly string[]): Promise<number> => {
    const file = argv[0] || DEFAULT_SESSION_FILE;
    try {
        await removeSessionFile(file);
    } catch (error) {
        console.error(
            `删除会话文件失败：${error instanceof Error ? error.message : String(error)}`,
        );
        return 1;
    }
    console.log(`已登出，会话文件已删除：${file}`);
    return 0;
};

export { runLogin, runLogout };
