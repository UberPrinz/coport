#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)))

const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024" fill="none">
  <defs>
    <linearGradient id="coport-bg" x1="160" y1="92" x2="864" y2="932" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#232B4A"/>
      <stop offset="100%" stop-color="#151A30"/>
    </linearGradient>
  </defs>
  <rect x="92" y="92" width="840" height="840" rx="188" fill="url(#coport-bg)"/>
  <path d="M290 380L438 510L290 640" stroke="#7BE3C8" stroke-width="64" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M548 640H728" stroke="#7BE3C8" stroke-width="64" stroke-linecap="round"/>
</svg>
`

function buildTrayTemplateSvg (size) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${size}" height="${size}" fill="none">
  <path d="M10 18L27 32L10 46" stroke="#000000" stroke-width="7.5" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M34 46H54" stroke="#000000" stroke-width="7.5" stroke-linecap="round"/>
</svg>
`
}

function runSips (args) {
    const result = spawnSync('/usr/bin/sips', args, { encoding: 'utf8' })
    if (result.status !== 0) {
        const detail = [result.error?.message, result.stdout, result.stderr].filter(Boolean).join('\n').trim()
        throw new Error(`sips ${args.join(' ')} failed: ${detail}`)
    }
}

if (process.platform !== 'darwin') {
    throw new Error('scripts/coport/generate-brand-assets.mjs requires macOS native sips')
}

const tempDir = mkdtempSync(join(tmpdir(), 'coport-brand-assets-'))

try {
    writeFileSync(join(repoRoot, 'app/assets/logo.svg'), LOGO_SVG, 'utf8')
    writeFileSync(join(repoRoot, 'build/icons/icon.svg'), LOGO_SVG, 'utf8')

    const trayTemplateVariants = [
        { size: 16, outputs: ['app/assets/tray-darwinTemplate.png', 'app/assets/tray-darwinHighlightTemplate.png'] },
        { size: 32, outputs: ['app/assets/tray-darwinTemplate@2x.png', 'app/assets/tray-darwinHighlightTemplate@2x.png'] },
    ]
    for (const { size, outputs } of trayTemplateVariants) {
        const svgPath = join(tempDir, `tray-template-${size}.svg`)
        const rasterPath = join(tempDir, `tray-template-${size}.png`)
        writeFileSync(svgPath, buildTrayTemplateSvg(size), 'utf8')
        runSips(['-s', 'format', 'png', '-z', String(size), String(size), svgPath, '--out', rasterPath])
        for (const output of outputs) {
            copyFileSync(rasterPath, join(repoRoot, output))
        }
    }

    const icnsPath = join(repoRoot, 'build/mac/icon.icns')
    const basePngPath = join(tempDir, 'icon-1024.png')
    runSips(['-s', 'format', 'png', icnsPath, '--out', basePngPath])

    const iconOutputs = [
        { size: 32, output: 'app/assets/tray.png' },
        { size: 16, output: 'build/icons/16x16.png' },
        { size: 32, output: 'build/icons/32x32.png' },
        { size: 64, output: 'build/icons/64x64.png' },
        { size: 128, output: 'build/icons/128x128.png' },
        { size: 256, output: 'build/icons/256x256.png' },
        { size: 512, output: 'build/icons/512x512.png' },
        { size: 1024, output: 'build/icons/Icon-MacOS-512x512@2x.png' },
    ]
    for (const { size, output } of iconOutputs) {
        runSips(['-s', 'format', 'png', '-z', String(size), String(size), basePngPath, '--out', join(repoRoot, output)])
    }

    console.log('Generated Coport brand assets successfully.')
} finally {
    rmSync(tempDir, { recursive: true, force: true })
}
