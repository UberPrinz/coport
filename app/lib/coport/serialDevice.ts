import { EventEmitter } from 'node:events'
import { closeSync, fstatSync, readSync, writeSync } from 'node:fs'
import { access, readdir } from 'node:fs/promises'
import { basename } from 'node:path'
import { getSystemErrorName } from 'node:util'
import { SerialFailure } from './serialHub'
import type { SerialConfig } from './sessionManager'

interface DarwinPort {
    fd: number
    poller: EventEmitter & { poll: (mask: number) => void }
    close: () => Promise<void>
    update: (options: { baudRate: number }) => Promise<void>
}

export interface SerialDevice {
    queuedReadBytes: () => number
    read: (buffer: Buffer) => number
    write: (buffer: Buffer, offset: number) => number
    watch: (readable: boolean, writable: boolean) => void
    onReady: (readable: () => void, writable: () => void, lost: () => void) => void
    setBaudRate: (rate: number) => Promise<void>
    close: () => Promise<void>
}

export function canonicalDarwinPort (port: string): string {
    return port.replace(/^\/dev\/tty\./, '/dev/cu.')
}

export function serialFailure (error: Error & { code?: string, errno?: number, stage?: string }): SerialFailure {
    const code = error.code ?? (error.errno ? getSystemErrorName(-Math.abs(error.errno)) : '')
    let mapped = 'port_unavailable'
    if (['ENOENT', 'ENOTDIR', 'ENXIO', 'ENODEV'].includes(code)) {
        mapped = 'device_not_found'
    } else if (['EPERM', 'EACCES'].includes(code)) {
        mapped = 'permission_denied'
    } else if (['EBUSY', 'EWOULDBLOCK', 'EAGAIN'].includes(code)) {
        mapped = error.stage === 'tiocoutq' ? 'busy' : 'port_busy'
    } else if (code === 'EINVAL' || error.stage === 'set_speed' || code === 'ELOOP') {
        mapped = 'invalid_argument'
    }
    return new SerialFailure(mapped, error.message)
}

const lastFailure = new Map<string, string>()
async function nativeOperation<T> (path: string, baudrate: number, run: () => Promise<T>): Promise<T> {
    const start = Date.now()
    try {
        const result = await run()
        lastFailure.delete(path)
        return result
    } catch (error) {
        const failure = serialFailure(error)
        const signature = `${error.stage}/${error.errno}`
        if (lastFailure.get(path) !== signature) {
            if (lastFailure.size >= 100) {
                lastFailure.delete(lastFailure.keys().next().value!)
            }
            lastFailure.set(path, signature)
            const details = { stage: error.stage, syscall: error.syscall, errno: error.errno,
                port: basename(path), baudrate, ms: Date.now() - start }
            if (failure.code === 'port_unavailable') {
                console.error('coport: serial operation failed', details)
            } else {
                console.warn('coport: serial operation failed', details)
            }
        }
        throw failure
    }
}

interface ListedPort {
    path: string
    canonicalPath: string
    manufacturer?: string
    serialNumber?: string
    vendorId?: string
    productId?: string
    locationId?: string
}

async function scanSerialPorts (): Promise<ListedPort[]> {
    const ports: ListedPort[] = await require('serialport').SerialPort.binding.list()
    if (process.platform !== 'darwin') {
        return ports.map(p => ({ ...p, canonicalPath: p.path }))
    }
    const found = new Map<string, ListedPort>()
    await Promise.all(ports.map(async port => {
        const path = canonicalDarwinPort(port.path)
        if (!path.startsWith('/dev/cu.') || !await access(path).then(() => true, () => false)) {
            return
        }
        found.set(path, { ...port, path, canonicalPath: path })
    }))
    for (const name of await readdir('/dev')) {
        const path = '/dev/' + name
        if (name.startsWith('cu.') && !found.has(path)) {
            found.set(path, { path, canonicalPath: path })
        }
    }
    return [...found.values()]
}

interface ScanWaiter {
    resolve: (ports: ListedPort[]) => void
    reject: (error: unknown) => void
}

// Keep one physical scan alive until it settles. Timed-out callers can leave
// independently, including when a driver never completes the underlying scan.
let activeScanWaiters: Set<ScanWaiter> | undefined = undefined
export function listSerialPorts (timeoutMs = 3000): Promise<ListedPort[]> {
    const waiters = activeScanWaiters ?? new Set<ScanWaiter>()
    if (!activeScanWaiters) {
        activeScanWaiters = waiters
        void scanSerialPorts().finally(() => { activeScanWaiters = undefined }).then(
            ports => waiters.forEach(waiter => waiter.resolve(ports)),
            error => waiters.forEach(waiter => waiter.reject(error)),
        )
    }
    let timer: ReturnType<typeof setTimeout> | undefined = undefined
    return new Promise<ListedPort[]>((resolve, reject) => {
        const waiter = { resolve, reject }
        waiters.add(waiter)
        timer = setTimeout(() => {
            waiters.delete(waiter)
            reject(new SerialFailure('timeout', 'Serial scan timed out'))
        }, timeoutMs)
    }).finally(() => clearTimeout(timer))
}

export async function openDevice (path: string, identity: bigint, config: SerialConfig): Promise<SerialDevice> {
    const { SerialPort } = require('serialport')
    const { queuedReadBytes, openSerialPort, setBaudRate } = require('./coport-queued-read.node')
    const options = {
        path, baudRate: config.baudrate, dataBits: config.databits, stopBits: config.stopbits,
        parity: config.parity, rtscts: config.rtscts, xon: config.xon, xoff: config.xoff, xany: config.xany,
    }
    const openDarwinPort = async (): Promise<DarwinPort> => {
        const { DarwinPortBinding } = require('@serialport/bindings-cpp/dist/darwin')
        const fd = await nativeOperation<number>(path, config.baudrate, () => openSerialPort(options))
        try {
            return new DarwinPortBinding(fd, options)
        } catch (error) {
            closeSync(fd)
            throw error
        }
    }
    const port: DarwinPort = process.platform === 'darwin' ? await openDarwinPort() : await SerialPort.binding.open(options)
    try {
        if (fstatSync(port.fd, { bigint: true }).rdev !== identity) {
            throw new SerialFailure('device_not_found', 'The serial device changed during open')
        }
    } catch (error) {
        await port.close()
        throw error
    }

    // The binding opens the descriptor O_NONBLOCK. Use its poller, but perform
    // I/O on the JS thread so driver watermarks and writes share one ordering.
    const nonBlocking = (action: () => number) => {
        try {
            return action()
        } catch (error) {
            if (error.code === 'EAGAIN' || error.code === 'EWOULDBLOCK' || error.code === 'EINTR') {
                return -1
            }
            throw error
        }
    }
    return {
        queuedReadBytes: () => queuedReadBytes(port.fd),
        read: buffer => nonBlocking(() => readSync(port.fd, buffer)),
        write: (buffer, offset) => nonBlocking(() => writeSync(port.fd, buffer, offset, buffer.length - offset)),
        watch: (readable, writable) => port.poller.poll(4 | (readable ? 1 : 0) | (writable ? 2 : 0)),
        onReady: (readable, writable, lost) => {
            port.poller.on('readable', error => error ? lost() : readable())
            port.poller.on('writable', error => error ? lost() : writable())
            port.poller.on('disconnect', lost)
        },
        setBaudRate: baudRate => process.platform === 'darwin'
            ? nativeOperation(path, baudRate, () => setBaudRate(port.fd, baudRate))
            : port.update({ baudRate }),
        close: async () => {
            port.poller.removeAllListeners()
            await port.close()
        },
    }
}
