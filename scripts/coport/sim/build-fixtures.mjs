import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const output = 'dist/coport-m1/compiled'
const options = { cwd: repo, stdio: 'inherit' }
mkdirSync(join(repo, output), { recursive: true })
execFileSync(process.execPath, ['scripts/coport/build-native.mjs', '--sim-speed-probe'], options)
execFileSync(process.execPath, [
    'node_modules/typescript/bin/tsc', '--target', 'es2022', '--module', 'commonjs', '--skipLibCheck',
    '--esModuleInterop', '--outDir', output, 'app/lib/coport/sessionManager.ts', 'app/lib/coport/mcpHost.ts',
    'app/lib/coport/serialSettingsStore.ts', 'app/lib/coport/serialIpc.ts',
    'app/lib/coport/serialFileIpc.ts',
], options)
for (const file of ['app/lib/coport/history.js', 'app/dist/coport-queued-read.node']) {
    copyFileSync(join(repo, file), join(repo, output, file.split('/').at(-1)))
}
writeFileSync(join(repo, output, 'package.json'), '{"type":"commonjs"}\n')
try {
    symlinkSync('../../../app/node_modules', join(repo, output, 'node_modules'))
} catch (error) {
    if (error.code !== 'EEXIST') throw error
}
execFileSync('clang', [
    'scripts/coport/sim/reopen.c', '-framework', 'ApplicationServices', '-o', 'dist/coport-m1/reopen',
], options)

execFileSync(process.execPath, [
    'node_modules/webpack/bin/webpack.js',
    '--config', 'scripts/coport/fixtures/plugins/tabby-coport-fixture/webpack.config.mjs',
    '--output-path', join(repo, 'dist/coport-m1/plugins/tabby-coport-fixture/dist'),
], options)
copyFileSync(
    join(repo, 'scripts/coport/fixtures/plugins/tabby-coport-fixture/package.json'),
    join(repo, 'dist/coport-m1/plugins/tabby-coport-fixture/package.json'),
)
