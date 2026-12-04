const test = require('node:test')
const assert = require('node:assert/strict')
const { ConsoleDemux } = require('../../../dist/coport-m1/compiled/consoleDemux')
const { STAGE1 } = require('../../../dist/coport-m1/compiled/boardScript')
const frame = text => '\x1b]6974;0abc;' + text + '\x07'
const begin = STAGE1 + '\r\nCoPoRt-FB1\r\n' + frame('R caps')
function feed (demux, text, step) {
    const bytes = Buffer.from(text)
    const output = []
    for (let i = 0; i < bytes.length; i += step) output.push(demux.push(bytes.subarray(i, i + step)))
    return Buffer.concat(output).toString()
}

test('lease tags distinguish lookalike log lines at every input boundary', () => {
    const body = ':QUJD\r\nevent\n@0abc@:QUJD\r\n:QUJD\nunterminated'
    for (const step of [1, 2, 3, 7, 80, 4096]) {
        const packets = []
        const d = new ConsoleDemux('0abc', '#', p => packets.push(p))
        const wire = begin + 'prefix@0abc@L 81ff 3 10 ./abc\r\n' + frame('C 1 0') + body + frame('D 1 0 3 sum') +
            '@dead@:1234\n' + frame('Z') + '# '
        assert.equal(feed(d, wire, step) + d.finish().bytes.toString(), 'prefix:QUJD\r\nevent\n:QUJD\nunterminated@dead@:1234\n# ')
        assert.deepEqual(packets.filter(p => p.kind === 'data').map(p => p.value), ['QUJD'])
        assert.deepEqual(packets.filter(p => p.kind === 'list').map(p => p.value), ['81ff 3 10 ./abc'])
    }
})

test('ash wrapped echo and complete log injected between arbitrary echo bytes', () => {
    for (let i = 0; i <= STAGE1.length; i++) {
        const d = new ConsoleDemux('0abc', undefined, () => {})
        const wire = STAGE1.slice(0, i) + '!log\r\n' + STAGE1.slice(i) + '\r\r\nCoPoRt-FB1\r\n' + frame('R')
        assert.equal(feed(d, wire, 7), '!log\r\n')
    }
    const d = new ConsoleDemux('0abc', '#', () => {})
    const wire = STAGE1.slice(0, 80) + '\r\r\n' + STAGE1.slice(80) + '\r\nCoPoRt-FB1\r\n' + frame('R') + frame('Z') + '\x1b]133;A\x07# \x1b]133;B\x07'
    assert.equal(feed(d, wire, 1), '')
    assert.deepEqual(d.finish(), { restored: true, bytes: Buffer.alloc(0) })
})

test('long foreign lines stream immediately and bootstrap timeout releases echo', () => {
    const d = new ConsoleDemux('0abc', '#', () => {})
    assert.equal(feed(d, begin, 5), '')
    assert.equal(feed(d, 'x'.repeat(4000), 31), 'x'.repeat(4000))
    const partial = new ConsoleDemux('0abc', undefined, () => {})
    const prefix = STAGE1.slice(0, 10)
    assert.equal(feed(partial, prefix, 1), '')
    assert.equal(partial.finish().bytes.toString(), prefix)
})
