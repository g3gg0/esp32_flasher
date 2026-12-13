const test = require('node:test');
const assert = require('node:assert/strict');
const { registerScanOptions, encodeI2CRegister, scanI2CRegisters } = require('../i2c-registers.js');
test('register addresses preserve width and byte order, including non-byte and 64-bit widths', () => {
    assert.deepEqual([...encodeI2CRegister(0x123n, 12, 'BE')], [1, 0x23]);
    assert.deepEqual([...encodeI2CRegister(0x123n, 12, 'LE')], [0x23, 1]);
    assert.deepEqual([...encodeI2CRegister(0xfedcba9876543210n, 64, 'BE')], [254, 220, 186, 152, 118, 84, 50, 16]);
    assert.throws(() => encodeI2CRegister(256, 8, 'BE'));
    for (const options of [{ bits: 0 }, { endian: 'xx' }, { start: '-1' }, { end: '256' }, { start: '4', end: '3' }, { bits: 16, end: '4096' }, { readLength: 0 }]) assert.throws(() => registerScanOptions(options));
});
test('register scan uses one combined write/read per row and reports exact TX/RX', async () => {
    const calls = [], rows = [], host = { transfer: async (...args) => { calls.push(args); return Uint8Array.of(args[1][0], 0xaa); } };
    assert.equal(await scanI2CRegisters(host, 0x50, { bits: 16, endian: 'LE', start: '0x123', end: '0x125', readLength: 2 }, { onRow: r => rows.push(r) }), 3);
    assert.deepEqual(calls.map(c => [c[0], [...c[1]], c[2]]), [[80, [35, 1], 2], [80, [36, 1], 2], [80, [37, 1], 2]]);
    assert.equal(rows[2].register, 0x125n); assert.deepEqual([...rows[0].read], [35, 170]);
});
test('scan cancellation and link errors stop subsequent register accesses', async () => {
    const cancel = new AbortController(), rows = [];
    let calls = 0;
    const host = { transfer: async () => { calls++; cancel.abort(); return Uint8Array.of(1); } };
    await assert.rejects(scanI2CRegisters(host, 20, { end: '3' }, { signal: cancel.signal, onRow: r => rows.push(r) }), { name: 'AbortError' });
    assert.equal(calls, 1); assert.equal(rows.length, 1);
    const fail = new Error('NACK');
    await assert.rejects(scanI2CRegisters({ transfer: async () => { throw fail; } }, 20, { end: '3' }, { onRow: r => rows.push(r) }), fail);
    assert.equal(rows.at(-1).error, 'NACK');
});

test('register scan records NACK and device timeout then continues to later registers', async () => {
    const rows = [], visited = [];
    const host = { transfer: async (address, data) => {
        visited.push(data[0]);
        if (data[0] === 99 || data[0] === 100) throw Object.assign(new Error('device error'), { response: { status: data[0] === 99 ? 5 : 4 } });
        return Uint8Array.of(data[0]);
    } };
    assert.equal(await scanI2CRegisters(host, 0x18, { start: '97', end: '101' }, { onRow: row => rows.push(row) }), 5);
    assert.deepEqual(visited, [97, 98, 99, 100, 101]);
    assert.equal(rows.filter(row => row.error).length, 2);
    assert.deepEqual([...rows[4].read], [101]);
});

test('address scan skips only NACK and stops on timeout, bus or connection errors', async () => {
    const { RPCI2CHost } = require('../peripheral.js'), host = new RPCI2CHost({ transport: {} });
    const { status, peripheralErrors } = require('../../stub/protocol.js');
    const errors = [], progress = [];
    const nack = Object.assign(new Error('NACK'), { response: { status: status.IO_ERROR, error: peripheralErrors.NACK } });
    host.transfer = async address => { if (address !== 24) throw nack; };
    assert.deepEqual(await host.scan({ onError: a => errors.push(a), onProgress: a => progress.push(a) }), [24]);
    assert.equal(progress.length, 117); assert.equal(errors.length, 116); assert.equal(progress.at(-1), 119);
    for (const failure of [
        Object.assign(new Error('timeout'), { response: { status: status.TIMEOUT, error: peripheralErrors.TIMEOUT } }),
        Object.assign(new Error('bus error'), { response: { status: status.IO_ERROR, error: peripheralErrors.BUS } }),
        new Error('serial disconnected'),
    ]) {
        const visited = [];
        host.transfer = async address => { visited.push(address); throw address === 3 ? nack : failure; };
        await assert.rejects(host.scan(), error => error === failure);
        assert.deepEqual(visited, [3, 4]);
    }
});
test('register scan also uses the existing legacy P4 I2C backend', async () => {
    const chips = require('../configs/chips.js');
    const { GPIOController, DemoTransport } = require('../gpio.js');
    const { I2CHost } = require('../i2c.js');
    const c = new GPIOController(new DemoTransport(chips.esp32p4), chips.esp32p4);
    await c.initialize([7, 8]); const host = new I2CHost(c), rows = [];
    await host.open({ sda: 7, scl: 8, port: 0, speed: 100000, pullups: true });
    await scanI2CRegisters(host, 0x18, { bits: 8, start: '0', end: '2', readLength: 2 }, { onRow: row => rows.push(row) });
    assert.equal(rows.length, 3); assert.ok(rows.every(row => row.read.length === 2));
    await host.close(); assert.equal(c.pinOwners.size, 0); await c.close();
});

test('sensor profiles share address hints and require complete IDs, including vendor and revision masks', async () => {
    const { i2cSensorProfiles, i2cAddressHints, checkSensorId } = require('../i2c-registers.js');
    assert.ok(i2cSensorProfiles.length >= 28);
    for (const device of i2cSensorProfiles) {
        for (const address of device.addresses) assert.ok(i2cAddressHints[address].includes(device.name), device.name);
        const ids = new Map(device.checks);
        const read = async (reg, width) => {
            assert.ok(device.regs[reg]);
            const value = ids.get(reg);
            return width === 1 ? Uint8Array.of(value) : Uint8Array.of(value >> 8, value);
        };
        assert.ok((await checkSensorId(device, read)).startsWith(device.name));
        assert.equal(await checkSensorId(device, async () => new Uint8Array()), '');
        for (const [reg, value, mask = 0xFFFF] of device.checks) {
            ids.set(reg, value ^ (mask & -mask));
            assert.equal(await checkSensorId(device, read), '', device.name);
            ids.set(reg, value);
        }
    }
    const match = async (name, words) => checkSensorId(i2cSensorProfiles.find(d => d.name === name),
        async reg => Uint8Array.of(words[reg] >> 8, words[reg]));
    assert.match(await match('MCP9808', { 6: 0x54, 7: 0x0402 }), /MCP9808/);
    assert.match(await match('INA260', { 254: 0x5449, 255: 0x2271 }), /INA260/);
    assert.equal(await match('INA260', { 254: 0x5449, 255: 0x2260 }), '');
    assert.match(i2cAddressHints[0x40], /Si7021/);
    assert.match(i2cAddressHints[0x40], /HDC1080/);
    assert.match(i2cAddressHints[0x29], /VL53L0X/);
});
