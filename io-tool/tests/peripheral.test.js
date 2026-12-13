const test = require('node:test');
const assert = require('node:assert/strict');
const chips = require('../configs/chips.js');
const { GPIOController, DemoTransport } = require('../gpio.js');
const { SPIHost, PWMHost, RPCI2CHost } = require('../peripheral.js');
const { AcceleratedTransport, rpcEncode, rpcDecode } = require('../accelerated.js');
const ESPFlasher = require('../../flasher.js');
const protocol = require('../../stub/protocol.js');

async function fixture(chip) {
    const model = new DemoTransport(chip), controller = new GPIOController(model, chip), calls = [];
    const ids = chip.pins.filter(p => p.output && !p.reserved).slice(0, 5).map(p => p.id);
    await controller.initialize(ids);
    model.supports = () => true;
    model.peripheral = async (kind, operation, port, args = [], data = new Uint8Array()) => {
        calls.push({ kind, operation, port, args, data: data.slice() });
        const values = kind === 'I2C' ? [20, 20, 21, 21, chip.gpio.base + 0x200, chip.id === 'esp32c2' ? 16 : 32, 2, 0] : kind === 'SPI' ? [22, 23, 24, 25, chip.gpio.base + 0x200, 2, 64, 0] : [26, 8, 4, 19, 0x3ffff, 0, 0, 0];
        return { values, actual_hz: args[0] || 1000000, data: operation !== 2 || kind === 'PWM' ? new Uint8Array() : kind === 'SPI' ? data.map(b => b ^ 255) : Uint8Array.from({ length: args[2] }, (_, i) => i + 1) };
    };
    return { model, controller, ids, calls };
}
test('writable chips share I2C, SPI and PWM leases and restore inherited GPIO register fields', async () => {
    for (const chip of Object.values(chips).filter(chip => !chip.readOnlyGPIO)) {
        const { model, controller: c, ids, calls } = await fixture(chip);
        await c.configure(ids[0], 'output', 'none'); await c.setLevel(ids[0], 1);
        const before = new Map(model.registers);
        const i2c = new RPCI2CHost(c), spi = new SPIHost(c), pwm = new PWMHost(c);
        await i2c.open({ sda: ids[0], scl: ids[1], speed: 400000, pullups: true });
        for (const id of ids.slice(0, 2)) assert.equal((await model.read(chip.gpio.pinConfig + id * 4)) & 4, 4, `${chip.id} GPIO${id} open drain`);
        await assert.rejects(spi.open({ clk: ids[0], mosi: ids[2], miso: ids[3], cs: ids[4] }), /belegt/);
        assert.deepEqual([...await i2c.transfer(80, Uint8Array.of(0x12, 0x34), 2)], [1, 2]);
        await i2c.close();
        await spi.open({ clk: ids[0], mosi: ids[1], miso: ids[2], cs: ids[3], speed: 2000000, mode: 3, lsb: true });
        assert.deepEqual([...await spi.transfer(Uint8Array.of(0x9f, 0))], [0x60, 255]);
        const n = calls.length; await assert.rejects(spi.transfer(new Uint8Array(65)), /64/); assert.equal(calls.length, n);
        await spi.close();
        await pwm.open({ pin: ids[0], frequency: 1000, bits: 10, duty: 500 }); await pwm.duty(1000); await pwm.close();
        assert.equal(c.pinOwners.size, 0); assert.equal(c.peripheralSessions.size, 0);
        for (const [address, value] of before) assert.equal(model.registers.get(address), value, `${chip.id} ${address.toString(16)}`);
        await c.close();
    }
});
test('I2C uses the target FIFO limit and PWM protects a channel already in use', async () => {
    const { controller: c, ids, calls } = await fixture(chips.esp32c2), i2c = new RPCI2CHost(c);
    await i2c.open({ sda: ids[0], scl: ids[1] });
    let n = calls.length; await assert.rejects(i2c.transfer(80, new Uint8Array(15), 1), /16/); await assert.rejects(i2c.transfer(80, new Uint8Array(), 17), /16/); assert.equal(calls.length, n);
    await i2c.close();
    const a = new PWMHost(c), b = new PWMHost(c); await a.open({ pin: ids[0] });
    await assert.rejects(b.open({ pin: ids[1] }), /belegt/); await a.close(); await c.close();
});
test('typed peripheral packets preserve u32 arrays, serialize transfers and detect response correlation', async () => {
    const data = rpcEncode('peripheral_command', { operation: 2, port: 1, timeout_us: 100000, args: [0xffffffff, 0x12345678, 0x10000] }, 'SPIC', Uint8Array.of(1));
    assert.equal(data.length, 49); assert.deepEqual(rpcDecode(data, 'peripheral_command', 'SPIC').args.slice(0, 3), [0xffffffff, 0x12345678, 0x10000]);
    const device = new ESPFlasher({ logMessage() {}, logWarning() {}, logError() {} }), decoder = new device.slipLayer.constructor(); device.port = { writable: true };
    let wrong = false;
    device._writeFrame = async frame => { for (const raw of decoder.decode(frame)) { const q = rpcDecode(raw, 'peripheral_command', 'SPIC'); await device.processPacket(rpcEncode('peripheral_response', { operation: q.operation, port: wrong ? 2 : q.port, values: [0xffffffff] }, 'SPIR', q.data)); } };
    const t = new AcceleratedTransport(device); t.identity = { capabilities: 4, max_packet_length: 1024 };
    const r = await t.peripheral('SPI', 2, 1, [1], Uint8Array.of(12)); assert.equal(r.values[0], 0xffffffff); assert.deepEqual([...r.data], [12]);
    wrong = true; await assert.rejects(t.peripheral('SPI', 2, 1, [1], Uint8Array.of(12)), /correlation/); assert.equal(t.closed, true);
});
test('I2C argument errors show operation and configuration rather than NONE', async () => {
    const device = new ESPFlasher({ logMessage() {}, logWarning() {}, logError() {} }), decoder = new device.slipLayer.constructor(); device.port = { writable: true };
    let error = protocol.peripheralErrors.BAD_CLOCK;
    device._writeFrame = async frame => { for (const raw of decoder.decode(frame)) { const q = rpcDecode(raw, 'peripheral_command', 'I2CC'); await device.processPacket(rpcEncode('peripheral_response', { status: 3, error, operation: q.operation, port: q.port }, 'I2CR')); } };
    const t = new AcceleratedTransport(device); t.identity = { capabilities: 2, max_packet_length: 1024 };
    await assert.rejects(t.peripheral('I2C', 1, 0, [100000]), e => /BAD_CLOCK/.test(e.message) && /CONFIGURE, port 0, args 100000/.test(e.message) && !/NONE/.test(e.message));
    error = 0;
    await assert.rejects(t.peripheral('I2C', 1, 0, [100000]), e => /BAD_ARGUMENT/.test(e.message) && !/NONE/.test(e.message));
    assert.equal(t.closed, false);
});

