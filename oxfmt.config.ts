import { oxfmtConfig } from '@saoutax/config/oxfmt';
import { defineConfig } from 'oxfmt';

export default defineConfig({
    ...oxfmtConfig,
    ignorePatterns: ['dist/**', 'node_modules/**', 'CHANGELOG.md', 'pnpm-lock.yaml'],
});
