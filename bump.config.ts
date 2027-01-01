import { execFileSync } from 'node:child_process';
import { defineConfig } from 'bumpp';

export default defineConfig({
    commit: 'chore: release v%s',
    tag: 'v%s',
    push: true,
    noGitCheck: false,
    execute(operation) {
        execFileSync(
            'pnpm',
            [
                'exec',
                'changelogen',
                '--output',
                'CHANGELOG.md',
                '--noAuthors',
                '-r',
                operation.state.newVersion,
            ],
            {
                cwd: operation.options.cwd,
                stdio: 'inherit',
                shell: process.platform === 'win32',
            },
        );
        operation.update({ updatedFiles: [...operation.state.updatedFiles, 'CHANGELOG.md'] });
    },
});