test('parallel discovery covers every ordered pair and confirms individual ACKs across banks', async () => {
    const { I2CDiscovery } = require('../peripheral.js');
    const chip = chips.esp32p4, model = new DemoTransport(chip), c = new GPIOController(model, chip);
    const pins = [0, 1, 31, 32, 33, 48], calls = [];
    await c.initialize(pins);
    model.supports = () => true;
    const before = new Map();
    for (const id of pins) {
        const g = chip.gpio, bank = g.banks[id >>> 5];
        for (const reg of [bank.enable, bank.output, g.matrix + id * 4, g.pinConfig + id * 4, c.descriptor(id).mux]) {
            model.registers.set(reg, 0x85858585);
            before.set(reg, 0x85858585);
        }
    }
    const devices = [[0, 31, 0x3c], [0, 33, 0x3c], [0, 33, 0x77], [32, 0, 3]];
    model.peripheral = async (module, op, port, args) => {
        assert.equal(op, protocol.operations.I2C_DISCOVER);
        assert.equal(module, 'I2C');
        const [scl, lo, hi, first, count, slow] = args;
        const data = new Uint8Array(count * 8);
        const lanes = pins.filter(id => [lo, hi][id >>> 5] & (1 << (id & 31)));
        calls.push({ scl, lanes, first, count, slow });
        if (slow) assert.deepEqual([...c.pinOwners.keys()], [scl, ...lanes]);
        assert.ok(lo >= 0 && hi >= 0);
        assert.ok(!lanes.includes(scl));
        for (const [clock, sda, address] of [...devices, ...(lanes.length > 1 ? [[1, 0, 4]] : [])]) {
            if (clock === scl && lanes.includes(sda) && address >= first && address < first + count)
                data[8 * (address - first) + (sda >>> 3)] |= 1 << (sda & 7);
        }
        return { data, values: [lo, hi] };
    };
    const hits = [];
    const result = await new I2CDiscovery(c).scan(pins, { onFound: h => hits.push([h.scl, h.sda, h.address]) });
    assert.deepEqual(hits, devices);
    assert.deepEqual(result.found.map(h => [h.scl, h.sda, h.address]), devices);
    assert.equal(calls.filter(r => !r.slow).length, 15 * pins.length + devices.length + 1);
    assert.equal(calls.filter(r => r.slow && r.lanes.length === 1).length, 4 * 15);
    for (const pin of pins) {
        const batches = calls.filter(r => r.scl === pin && r.lanes.length > 1);
        assert.equal(batches.reduce((n, r) => n + r.count, 0), 117);
        for (const batch of batches) assert.deepEqual(batch.lanes, pins.filter(id => id !== pin));
    }
    assert.equal(c.pinOwners.size, 0);
    for (const [reg, value] of before) assert.equal(model.registers.get(reg) >>> 0, value);
    await c.close();
});

