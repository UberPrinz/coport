import assert from 'node:assert/strict'
import test from 'node:test'
import { orderMatchedSiblings } from '../../../tabby-core/src/api/selector.ts'
import {
    addProfileToBlacklist,
    canonicalSerialPort,
    getProfileBlacklistIds,
    isProfileBlacklistedInList,
    removeProfileFromBlacklist,
    serialBlacklistAliases,
    serialProfileIdForPort,
} from '../../../tabby-core/src/api/serialBlacklist.ts'
import { formatSerialPorts, serialPortWeight } from '../../../tabby-serial/src/services/serialPorts.ts'

test('prefers WCH and annotates the corresponding Apple port', () => {
    const input = [
        { path: '/dev/cu.usbserial-1130', manufacturer: 'Apple' },
        { path: '/dev/cu.usbserial-9999' },
        { path: '/dev/cu.wchusbserial1130', manufacturer: 'WCH' },
    ]
    assert.deepEqual(formatSerialPorts(input), [
        { name: '/dev/cu.wchusbserial1130', description: 'WCH' },
        { name: '/dev/cu.usbserial-1130', description: 'Apple · 苹果驱动，高波特率可能失真' },
        { name: '/dev/cu.usbserial-9999', description: undefined },
    ])
})

test('canonicalizes /dev/tty.* to /dev/cu.*, deduplicates, and preserves WCH priority & Apple warning', () => {
    assert.equal(canonicalSerialPort('/dev/tty.wchusbserial1130'), '/dev/cu.wchusbserial1130')
    assert.equal(canonicalSerialPort('/dev/cu.wchusbserial1130'), '/dev/cu.wchusbserial1130')
    assert.equal(canonicalSerialPort('/dev/ttys004'), '/dev/ttys004')
    assert.equal(serialPortWeight('/dev/tty.wchusbserial1130'), 1.9)
    assert.equal(serialPortWeight('/dev/cu.wchusbserial1130'), 1.9)
    assert.equal(serialPortWeight('/dev/tty.usbserial-1130'), 2)

    const formatted = formatSerialPorts([
        { path: '/dev/tty.usbserial-1130', manufacturer: 'Apple' },
        { path: '/dev/cu.usbserial-1130' },
        { path: '/dev/tty.wchusbserial1130', manufacturer: 'WCH', serialNumber: '1130' },
    ])
    assert.deepEqual(formatted, [
        { name: '/dev/cu.wchusbserial1130', description: 'WCH 1130' },
        { name: '/dev/cu.usbserial-1130', description: 'Apple · 苹果驱动，高波特率可能失真' },
    ])
})

test('merges active background MCP sessions onto matching ports and appends non-listed active sessions', () => {
    const baseConfig = {
        port: '/dev/cu.wchusbserial1130',
        baudrate: 921600,
        databits: 8,
        stopbits: 1,
        parity: 'none',
        rtscts: false,
        xon: false,
        xoff: false,
        xany: false,
    }
    const ptyConfig = { ...baseConfig, port: '/dev/ttys012', baudrate: 115200 }
    const formatted = formatSerialPorts(
        [
            { path: '/dev/cu.wchusbserial1130', manufacturer: 'WCH' },
            { path: '/dev/cu.usbserial-1130', manufacturer: 'Apple' },
        ],
        [
            {
                generation: 'gen-wch',
                path: '/dev/tty.wchusbserial1130',
                canonicalPath: '/dev/cu.wchusbserial1130',
                config: baseConfig,
                configRevision: 1,
                uiAttached: false,
                mcpRefs: 1,
            },
            {
                generation: 'gen-pty',
                path: '/dev/ttys012',
                canonicalPath: '/dev/ttys012',
                config: ptyConfig,
                configRevision: 2,
                uiAttached: false,
                mcpRefs: 2,
            },
        ],
    )

    assert.equal(formatted.length, 3)
    assert.equal(formatted[0].name, '/dev/cu.wchusbserial1130')
    assert.equal(formatted[0].description, 'WCH · 后台运行中 · AI 占用 · 921600')
    assert.equal(formatted[0].activeSession?.generation, 'gen-wch')
    assert.equal(formatted[1].name, '/dev/cu.usbserial-1130')
    assert.equal(formatted[1].description, 'Apple · 苹果驱动，高波特率可能失真')
    assert.equal(formatted[1].activeSession, undefined)
    assert.equal(formatted[2].name, '/dev/ttys012')
    assert.equal(formatted[2].description, '后台运行中 · AI 占用 · 115200')
    assert.equal(formatted[2].activeSession?.mcpRefs, 2)
})

