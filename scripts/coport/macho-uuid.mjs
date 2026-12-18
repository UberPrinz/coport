import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import plist from 'plist'

const MH_MAGIC = 0xfeedface
const MH_CIGAM = 0xcefaedfe
const MH_MAGIC_64 = 0xfeedfacf
const MH_CIGAM_64 = 0xcffaedfe
const FAT_MAGIC = 0xcafebabe
const FAT_MAGIC_64 = 0xcafebabf
const LC_UUID = 0x1b
const LC_UUID_SIZE = 24

export function formatUuid (bytes) {
    if (!Buffer.isBuffer(bytes) || bytes.length !== 16) {
        throw new Error(`Expected 16-byte UUID buffer, got ${bytes?.length}`)
    }
    const hex = bytes.toString('hex').toUpperCase()
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function deriveMachOUuid ({ bundleId, relativePath, cputype, cpusubtype }) {
    if (!bundleId || !relativePath) {
        throw new Error('bundleId and relativePath are required to derive a Mach-O LC_UUID')
    }
    const normalizedPath = relativePath.replace(/\\/g, '/')
    const digest = createHash('sha256')
        .update(`coport-lc-uuid:v1\0${bundleId}\0${normalizedPath}\0${cputype}:${cpusubtype}`)
        .digest()
    const bytes = Buffer.from(digest.subarray(0, 16))
    bytes[6] = (bytes[6] & 0x0f) | 0x50
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    return bytes
}

function readThinSliceUuid (buffer, sliceOffset, sliceSize) {
    if (sliceOffset < 0 || sliceOffset + 28 > buffer.length || sliceOffset + sliceSize > buffer.length) {
        throw new Error(`Mach-O slice out of bounds (offset=${sliceOffset}, size=${sliceSize})`)
    }
    const magic = buffer.readUInt32LE(sliceOffset)
    let is64 = false
    let littleEndian = true
    if (magic === MH_MAGIC_64) {
        is64 = true
        littleEndian = true
    } else if (magic === MH_CIGAM_64) {
        is64 = true
        littleEndian = false
    } else if (magic === MH_MAGIC) {
        is64 = false
        littleEndian = true
    } else if (magic === MH_CIGAM) {
        is64 = false
        littleEndian = false
    } else {
        throw new Error(`Unsupported Mach-O magic 0x${magic.toString(16)} at offset ${sliceOffset}`)
    }

    const headerSize = is64 ? 32 : 28
    if (sliceOffset + headerSize > buffer.length) {
        throw new Error(`Truncated Mach-O header at offset ${sliceOffset}`)
    }

    const readU32 = offset => (littleEndian ? buffer.readUInt32LE(offset) : buffer.readUInt32BE(offset))
    const readI32 = offset => (littleEndian ? buffer.readInt32LE(offset) : buffer.readInt32BE(offset))

    const cputype = readI32(sliceOffset + 4)
    const cpusubtype = readI32(sliceOffset + 8)
    const ncmds = readU32(sliceOffset + 16)
    const sizeofcmds = readU32(sliceOffset + 20)
    const cmdsStart = sliceOffset + headerSize
    const cmdsEnd = cmdsStart + sizeofcmds
    if (cmdsEnd > sliceOffset + sliceSize) {
        throw new Error(`Mach-O load commands exceed slice bounds (${cmdsEnd} > ${sliceOffset + sliceSize})`)
    }

    let cursor = cmdsStart
    for (let i = 0; i < ncmds; i += 1) {
        if (cursor + 8 > cmdsEnd) {
            throw new Error(`Truncated Mach-O load command #${i} at offset ${cursor}`)
        }
        const cmd = readU32(cursor)
        const cmdsize = readU32(cursor + 4)
        if (cmdsize < 8 || cursor + cmdsize > cmdsEnd) {
            throw new Error(`Invalid Mach-O load command size ${cmdsize} at offset ${cursor}`)
        }
        if (cmd === LC_UUID) {
            if (cmdsize !== LC_UUID_SIZE) {
                throw new Error(`Unexpected LC_UUID cmdsize ${cmdsize} (expected ${LC_UUID_SIZE})`)
            }
            const uuidOffset = cursor + 8
            return {
                sliceOffset,
                cputype,
                cpusubtype,
                uuidOffset,
                uuid: formatUuid(buffer.subarray(uuidOffset, uuidOffset + 16)),
            }
        }
        cursor += cmdsize
    }
    throw new Error(`No LC_UUID load command found in Mach-O slice at offset ${sliceOffset}`)
}

export function readMachOUuids (buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 8) {
        throw new Error('Invalid Mach-O buffer')
    }
    const bigMagic = buffer.readUInt32BE(0)
    if (bigMagic === FAT_MAGIC || bigMagic === FAT_MAGIC_64) {
        const isFat64 = bigMagic === FAT_MAGIC_64
        const nfatArch = buffer.readUInt32BE(4)
        const entrySize = isFat64 ? 32 : 20
        if (8 + nfatArch * entrySize > buffer.length) {
            throw new Error(`Truncated universal Mach-O header (${nfatArch} slices)`)
        }
        const slices = []
        for (let i = 0; i < nfatArch; i += 1) {
            const base = 8 + i * entrySize
            const offset = isFat64 ? Number(buffer.readBigUInt64BE(base + 8)) : buffer.readUInt32BE(base + 8)
            const size = isFat64 ? Number(buffer.readBigUInt64BE(base + 16)) : buffer.readUInt32BE(base + 12)
            slices.push(readThinSliceUuid(buffer, offset, size))
        }
        return slices
    }
    return [readThinSliceUuid(buffer, 0, buffer.length)]
}

