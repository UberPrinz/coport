import { createHash } from 'crypto'
import { posix } from 'path'
import { gunzipSync } from 'zlib'
import { SerialFailure } from './serialHub'

export class FileFailure extends SerialFailure {
    constructor (code: string, public readonly reason?: string, public readonly details?: object) {
        super(code, reason ?? code)
    }
}

export function remotePath (value: unknown): string {
    if (typeof value !== 'string' || !value.startsWith('/') || /[\x00\r\n]/u.test(value) ||
        Buffer.byteLength(value) > 4096 || Buffer.from(value).toString() !== value) {
        throw new FileFailure('invalid_argument')
    }
    return posix.normalize(value)
}

export function quote (value: string): string {
    if (value.includes(String.fromCharCode(3))) {
        const octal = Array.from(Buffer.from(value), byte => '\\' + byte.toString(8).padStart(3, '0')).join('')
        return '"$(printf ' + quote(octal) + ')"'
    }
    return '\'' + value.replace(/'/g, '\'\\\'\'') + '\''
}

export function tags (nonce: string): { frame: string, list: string, data: string } {
    if (!/^[0-9a-f]{4}$/.test(nonce)) {
        throw new FileFailure('invalid_argument')
    }
    return { frame: '\x1b]6974;' + nonce + ';', list: '@' + nonce + '@L ', data: '@' + nonce + '@:' }
}

export const MAX_CHUNK_ATTEMPTS = 4

export function chunkSizes (baud: number): { up: number, down: number, window: number } {
    return {
        window: baud <= 19200 ? 1 : 2,
        down: baud <= 9600 ? (baud <= 4800 ? 256 : 512) : 1024 * (baud >= 460800 ? 32 : baud >= 230400 ? 16 : baud >= 115200 ? 4 : 1),
        up: 1024 * (baud >= 460800 ? 16 : baud >= 115200 ? 4 : 1),
    }
}

export function digest (algorithm: string): { update: (data: Buffer) => void, finish: () => string } {
    if (algorithm !== 'cksum') {
        const hash = createHash(algorithm)
        return { update: (data: Buffer) => { hash.update(data) }, finish: () => hash.digest('hex') }
    }
    let crc = 0
    let length = 0
    function add (byte: number) {
        crc ^= byte << 24
        for (let i = 0; i < 8; i++) {
            crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0)
        }
    }
    return {
        update (data: Buffer) {
            length += data.length
            for (const byte of data) { add(byte) }
        },
        finish () {
            for (let n = length; n; n = Math.floor(n / 256)) { add(n & 255) }
            return String(~crc >>> 0)
        },
    }
}

export function decodeChunk (encoding: string, lines: string[], size: number, algorithm: string, expected: string): Buffer {
    const hex = encoding === 'hex' || encoding === 'od'
    const text = lines.join('')
    if (hex ? !/^(?:[a-f0-9]{2})*$/i.test(text) : !/^(?:[a-zA-Z0-9+/]{4})*(?:[a-zA-Z0-9+/]{2}==|[a-zA-Z0-9+/]{3}=)?$/.test(text)) {
        throw new FileFailure('transfer_failed', 'verify_mismatch')
    }
    let bytes: Buffer = Buffer.from(text, hex ? 'hex' : 'base64')
    if (encoding === 'gzip+b64') {
        bytes = gunzipSync(bytes, { maxOutputLength: Math.max(1, size) })
    }
    const hash = digest(algorithm)
    hash.update(bytes)
    if (bytes.length !== size || hash.finish() !== expected) {
        throw new FileFailure('transfer_failed', 'verify_mismatch')
    }
    return bytes
}

export interface Capabilities { list: string, up: string, down: string, chunkHash: string, fileHash: string, missing: string[] }

export function capabilities (fields: string[]): Capabilities {
    const [list, down, up, chunkHash, fileHash, absent = ''] = fields
    const missing = absent.split(',').filter(Boolean)
    if (!['stat', 'ls-gnu', 'ls-bb', 'ls'].includes(list) ||
        !['gzip+b64', 'b64', 'uu', 'hex', 'od'].includes(down) || !['head', 'dd-fullblock', 'base64'].includes(up) ||
        ![chunkHash, fileHash].every(x => ['md5', 'sha1', 'sha256', 'cksum'].includes(x))) {
        throw new FileFailure('missing_tool', undefined, { tools: missing })
    }
    return { list, down, up, chunkHash, fileHash, missing }
}

export interface Entry { name: string, fullPath: string, mode: number, size: number, modified: number, isDirectory: boolean, isSymlink: boolean }

export function parseEntry (line: string, dir: string, format: string): Entry {
    let name = '', mode = 0, size = 0, modified = 0
    if (format === 'stat') {
        const m = /^([\da-f]+) (\d+) (-?\d+) (.+)$/i.exec(line)
        if (!m) { throw new FileFailure('remote_error', 'failed') }
        mode = parseInt(m[1], 16)
        size = Number(m[2])
        modified = Number(m[3])
        name = posix.basename(m[4])
    } else {
        const m = /^([-dlbcps][rwxstST-]{9})\S*\s+\d+\s+\S+\s+\S+\s+(\d+(?:,\s*\d+)?)\s+(.+)$/.exec(line)
        if (!m) { throw new FileFailure('remote_error', 'failed') }
        const date = format === 'ls-gnu' ? /^(\d+) (.+)$/.exec(m[3]) :
            /^(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4}) (.+)$/.exec(m[3]) ?? /^(\S+\s+\d+\s+\S+) (.+)$/.exec(m[3])
        if (!date) { throw new FileFailure('remote_error', 'failed') }
        const types = { d: 0o040000, l: 0o120000, '-': 0o100000, b: 0o060000, c: 0o020000, p: 0o010000, s: 0o140000 }
        mode = types[m[1][0]]
        for (let i = 1; i <= 9; i++) {
            if ('rwxts'.includes(m[1][i])) { mode |= 1 << (9 - i) }
        }
        if (/[sS]/.test(m[1][3])) { mode |= 0o4000 }
        if (/[sS]/.test(m[1][6])) { mode |= 0o2000 }
        if (/[tT]/.test(m[1][9])) { mode |= 0o1000 }
        size = m[2].includes(',') ? 0 : Number(m[2])
        modified = format === 'ls-gnu' ? Number(date[1]) : Math.floor(Date.parse(date[1]) / 1000) || 0
        name = posix.basename(m[1].startsWith('l') ? date[2].split(' -> ')[0] : date[2])
    }
    return { name, fullPath: posix.join(dir, name), mode, size, modified,
        isDirectory: (mode & 0o170000) === 0o040000, isSymlink: (mode & 0o170000) === 0o120000 }
}
