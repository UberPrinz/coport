// Install in the isolated main process only. All calls outside the named PTY
// and baud rate continue to use the packaged driver.
const { join } = require('node:path')

module.exports = function usePtySpeedProbe (appPath, path, baudRate) {
    const driver = require(join(appPath, 'dist/coport-queued-read.node'))
    const probe = require('../../../dist/coport-m1/compiled/serial-speed-probe.node')
    const open = driver.openSerialPort
    driver.openSerialPort = options => options.path === path && options.baudRate === baudRate
        ? probe.openSerialPort(options) : open(options)
    return () => { driver.openSerialPort = open }
}