export function patchMachOUuidBuffer (buffer, { bundleId, relativePath }) {
    const slices = readMachOUuids(buffer)
    return slices.map(slice => {
        const nextBytes = deriveMachOUuid({
            bundleId,
            relativePath,
            cputype: slice.cputype,
            cpusubtype: slice.cpusubtype,
        })
        nextBytes.copy(buffer, slice.uuidOffset)
        return {
            cputype: slice.cputype,
            cpusubtype: slice.cpusubtype,
            previousUuid: slice.uuid,
            uuid: formatUuid(nextBytes),
        }
    })
}

function readBundleExecutableName (bundlePath) {
    const infoPath = join(bundlePath, 'Contents', 'Info.plist')
    if (!existsSync(infoPath)) {
        return null
    }
    const xml = execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', infoPath], { encoding: 'utf8' })
    const parsed = plist.parse(xml)
    return typeof parsed?.CFBundleExecutable === 'string' && parsed.CFBundleExecutable.length > 0
        ? parsed.CFBundleExecutable
        : null
}

export function listAppBundleMachOExecutables (appPath) {
    const executables = []
    const mainExe = readBundleExecutableName(appPath)
    if (!mainExe) {
        throw new Error(`Missing CFBundleExecutable in ${join(appPath, 'Contents', 'Info.plist')}`)
    }
    executables.push(posix.join('Contents', 'MacOS', mainExe))

    const frameworksDir = join(appPath, 'Contents', 'Frameworks')
    if (existsSync(frameworksDir)) {
        const helperBundles = readdirSync(frameworksDir, { withFileTypes: true })
            .filter(entry => entry.isDirectory() && entry.name.endsWith('.app'))
            .map(entry => entry.name)
            .sort()
        for (const helperBundle of helperBundles) {
            const helperExe = readBundleExecutableName(join(frameworksDir, helperBundle))
            if (helperExe) {
                executables.push(posix.join('Contents', 'Frameworks', helperBundle, 'Contents', 'MacOS', helperExe))
            }
        }
    }
    return executables
}

export function patchAppBundleMachOUuids (appPath, bundleId) {
    const executables = listAppBundleMachOExecutables(appPath)
    const results = []
    for (const relativePath of executables) {
        const filePath = join(appPath, relativePath)
        const buffer = readFileSync(filePath)
        const slices = patchMachOUuidBuffer(buffer, { bundleId, relativePath })
        writeFileSync(filePath, buffer)
        results.push({ relativePath, slices })
    }
    return results
}

export function verifyAppBundleMachOUuids (appPath, bundleId) {
    const executables = listAppBundleMachOExecutables(appPath)
    return executables.map(relativePath => {
        const filePath = join(appPath, relativePath)
        const buffer = readFileSync(filePath)
        const slices = readMachOUuids(buffer).map(slice => {
            const expectedUuid = formatUuid(deriveMachOUuid({
                bundleId,
                relativePath,
                cputype: slice.cputype,
                cpusubtype: slice.cpusubtype,
            }))
            return {
                cputype: slice.cputype,
                cpusubtype: slice.cpusubtype,
                uuid: slice.uuid,
                expectedUuid,
                matches: slice.uuid === expectedUuid && !slice.uuid.startsWith('4C4C44'),
            }
        })
        return { relativePath, slices }
    })
}
