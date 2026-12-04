// Install only in the isolated main process. Darwin PTYs do not implement
// IOSSIOSPEED; the fixture checks the speed_t argument at that ioctl boundary.
const { join } = require('node:path')
const { fstatSync, statSync } = require('node:fs')

module.exports = function usePtySpeedProbe (appPath, path, baudRate) {
    const driver = require(join(appPath, 'dist/coport-queued-read.node'))
    const probe = require('../../../dist/coport-m1/compiled/serial-speed-probe.node')
    const { openSerialPort, setBaudRate } = driver
    const identity = statSync(path).rdev
    const previous = process.env.COPORT_FIXTURE_SPEED
    process.env.COPORT_FIXTURE_SPEED = String(baudRate)
    driver.openSerialPort = options => options.path === path && options.baudRate === baudRate
        ? probe.openSerialPort(options) : openSerialPort(options)
    driver.setBaudRate = (fd, rate) => rate === baudRate && fstatSync(fd).rdev === identity
        ? probe.setBaudRate(fd, rate) : setBaudRate(fd, rate)
    return () => {
        Object.assign(driver, { openSerialPort, setBaudRate })
        if (previous === undefined) delete process.env.COPORT_FIXTURE_SPEED
        else process.env.COPORT_FIXTURE_SPEED = previous
    }
}