test('discovery rejects occupied pins and restores GPIO leases on abort or failure', async () => {
    const { I2CDiscovery } = require('../peripheral.js');
    const { model, controller: c, ids } = await fixture(chips.esp32c3);
    c.pinOwners.set(ids[1], 'SPI');
    await assert.rejects(new I2CDiscovery(c).scan(ids), /belegt/);
    assert.equal(c.pinOwners.get(ids[1]), 'SPI');
    c.pinOwners.clear();
    const abort = new AbortController();
    model.peripheral = async () => { abort.abort(); return {}; };
    await assert.rejects(new I2CDiscovery(c).scan(ids, { signal: abort.signal }), { name: 'AbortError' });
    model.peripheral = async () => { throw new Error('test failure'); };
    await assert.rejects(new I2CDiscovery(c).scan(ids), /test failure/);
    assert.equal(c.pinOwners.size, 0);
    assert.equal(c.peripheralSessions.size, 0);
    await c.close();
});

test('discovery handles a held clock without losing RPC synchronization', async () => {
    const { I2CDiscovery } = require('../peripheral.js');
    const device = new ESPFlasher({ logMessage() {}, logWarning() {}, logError() {} });
    const decoder = new device.slipLayer.constructor();
    device.port = { writable: true };
    device._writeFrame = async frame => {
        for (const raw of decoder.decode(frame)) {
            const q = rpcDecode(raw, 'peripheral_command', 'I2CC');
            const [clock, lo, hi] = q.args;
            const data = clock ? Uint8Array.of(0, 0, 0, 128, 1, 0, 0, 0) : new Uint8Array();
            const values = clock ? [lo, hi] : [0, 0];
            await device.processPacket(rpcEncode('peripheral_response', { operation: q.operation, port: 0, values }, 'I2CR', data));
        }
    };
    const t = new AcceleratedTransport(device);
    t.identity = { capabilities: 2 | (1 << protocol.capabilities.I2C_DISCOVER), max_packet_length: 1024 };
    const scanner = new I2CDiscovery({ transport: t });
    assert.equal(await scanner.probe(0, [-2147483648, 1], 3, 1), null);
    const data = await scanner.probe(1, [-2147483648, 1], 3, 1);
    assert.equal(data.getUint32(0, true), 0x80000000);
    assert.equal(data.getUint32(4, true), 1);
    assert.equal(t.closed, false);
});

