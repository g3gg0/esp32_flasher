(function (root) {
    'use strict';
    const protocol = typeof module === 'object' && module.exports ? require('../stub/protocol.js') : root.ESPIO.rpcProtocol;
    const op = protocol.operations;
    const abort = signal => { if (signal?.aborted) throw new DOMException('Vorgang abgebrochen.', 'AbortError'); };
    // ESP32 GPIO-3.6: pull resistors on RTC pads use the RTC register even in digital mode.
    const routeMask = route => route.mask | route.pullUp | route.pullDown;
    // One GPIO lease and restoration path for all accelerated peripherals.
    class PeripheralHost {
        constructor(controller, kind) {
            this.controller = controller; this.transport = controller.transport; this.kind = kind;
            this.backend = this.transport;
            this.saved = new Map(); this.pinStates = new Map(); this.ready = false; this.rpcReady = false;
        }
        async remember(address, mask) {
            mask >>>= 0;
            const saved = this.saved.get(address) || { value: 0, mask: 0 }, fresh = (mask & ~saved.mask) >>> 0;
            if (fresh) { const old = await this.transport.read(address); saved.value = ((saved.value & ~fresh) | (old & fresh)) >>> 0; saved.mask = (saved.mask | mask) >>> 0; this.saved.set(address, saved); }
        }
        async set(address, value, mask) { await this.remember(address, mask); await this.transport.write(address, value, mask); }
        call(operation, args = [], data = new Uint8Array()) { return this.backend.peripheral(this.kind, operation, this.config.port, args, data); }
        open(config, signal) {
            const c = this.controller;
            return c.queue.run(async () => {
                abort(signal);
                if (!c.active || c.fault || c.scanning || this.ready || !this.backend.supports?.(this.kind) || typeof this.backend.peripheral !== 'function') throw new Error(`${this.kind}: beschleunigten Stub laden.`);
                this.config = { ...config }; this.config.port ??= this.kind === 'SPI' ? 1 : 0;
                const roles = this.kind === 'I2C' ? ['sda', 'scl'] : this.kind === 'SPI' ? ['clk', 'mosi', 'miso', 'cs'] : ['pin'];
                const used = new Set();
                for (const role of roles) {
                    const id = config[role], pin = c.chip.pins.find(p => p.id === id);
                    if (!Number.isInteger(id) || !c.pins.has(id) || !pin || pin.mux == null || (role !== 'miso' && !pin.output) || used.has(id) || c.pinOwners.has(id)) throw new Error(`${role.toUpperCase()}: GPIO nicht verfügbar oder bereits belegt.`);
                    used.add(id);
                }
                for (const session of c.peripheralSessions) if (session.kind === this.kind && session.config.port === this.config.port) throw new Error(`${this.kind}: Controller/Kanal bereits belegt.`);
                const info = await this.call(op.INFO); this.info = info.values;
                const v = this.info, g = c.chip.gpio;
                const routes = this.kind === 'I2C' ? { sda: { out: v[0], input: v[1] }, scl: { out: v[2], input: v[3] } }
                    : this.kind === 'SPI' ? { clk: { out: v[0] }, mosi: { out: v[1] }, miso: { input: v[2] }, cs: { out: v[3] } } : { pin: { out: v[0] } };
                try {
                    for (const id of used) { c.pinOwners.set(id, this.kind === 'I2C' ? 'I²C' : this.kind); this.pinStates.set(id, c.pins.get(id)); }
                    c.peripheralSessions.add(this);
                    // Capture every pad before mutation so partial setup is reversible.
                    for (const role of roles) {
                        const id = config[role], pin = c.descriptor(id), bank = g.banks[Math.floor(id / 32)], bit = 2 ** (id % 32);
                        for (const [address, mask] of [[bank.enable, bit], [bank.output, bit], [g.matrix + id * 4, g.matrixMask], [pin.mux, g.muxMask], [g.pinConfig + id * 4, g.pinConfigMask], ...pin.digitalRoute.map(o => [o.address, this.kind === 'I2C' ? routeMask(o) : o.mask])]) await this.remember(address, mask);
                        if (routes[role].input !== undefined) await this.remember(v[4] + routes[role].input * 4, 255);
                    }
                    // Disconnect pads while resetting/configuring the peripheral.
                    this.padsTouched = true;
                    for (const id of used) {
                        const bank = g.banks[Math.floor(id / 32)], bit = 2 ** (id % 32);
                        await this.transport.write(bank.enable, 0, bit); await this.transport.write(g.matrix + id * 4, g.matrixGPIO, g.matrixMask);
                    }
                    abort(signal); this.rpcReady = true;
                    const args = this.kind === 'I2C' ? [config.speed ?? 100000] : this.kind === 'SPI' ? [config.speed ?? 1000000, config.mode ?? 0, config.lsb ? 1 : 0] : this.kind === 'RMT' ? [config.resolution ?? 20000000, config.idle ?? 0] : [config.frequency ?? 1000, config.bits ?? 10, config.timer ?? 0, config.duty ?? 500];
                    this.actualHz = (await this.call(op.CONFIGURE, args)).actual_hz;
                    for (const role of roles) {
                        abort(signal);
                        const id = config[role], pin = c.descriptor(id), bank = g.banks[Math.floor(id / 32)], bit = 2 ** (id % 32), route = routes[role];
                        for (const o of pin.digitalRoute) {
                            if (this.kind === 'I2C') await this.set(o.address, config.pullups ? o.pullUp || 0 : 0, routeMask(o));
                            else await this.set(o.address, 0, o.mask);
                        }
                        await this.set(g.pinConfig + id * 4, this.kind === 'I2C' ? 4 : 0, g.pinConfigMask);
                        await this.set(pin.mux, g.muxGPIO | (this.kind === 'I2C' && config.pullups ? g.pullUp : 0), g.muxMask);
                        if (route.input !== undefined) await this.set(v[4] + route.input * 4, id | 128, 255);
                        await this.set(g.matrix + id * 4, route.out ?? g.matrixGPIO, g.matrixMask);
                        if (route.out !== undefined) await this.set(bank.enable, bit, bit);
                        c.pins.set(id, { ...c.pins.get(id), mode: this.kind.toLowerCase(), level: null, read: null, adcRaw: null });
                    }
                    this.ready = true;
                } catch (error) {
                    try { await this.closeUnqueued(); } catch (restore) { throw new AggregateError([error, restore], 'Initialisierung/Freigabe fehlgeschlagen; neu verbinden.'); }
                    throw error;
                }
            });
        }
        transaction(fn, signal) {
            return this.controller.queue.run(async () => { abort(signal); if (!this.ready || !this.controller.active || this.controller.fault) throw new Error('Port nicht aktiv.'); return fn(); });
        }
        close() { return this.controller.queue.run(() => this.closeUnqueued()); }
        async closeUnqueued() {
            const c = this.controller, g = c.chip.gpio, errors = [], attempt = async fn => { try { await fn(); } catch (e) { errors.push(e); } };
            if (this.rpcReady) { await attempt(() => this.call(op.RELEASE)); this.rpcReady = false; }
            for (const id of this.padsTouched ? this.pinStates.keys() : []) {
                await attempt(() => this.transport.write(g.banks[Math.floor(id / 32)].enableClear, 2 ** (id % 32)));
                await attempt(() => this.transport.write(g.matrix + id * 4, g.matrixGPIO, g.matrixMask));
            }
            const enables = new Set(g.banks.map(b => b.enable));
            for (const [address, s] of [...this.saved].reverse()) if (!enables.has(address)) await attempt(() => this.transport.write(address, s.value, s.mask));
            if (!errors.length) for (const [address, s] of this.saved) if (enables.has(address)) await attempt(() => this.transport.write(address, s.value, s.mask));
            for (const [id, state] of this.pinStates) {
                if (errors.length) { await attempt(() => this.transport.write(g.banks[Math.floor(id / 32)].enableClear, 2 ** (id % 32))); state.mode = 'unknown'; state.level = null; }
                state.read = null; state.adcRaw = null; state.lastRead = null; state.history.samples = [];
                c.pins.set(id, state); c.pinOwners.delete(id);
            }
            this.saved.clear(); this.pinStates.clear(); c.peripheralSessions.delete(this); this.ready = false; this.padsTouched = false;
            if (errors.length) { c.fault = true; c.running = false; clearTimeout(c.timer); throw new AggregateError(errors, 'GPIO-Freigabe fehlgeschlagen; neu verbinden.'); }
        }
        expectData(result, length) {
            if (result.data.length !== length) { this.transport.close(); throw new Error(`${this.kind}: ungültige Antwortlänge; neu verbinden.`); }
            return result.data;
        }
    }
    // GPIO discovery uses no I²C controller. Hold the queue across setup,
    // address batches, isolated confirmation probes and register restoration.
    class I2CDiscovery extends PeripheralHost {
        constructor(controller) { super(controller, 'I2C_DISCOVER'); }
        async prepare(ids, signal) {
            const c = this.controller, g = c.chip.gpio;
            if (!c.active || c.readOnly || c.scanning || c.fault || !this.transport.supports?.('I2C_DISCOVER'))
                throw new Error('Aktuellen RAM-Stub mit I²C-Scanner laden.');
            if (c.readMode === 'adc') throw new Error('Zuerst auf digitale GPIO-Messung umschalten.');
            if (ids.length < 2) throw new Error('Mindestens zwei GPIOs auswählen.');
            for (const id of ids) {
                if (!Number.isInteger(id) || id < 0 || id >= 64 || !c.pins.has(id) || !c.descriptor(id).output || c.pinOwners.has(id))
                    throw new Error(`IO${id} ist belegt oder kein Ausgang.`);
            }
            for (const id of ids) {
                c.pinOwners.set(id, 'I²C Scan');
                this.pinStates.set(id, c.pins.get(id));
            }
            c.peripheralSessions.add(this);
            // Snapshot every pad before closeUnqueued() may disconnect any of them.
            for (const id of ids) {
                abort(signal);
                const pin = c.descriptor(id), bank = g.banks[id >>> 5], bit = 1 << (id & 31);
                await this.remember(bank.enable, bit);
                await this.remember(bank.output, bit);
                await this.remember(g.matrix + id * 4, g.matrixMask);
                await this.remember(g.pinConfig + id * 4, g.pinConfigMask);
                await this.remember(pin.mux, g.muxMask);
                for (const route of pin.digitalRoute) await this.remember(route.address, routeMask(route));
            }
            this.padsTouched = true;
            for (const id of ids) {
                abort(signal);
                const pin = c.descriptor(id), bank = g.banks[id >>> 5], bit = 2 ** (id & 31);
                await this.transport.write(bank.enableClear, bit);
                await this.transport.write(g.matrix + id * 4, g.matrixGPIO, g.matrixMask);
                await this.transport.write(bank.set, bit);
                await this.transport.write(g.pinConfig + id * 4, 4, g.pinConfigMask);
                for (const route of pin.digitalRoute) await this.transport.write(route.address, route.pullUp || 0, routeMask(route));
                await this.transport.write(pin.mux, g.muxGPIO | (pin.pulls ? g.pullUp : 0), g.muxMask);
                await this.transport.write(bank.enableSet, bit);
            }
        }
        async probe(scl, masks, first, count, signal, slow = false) {
            abort(signal);
            const result = await this.transport.peripheral('I2C', op.I2C_DISCOVER, 0, [scl, masks[0] >>> 0, masks[1] >>> 0, first, count, Number(slow)]);
            abort(signal);
            if (!result.values[0] && !result.values[1]) {
                this.expectData(result, 0);
                return null;
            }
            const bytes = this.expectData(result, count * 8);
            return new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
        }
        async withPins(ids, signal, task) {
            try {
                abort(signal);
                await this.prepare(ids, signal);
                return await task();
            } finally {
                if (this.pinStates.size) await this.closeUnqueued();
            }
        }
        discoverRoles(pins, { signal, onProgress = () => {} } = {}) {
            const ids = [...new Set(pins)], n = ids.length;
            if (n < 4 || n > 20) throw new Error('Adaptive Rollensuche: 4–20 GPIOs auswählen.');
            if (!this.transport.supports?.('I2C_DISCOVER_GROUP')) throw new Error('Aktuellen RAM-Stub mit Gruppen-Scan laden.');
            return this.controller.queue.run(() => this.withPins(ids, signal, async () => {
                const banks = this.controller.chip.gpio.banks;
                const masks = indexes => {
                    const result = [0, 0];
                    for (const index of indexes) {
                        const id = ids[index];
                        result[id >>> 5] = (result[id >>> 5] | (1 << (id & 31))) >>> 0;
                    }
                    return result;
                };
                const set = async (low, high) => {
                    const clear = masks(low), release = masks(high);
                    for (let bank = 0; bank < banks.length; ++bank) {
                        abort(signal);
                        const mask = (clear[bank] | release[bank]) >>> 0;
                        if (mask) await this.transport.write(banks[bank].output, release[bank], mask);
                    }
                    await new Promise(resolve => setTimeout(resolve, 250));
                    abort(signal);
                };
                let tests = 0, attempts = 0, inconclusive = 0;
                const probe = async (clocks, data, first, count) => {
                    abort(signal);
                    const [cl, ch] = masks(clocks), [dl, dh] = masks(data);
                    tests += count;
                    try {
                        const r = await this.transport.peripheral('I2C', op.I2C_DISCOVER_GROUP, 0, [cl, dl, dh, first, count, 1, ch]);
                        abort(signal);
                        if (!r.values[0] && !r.values[1]) {
                            this.expectData(r, 0);
                            return null;
                        }
                        const bytes = this.expectData(r, count * 8);
                        return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
                    } catch (error) {
                        if (error.status !== protocol.status.TIMEOUT || !error.response) throw error;
                        return null;
                    }
                };
                const ack = (reply, offset, pin) => {
                    const id = ids[pin];
                    return !!(reply.getUint32(offset * 8 + (id >>> 5) * 4, true) & (1 << (id & 31)));
                };
                const verify = async (clock, data, address, repetitions = 2) => {
                    let previous;
                    for (let i = 0; i < repetitions; ++i) {
                        const reply = await probe(clock, [data], address, 1);
                        if (!reply) return null;
                        const hit = ack(reply, 0, data);
                        if (i && previous !== hit) return null;
                        previous = hit;
                    }
                    return previous;
                };
                const indexes = ids.map((_, i) => i);
                // Group labels: clock, data, LOW and HIGH. A byte stores both enable levels.
                let pending = [];
                for (const c of indexes) for (const d of indexes) {
                    if (c === d) continue;
                    const e = indexes.filter(i => i !== c && i !== d);
                    for (let a = 0; a < e.length; ++a) for (let b = a + 1; b < e.length; ++b)
                        for (let level = 0; level < 4; ++level) pending.push([c, d, e[a], e[b], level]);
                }
                const covers = (g, [c, d, a, b, l]) => g[c] === 0 && g[d] === 1 && g[a] === 2 + (l >> 1) && g[b] === 2 + (l & 1);
                let seed = 0x825a12c3;
                const random = max => {
                    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
                    return (seed >>> 0) % max;
                };
                while (pending.length) {
                    abort(signal);
                    // Sample candidate covers, each guaranteed to exercise at least one untried assignment.
                    const sample = Array.from({ length: Math.min(128, pending.length) }, (_, i) =>
                        pending[Math.floor(i * pending.length / Math.min(128, pending.length))]);
                    let best, score = -1;
                    for (let i = 0; i < 24; ++i) {
                        const [c, d, a, b, l] = sample[i % sample.length];
                        const group = indexes.map(() => random(4));
                        group[c] = 0; group[d] = 1; group[a] = 2 + (l >> 1); group[b] = 2 + (l & 1);
                        const coverage = sample.reduce((sum, hypothesis) => sum + Number(covers(group, hypothesis)), 0);
                        if (coverage > score) { best = group; score = coverage; }
                    }
                    // A miss marks coverage, not proof of elimination (e.g. held lines or unknown reset timing).
                    pending = pending.filter(h => !covers(best, h));
                    const [clock, data, low, high] = [0, 1, 2, 3].map(role => indexes.filter(i => best[i] === role));
                    ++attempts;
                    onProgress({ phase: 'search', attempts, tests, remaining: pending.length });
                    await set(low, [...clock, ...data, ...high]);
                    const hits = [];
                    for (let first = 3; first <= 0x77; first += 8) {
                        const count = Math.min(8, 0x78 - first), reply = await probe(clock, data, first, count);
                        if (!reply) { ++inconclusive; break; }
                        for (let i = 0; i < count; ++i) for (const pin of data)
                            if (ack(reply, i, pin)) hits.push({ address: first + i, pin });
                    }
                    const stable = [];
                    for (const { address, pin } of hits)
                        if (await verify(clock, pin, address) === true) stable.push({ address, pin });
                    if (!stable.length) continue;
                    onProgress({ phase: 'verify', attempts, tests, remaining: pending.length });
                    if (new Set(stable.map(hit => hit.pin)).size !== 1)
                        return { found: [], skipped: [], tests, attempts, inconclusive, candidates: stable.map(hit => ({ address: hit.address, sda: ids[hit.pin] })), ambiguity: 'Mehrere SDA-Pins antworten reproduzierbar.' };
                    const { pin, address } = stable[0], enables = [];
                    let clocks = clock.slice(), ambiguity = '';
                    while (clocks.length > 1) {
                        const middle = Math.ceil(clocks.length / 2), left = clocks.slice(0, middle), right = clocks.slice(middle);
                        const a = await verify(left, pin, address), b = await verify(right, pin, address);
                        if (a === true && b === false) clocks = left;
                        else if (a === false && b === true) clocks = right;
                        else { ambiguity = 'SCL nicht eindeutig isolierbar.'; break; }
                    }
                    const result = { found: [], skipped: [], tests, attempts, inconclusive, sda: ids[pin], referenceAddress: address,
                        addresses: stable.map(hit => hit.address), enables };
                    if (ambiguity || await verify(clocks, pin, address, 3) !== true)
                        return { ...result, tests, ambiguity: ambiguity || 'SCL konnte nicht erneut bestätigt werden.' };
                    const scl = ids[clocks[0]];
                    const active = new Set([...high, ...clock, ...data]);
                    const invert = async subset => {
                        await set(subset.filter(i => active.has(i)), subset.filter(i => !active.has(i)));
                        const changed = await verify(clocks, pin, address);
                        await set(subset.filter(i => !active.has(i)), subset.filter(i => active.has(i)));
                        return await verify(clocks, pin, address) === true ? changed : null;
                    };
                    let candidates = indexes.filter(i => i !== clocks[0] && i !== pin);
                    while (enables.length < 2 && candidates.length) {
                        const verdict = await invert(candidates);
                        if (verdict === true) break;
                        if (verdict === null) { ambiguity = 'EN/RST-Test nicht reproduzierbar.'; break; }
                        let subset = candidates;
                        while (subset.length > 1) {
                            const middle = Math.ceil(subset.length / 2), left = subset.slice(0, middle), right = subset.slice(middle);
                            const verdict = await invert(left);
                            if (verdict === null) { ambiguity = 'EN/RST-Test nicht reproduzierbar.'; break; }
                            subset = verdict ? right : left;
                        }
                        if (ambiguity || await invert(subset) !== false) { ambiguity ||= 'EN/RST nicht einzeln bestätigt.'; break; }
                        const id = subset[0];
                        enables.push({ pin: ids[id], activeHigh: active.has(id) });
                        candidates = candidates.filter(pin => pin !== id);
                    }
                    for (const enable of enables) {
                        if (await invert([ids.indexOf(enable.pin)]) !== false) ambiguity ||= 'EN/RST-Einzelprüfung fehlgeschlagen.';
                    }
                    const verified = await verify(clocks, pin, address, 3) === true;
                    if (!verified) ambiguity ||= 'Abschließende I²C-Prüfung fehlgeschlagen.';
                    if (enables.length < 2) ambiguity ||= 'Weniger als zwei erforderliche Steuerpins bestätigt.';
                    for (const addr of result.addresses)
                        if (verified && await verify(clocks, pin, addr) === true) result.found.push({ scl, sda: ids[pin], address: addr });
                    return { ...result, tests, scl, verified, ambiguity };
                }
                return { found: [], skipped: [], tests, attempts, inconclusive, ambiguity: 'Kein reproduzierbares ACK; Pinbelegung bleibt offen.' };
            }));
        }
        scan(pins, { signal, bisect = false, poweredBus, onProgress = () => {}, onPair = () => {}, onFound = () => {} } = {}) {
            const ids = [...new Set(pins)], pairs = new Map(), found = [], skipped = new Set();
            const bit = id => 1 << (id & 31);
            const sweep = async (scl, data, slow, progress) => {
                const lanes = [0, 0];
                for (const id of data) lanes[id >>> 5] |= bit(id);
                try {
                    for (let first = 3; first <= 0x77; first += 8) {
                        const count = Math.min(8, 0x78 - first);
                        progress(first);
                        let batch = await this.probe(scl, lanes, first, count, signal, slow);
                        if (!batch && slow) batch = await this.probe(scl, lanes, first, count, signal, true);
                        if (!batch) { skipped.add(scl); break; }
                        for (let n = 0; n < count; ++n) {
                            for (let bank = 0; bank < 2; ++bank) {
                                let ack = batch.getUint32(8 * n + 4 * bank, true) & lanes[bank];
                                while (ack) {
                                    const sda = bank * 32 + 31 - Math.clz32(ack);
                                    ack &= ~bit(sda);
                                    const key = scl + '/' + sda, address = first + n;
                                    // A lost confirmation must not discard the entire candidate bus.
                                    if (!pairs.has(key)) pairs.set(key, { scl, sda, confirmed: new Set() });
                                    const { confirmed } = pairs.get(key);
                                    if (confirmed.has(address)) continue;
                                    const single = [0, 0];
                                    single[bank] = bit(sda);
                                    const check = await this.probe(scl, single, address, 1, signal, slow);
                                    if (!check || !(check.getUint32(4 * bank, true) & bit(sda))) continue;
                                    confirmed.add(address);
                                    const hit = { scl, sda, address };
                                    found.push(hit);
                                    onFound(hit);
                                }
                            }
                        }
                    }
                } catch (error) {
                    if (error.status !== protocol.status.TIMEOUT || !error.response) throw error;
                    skipped.add(scl);
                }
            };
            return this.controller.queue.run(async () => {
                const settle = async () => {
                    abort(signal);
                    await new Promise(resolve => setTimeout(resolve, 250));
                    abort(signal);
                };
                const drive = (id, release) => {
                    abort(signal);
                    const bank = this.controller.chip.gpio.banks[id >>> 5];
                    return this.transport.write(release ? bank.set : bank.clear, bit(id) >>> 0);
                };
                if (bisect && ids.length > 2 && !poweredBus) {
                    // Equal levels use all LOW/HIGH. Distinct binary labels have
                    // a differing bit; testing it and its inverse covers both mixed levels.
                    const columns = 1 + Math.ceil(Math.log2(ids.length - 2));
                    const total = ids.length * (ids.length - 1) * 2 * columns;
                    const banks = this.controller.chip.gpio.banks;
                    let index = 0;
                    for (const scl of ids) for (const sda of ids) {
                        if (scl === sda) continue;
                        const controls = ids.filter(id => id !== scl && id !== sda), masks = [0, 0];
                        for (const id of controls) masks[id >>> 5] |= bit(id);
                        await this.withPins([scl, sda, ...controls], signal, async () => {
                            for (let state = 0; state < 2 * columns; ++state) {
                                const column = state % columns, invert = state >= columns, high = [0, 0];
                                const levels = controls.map((id, label) => {
                                    const release = Boolean(column && (label & (1 << (column - 1)))) !== invert;
                                    if (release) high[id >>> 5] |= bit(id);
                                    return [id, release];
                                });
                                for (let bank = 0; bank < masks.length; ++bank) {
                                    abort(signal);
                                    if (masks[bank]) await this.transport.write(banks[bank].output, high[bank] >>> 0, masks[bank] >>> 0);
                                }
                                await settle();
                                ++index;
                                await sweep(scl, [sda], true, first => onPair(index, total, scl, sda, first, levels));
                            }
                        });
                    }
                    return { found, skipped: [...skipped] };
                }
                await this.withPins(ids, signal, async () => {
                    for (const [index, scl] of ids.entries()) {
                        await sweep(scl, ids.filter(id => id !== scl), ids.length === 2, first => onProgress(index, scl, first, ids.length));
                    }
                });
                // Return unrelated pins (including any reset/enable lines) to their
                // original states before addressing a candidate bus on its own.
                // A board-defined bus can be completely silent until power and reset are sequenced.
                if (poweredBus) {
                    const { scl, sda, enable, reset } = poweredBus;
                    const required = [scl, sda, enable, reset];
                    if (new Set(required).size !== 4 || !required.every(id => ids.includes(id)))
                        throw new Error('Für die Busversorgung müssen alle vier GPIOs ausgewählt sein.');
                    const key = scl + '/' + sda;
                    if (!pairs.has(key)) pairs.set(key, { scl, sda, confirmed: new Set() });
                }
                let index = 0;
                for (const { scl, sda } of pairs.values()) {
                    await settle();
                    ++index;
                    const power = poweredBus?.scl === scl && poweredBus.sda === sda ? poweredBus : null;
                    const pins = power ? [scl, sda, power.reset, power.enable] : [scl, sda];
                    await this.withPins(pins, signal, async () => {
                        if (power) {
                            // Active-low reset, then active-low Vext. Both remain open drain.
                            await drive(power.reset, false);
                            await drive(power.enable, false);
                            await new Promise(resolve => setTimeout(resolve, 50));
                            await drive(power.reset, true);
                            await settle();
                        }
                        await sweep(scl, [sda], true, first => onPair(index, pairs.size, scl, sda, first));
                    });
                }
                return { found, skipped: [...skipped] };
            });
        }
    }

    class RPCI2CHost extends PeripheralHost {
        constructor(controller, { onTransaction = () => {} } = {}) { super(controller, 'I2C'); this.onTransaction = onTransaction; }
        transfer(address, data = new Uint8Array(), read = 0, signal) {
            return this.transaction(async () => {
                const fifo = this.info[5];
                if (!Number.isInteger(address) || address < 0 || address > 127 || !(data instanceof Uint8Array) || !Number.isInteger(read) || read < 0 || read > fifo || data.length + (data.length || !read ? 1 : 0) + (read ? 1 : 0) > fifo) throw new Error(`I²C: 7-Bit-Adresse; RX maximal ${fifo} Bytes, TX inklusive Adressbytes maximal ${fifo}.`);
                const entry = { address, write: Array.from(data), read: [], startedAt: this.controller.clock() };
                try { const r = await this.call(op.TRANSFER, [address, data.length, read], data); const result = this.expectData(r, read); entry.read = Array.from(result); return result; }
                catch (e) { entry.error = e.message; throw e; }
                finally { entry.finishedAt = this.controller.clock(); this.onTransaction(entry); }
            }, signal);
        }
        async scan({ signal, onFound = () => {}, onProgress = () => {}, onError = () => {} } = {}) {
            const found = [];
            for (let address = 3; address <= 0x77; ++address) {
                abort(signal);
                try { await this.transfer(address, new Uint8Array(), 0, signal); found.push(address); onFound(address); }
                catch (e) {
                    if (e.response?.status !== protocol.status.IO_ERROR || e.response.error !== protocol.peripheralErrors.NACK) throw e;
                    onError(address, e);
                }
                onProgress(address, found.length);
            }
            return found;
        }
    }
    class SPIHost extends PeripheralHost {
        constructor(controller) { super(controller, 'SPI'); }
        transfer(data, signal) { return this.transaction(async () => { if (!(data instanceof Uint8Array) || !data.length || data.length > 64) throw new Error('SPI: 1–64 Bytes pro CS-Transaktion.'); return this.expectData(await this.call(op.TRANSFER, [data.length], data), data.length); }, signal); }
    }
    class PWMHost extends PeripheralHost {
        constructor(controller) { super(controller, 'PWM'); }
        duty(value, signal) { return this.transaction(async () => { if (!Number.isInteger(value) || value < 0 || value > 1000) throw new Error('Tastgrad: 0–1000 ‰.'); const r = await this.call(op.TRANSFER, [value]); this.expectData(r, 0); this.config.duty = value; return r; }, signal); }
    }
    const api = { PeripheralHost, I2CDiscovery, RPCI2CHost, SPIHost, PWMHost };
    if (typeof module === 'object' && module.exports) module.exports = api; else Object.assign(root.ESPIO ||= {}, api);
})(globalThis);