test('shared production blacklist logic hides legacy devtty entries, clears both IDs on unblacklist, and writes canonical devcu', () => {
    const cuId = serialProfileIdForPort('/dev/cu.Bluetooth-Incoming-Port')
    const fromTtyId = serialProfileIdForPort('/dev/tty.Bluetooth-Incoming-Port')
    assert.equal(cuId, 'serial:port-devcu-Bluetooth-Incoming-Port')
    assert.equal(fromTtyId, cuId)

    const aliasesFromCu = serialBlacklistAliases(cuId)
    assert.deepEqual(aliasesFromCu, [
        'serial:port-devcu-Bluetooth-Incoming-Port',
        'serial:port-devtty-Bluetooth-Incoming-Port',
    ])
    assert.deepEqual(serialBlacklistAliases('serial:port-devtty-Bluetooth-Incoming-Port'), aliasesFromCu)
    assert.deepEqual(serialBlacklistAliases('/dev/tty.Bluetooth-Incoming-Port'), aliasesFromCu)
    assert.deepEqual(serialBlacklistAliases('/dev/cu.Bluetooth-Incoming-Port'), aliasesFromCu)

    const builtinProfile = {
        id: cuId,
        type: 'serial',
        isBuiltin: true,
        options: { port: '/dev/cu.Bluetooth-Incoming-Port' },
    }
    const customProfile = {
        id: 'serial:custom:bluetooth-debug:1234',
        type: 'serial',
        isBuiltin: false,
        options: { port: '/dev/cu.Bluetooth-Incoming-Port' },
    }
    const otherProfile = {
        id: 'serial:port-devcu-NotBlocked',
        type: 'serial',
        isBuiltin: true,
        options: { port: '/dev/cu.NotBlocked' },
    }

    assert.deepEqual(getProfileBlacklistIds(builtinProfile), aliasesFromCu)
    assert.deepEqual(getProfileBlacklistIds(customProfile), ['serial:custom:bluetooth-debug:1234'])

    // Legacy config.yaml entry with devtty hides the canonical devcu builtin profile
    const legacyBlacklist = ['serial:port-devtty-Bluetooth-Incoming-Port', 'serial:port-devcu-Other']
    assert.equal(isProfileBlacklistedInList(builtinProfile, legacyBlacklist), true)
    assert.equal(isProfileBlacklistedInList(customProfile, legacyBlacklist), false)
    assert.equal(isProfileBlacklistedInList(otherProfile, legacyBlacklist), false)

    // Unblacklisting via production helper removes both legacy devtty and canonical devcu IDs
    const mixedBlacklist = [
        'serial:port-devtty-Bluetooth-Incoming-Port',
        'serial:port-devcu-Bluetooth-Incoming-Port',
        'serial:port-devcu-Other',
    ]
    const afterUnblacklist = removeProfileFromBlacklist(builtinProfile, mixedBlacklist)
    assert.deepEqual(afterUnblacklist, ['serial:port-devcu-Other'])
    assert.equal(isProfileBlacklistedInList(builtinProfile, afterUnblacklist), false)

    // Re-blacklisting writes canonical devcu ID without rewriting unrelated legacy entries
    const withUnrelatedLegacy = ['serial:port-devtty-KeepUntouched']
    const afterBlacklist = addProfileToBlacklist(
        { id: 'serial:port-devtty-Bluetooth-Incoming-Port', type: 'serial', isBuiltin: true },
        withUnrelatedLegacy,
    )
    assert.deepEqual(afterBlacklist, [
        'serial:port-devtty-KeepUntouched',
        'serial:port-devcu-Bluetooth-Incoming-Port',
    ])
})

test('WCH remains first in filtered results without moving unrelated profiles', () => {
    const apple = { name: 'Apple', weight: -1, searchOrderGroup: '1130', searchOrderPriority: 1 }
    const wch = { name: 'WCH', weight: serialPortWeight('/dev/cu.wchusbserial1130'), searchOrderGroup: '1130', searchOrderPriority: 0 }
    const ssh = { name: 'Unrelated SSH profile' }
    const options = [apple, ssh, wch]
    orderMatchedSiblings(options)
    assert.deepEqual(options, [wch, ssh, apple])
})