test('broad scan uses only GPIO discovery and leaves an active I²C port untouched', async () => {
    const { I2CDiscovery } = require('../peripheral.js');
    const { controller: c, model, ids } = await fixture(chips.esp32s3);
    const existing = new RPCI2CHost(c);
    await existing.open({ scl: ids[0], sda: ids[1], port: 0, speed: 400000 });
    const peripheral = model.peripheral;
    const [scl, sda] = ids.slice(2);
    model.peripheral = async (module, op, port, [clock, lo, hi, first, count]) => {
        assert.equal(op, protocol.operations.I2C_DISCOVER);
        assert.ok(!ids.slice(0, 2).includes(clock));
        assert.equal(lo & ((1 << ids[0]) | (1 << ids[1])), 0);
        const data = new Uint8Array(count * 8);
        if (clock === scl && first <= 0x6A && first + count > 0x6A) data[(0x6A - first) * 8] = 1 << sda;
        return { data, values: [lo, hi] };
    };
    const result = await new I2CDiscovery(c).scan(ids.slice(2));
    assert.deepEqual(result.found, [{ scl, sda, address: 0x6A }]);
    assert.deepEqual([...c.peripheralSessions], [existing]);
    assert.ok(existing.ready);
    model.peripheral = peripheral;
    await existing.close();
    await c.close();
});

test('parallel GPIO discovery recovers missing addresses without touching unrelated pins during confirmation', async () => {
    const { I2CDiscovery } = require('../peripheral.js');
    const chip = chips.esp32s3, model = new DemoTransport(chip), c = new GPIOController(model, chip);
    const pins = [5, 6, 7, 8, 9];
    await c.initialize(pins);
    model.supports = () => true;
    let silent = false;
    model.peripheral = async (module, op, port, [scl, lo, hi, first, count, slow]) => {
        assert.equal(op, protocol.operations.I2C_DISCOVER);
        const data = new Uint8Array(count * 8);
        if (slow) assert.deepEqual([...c.pinOwners.keys()], [6, 5]);
        if (scl === 6 && (lo & 32) && !(silent && c.pinOwners.has(7))) {
            for (const address of slow ? [0x23, 0x5a, 0x6a] : [0x6a])
                if (address >= first && address < first + count) data[8 * (address - first)] = 32;
        }
        return { data, values: [lo, hi] };
    };
    const scanner = new I2CDiscovery(c);
    const addresses = async () => (await scanner.scan(pins)).found.map(h => h.address).sort((a,b) => a-b);
    assert.deepEqual(await addresses(), [0x23, 0x5a, 0x6a]);
    silent = true;
    assert.deepEqual(await addresses(), []);
    const cancel = new AbortController();
    silent = false;
    await assert.rejects(scanner.scan(pins, { signal: cancel.signal, onPair: () => cancel.abort() }), { name: 'AbortError' });
    assert.equal(c.pinOwners.size, 0);
    assert.equal(c.peripheralSessions.size, 0);
    await c.close();
});

test('bisect covers all states of any two control pins among five GPIOs and restores pins', async () => {
    const { I2CDiscovery } = require('../peripheral.js');
    const chip = chips.esp32s3, model = new DemoTransport(chip), c = new GPIOController(model, chip);
    const pins = [5, 6, 7, 8, 40];
    await c.initialize(pins);
    model.supports = () => true;
    const banks = chip.gpio.banks;
    await model.write(banks[0].output, 1 << 7, (1 << 7) | (1 << 8));
    await model.write(banks[1].output, 1 << 8, 1 << 8);
    const addresses = [...banks.flatMap(bank => [bank.output, bank.enable]), ...pins.map(id => chip.gpio.pinConfig + id * 4)];
    const readStates = () => Promise.all(addresses.map(addr => model.read(addr)));
    const original = await readStates();
    const pairs = new Map();
    model.peripheral = async (_, op, port, [scl, lo, hi, first, count, slow]) => {
        assert.equal(op, protocol.operations.I2C_DISCOVER);
        assert.equal(slow, 1);
        const sda = hi ? 63 - Math.clz32(hi) : 31 - Math.clz32(lo);
        assert.deepEqual([lo, hi], sda < 32 ? [1 << sda, 0] : [0, 1 << (sda - 32)]);
        const controls = pins.filter(id => id !== scl && id !== sda);
        assert.deepEqual([...c.pinOwners.keys()], [scl, sda, ...controls]);
        const output = await Promise.all(banks.map(bank => model.read(bank.output)));
        const levels = controls.map(id => {
            assert.ok((model.registers.get(chip.gpio.pinConfig + id * 4) || 0) & 4);
            return Number(!!(output[id >>> 5] & (1 << (id & 31))));
        });

        if (first === 3) {
            const key = `${scl}/${sda}`;
            if (!pairs.has(key)) pairs.set(key, []);
            pairs.get(key).push(levels);
        }
        const data = new Uint8Array(count * 8);
        if (scl === 6 && sda === 5 && levels[0] === 1 && levels[2] === 0 && first <= 0x3c && first + count > 0x3c)
            data[8 * (0x3c - first)] = lo;
        return { data, values: [lo, hi] };
    };
    const scanner = new I2CDiscovery(c);
    const result = await scanner.scan(pins, { bisect: true });
    assert.equal(pairs.size, 20);
    for (const scl of pins) for (const sda of pins) {
        if (scl === sda) continue;
        const levels = pairs.get(`${scl}/${sda}`);
        assert.equal(levels.length, 6);
        for (const [a, b] of [[0, 1], [0, 2], [1, 2]]) {
            assert.deepEqual(new Set(levels.map(row => `${row[a]}${row[b]}`)), new Set(['00', '01', '10', '11']));
        }
    }
    assert.deepEqual(result, { found: [{ scl: 6, sda: 5, address: 0x3c }], skipped: [] });
    assert.deepEqual(await readStates(), original);
    const cancel = new AbortController();
    await assert.rejects(scanner.scan(pins, { bisect: true, signal: cancel.signal, onPair: () => cancel.abort() }), { name: 'AbortError' });
    assert.deepEqual(await readStates(), original);
    assert.equal(c.pinOwners.size, 0);
    await c.close();
});

test('adaptive discovery resolves grouped clocks and two unordered control polarities', async () => {
    const { I2CDiscovery } = require('../peripheral.js');
    const chip = chips.esp32s3, model = new DemoTransport(chip), c = new GPIOController(model, chip);
    const pins = [5, 6, 7, 8, 9, 40], bank = chip.gpio.banks;
    await c.initialize(pins);
    try {
        model.supports = kind => ['I2C_DISCOVER', 'I2C_DISCOVER_GROUP'].includes(kind);
        const readOutputs = () => Promise.all(bank.map(b => model.read(b.output)));
        const original = await readOutputs();
        let addressesTried = 0, groupedClock = false;
        const scanned = new Set();
        model.peripheral = async (_, op, port, [cl, dl, dh, first, count, slow, ch]) => {
            assert.equal(op, protocol.operations.I2C_DISCOVER_GROUP);
            addressesTried += count;
            groupedClock ||= (cl & (cl - 1)) !== 0 || !!(cl && ch);
            const [lowBank, highBank] = await readOutputs();
            const enabled = !!(lowBank & (1 << 7)) && !(highBank & (1 << 8));
            const data = new Uint8Array(count * 8);
            for (let i = 0; i < count; ++i) {
                if (count > 1) scanned.add(first + i);
                if (first + i === 0x3c && enabled && (cl & (1 << 6)) && (dl & (1 << 5))) data[i * 8] = 1 << 5;
            }
            return { data, values: [dl, dh] };
        };
        const report = await new I2CDiscovery(c).discoverRoles(pins);
        assert.equal(report.ambiguity, '');
        assert.equal(report.verified, true);
        assert.deepEqual(report.found, [{ scl: 6, sda: 5, address: 0x3c }]);
        assert.deepEqual(report.enables.sort((a, b) => a.pin - b.pin), [{ pin: 7, activeHigh: true }, { pin: 40, activeHigh: false }]);
        assert.equal(report.tests, addressesTried);
        assert.ok(groupedClock);
        assert.equal(scanned.size, 117);
        assert.deepEqual(await readOutputs(), original);
        assert.equal(c.pinOwners.size, 0);
    } finally {
        await c.close();
    }
});
