// Discover unconfigured I²C buses. No register reads or device-specific writes.
module.exports = {
    id: 'i2c-scanner', name: 'I²C Scanner', version: '1.5', preview: true,
    description: 'SCL/SDA-Paare und Geräteadressen auf ausgewählten GPIOs finden.',
    load(api) {
        const block = api.ui.block('I²C-Busse finden');
        block.root.classList.add('i2c-discovery');
        const hex = n => '0x' + n.toString(16).padStart(2, '0').toUpperCase();
        const choices = new Map(), ports = new Map();
        const toolbar = block.row();
        const defaults = toolbar.button('Alle verfügbaren GPIOs', () => { armed.checked = false; choices.clear(); refresh(); }, { raw: true });
        const clear = toolbar.button('Keine', () => {
            armed.checked = false;
            for (const pin of api.scanPins()) choices.set(pin.id, false);
            refresh();
        }, { raw: true });
        const summary = document.createElement('span');
        toolbar.el.append(summary);
        const grid = document.createElement('div');
        grid.className = 'discovery-pins';
        block.body.append(grid);
        const mode = block.row(), label = document.createElement('label');
        const bisect = document.createElement('input');
        bisect.type = 'checkbox';
        label.append(bisect, ' Adaptiv · GPIO-Rollen erkennen');
        mode.el.append(label);
        const safety = document.createElement('label'), armed = document.createElement('input');
        armed.type = 'checkbox';
        safety.append(armed, ' Alle gewählten Pins dürfen per Open Drain aktiv auf LOW gezogen werden.');
        mode.el.append(safety);
        armed.onchange = refresh;
        const hint = document.createElement('span');
        mode.el.append(hint);
        function describe() {
            if (!bisect.checked) {
                hint.textContent = 'Alle SDA-Pins parallel testen.';
            } else if (selected.length < 4 || selected.length > 20) {
                hint.textContent = 'Für die adaptive Rollensuche 4–20 GPIOs auswählen.';
            } else {
                hint.textContent = 'SCL und SDA gruppenweise testen, dann das funktionierende Paar und bis zu zwei EN/RST-Pins verifizieren.';
            }
            safety.hidden = !bisect.checked;
        }
        bisect.onchange = () => { armed.checked = false; refresh(); };
        block.text('Jeder Pin wird als SCL getestet. Gefundene Paare werden einzeln mit langsamerem GPIO-Takt geprüft (0x03–0x77).');
        block.text('Aktiver Open-Drain-Test mit Pull-ups. Orange markierte Pins nur einzeln auswählen. Signale können angeschlossene Schaltungen beeinflussen.');
        const actions = block.row();
        let running = null, signature = '', boxes = [], selected = [];
        const start = actions.button('Busse suchen', scan, { primary: true, raw: true });
        const stop = actions.button('Abbrechen', () => running?.abort(), { raw: true });
        const status = block.text('');
        status.setAttribute('role', 'status');
        const progress = block.progress();
        progress.el.hidden = true;
        const results = block.table(['SCL', 'SDA', 'Geräte · mögliche Typen']);
        const wrap = results.el.parentElement;
        wrap.hidden = true;
        function reason() {
            if (!api.controller?.transport.supports?.('I2C_DISCOVER')) return 'Aktuellen RAM-Stub mit I²C-Scanner laden.';
            if (bisect.checked && !api.controller.transport.supports('I2C_DISCOVER_GROUP')) return 'Aktuellen RAM-Stub mit Gruppen-Scan laden.';
            if (api.controller.fault || !api.controller.active) return 'Neu verbinden.';
            if (api.controller.readMode === 'adc') return 'Zuerst auf digitale GPIO-Messung umschalten.';
            return '';
        }
        function refresh() {
            if (running) return;
            const pins = api.scanPins();
            const next = JSON.stringify(pins);
            if (signature !== next) {
                armed.checked = false;
                signature = next;
                boxes = pins.map(pin => {
                    const label = document.createElement('label'), box = document.createElement('input');
                    box.type = 'checkbox';
                    box.onchange = () => { armed.checked = false; choices.set(pin.id, box.checked); refresh(); };
                    label.classList.toggle('reserved', !!pin.reserved);
                    const why = pin.owner || (!pin.available ? 'Kein Ausgang' : pin.reserved);
                    label.title = ['IO' + pin.id, pin.note, why].filter(Boolean).join(' · ');
                    label.append(box, 'IO' + pin.id + (pin.reserved ? ' !' : ''));
                    if (why) {
                        const note = document.createElement('small');
                        note.textContent = why;
                        label.append(note);
                    }
                    return { pin, label, box };
                });
                grid.replaceChildren(...boxes.map(item => item.label));
            }
            selected = [];
            for (const { pin, box } of boxes) {
                box.disabled = !pin.available;
                box.checked = pin.available && (choices.get(pin.id) ?? pin.selected);
                if (box.checked) selected.push(pin.id);
            }
            summary.textContent = `${selected.length} GPIOs · ${selected.length * Math.max(0, selected.length - 1)} SCL/SDA-Paare`;
            describe();
            const problem = reason();
            start.disabled = selected.length < 2 || !!problem ||
                (bisect.checked && (!armed.checked || selected.length < 4 || selected.length > 20));
            start.hidden = false;
            stop.hidden = true;
            armed.disabled = bisect.disabled = defaults.disabled = clear.disabled = false;
            if (problem || !status.textContent || status.dataset.hint) {
                status.textContent = problem;
                status.dataset.hint = '1';
            }
        }
        function show({ scl, sda, address }) {
            const key = scl + '/' + sda;
            if (!ports.has(key)) ports.set(key, { scl, sda, devices: document.createElement('div') });
            const line = document.createElement('div'), label = document.createElement('strong');
            label.textContent = hex(address);
            const hint = ESPIO.i2cAddressHints[address];
            line.append(label, hint ? ' · ' + hint : '');
            const devices = ports.get(key).devices;
            line.dataset.address = address;
            devices.insertBefore(line, [...devices.children].find(el => Number(el.dataset.address) > address) || null);
            results.set([...ports.values()].map(port => ['IO' + port.scl, 'IO' + port.sda, port.devices]));
            wrap.hidden = false;
        }
        async function scan() {
            if (running || start.disabled || reason()) return;
            const ids = selected.slice(), abort = running = new AbortController();
            const cancel = () => abort.abort();
            api.signal.addEventListener('abort', cancel, { once: true });
            try {
                await api.run(async () => {
                    for (const { box } of boxes) box.disabled = true;
                    armed.disabled = bisect.disabled = defaults.disabled = clear.disabled = start.hidden = true;
                    stop.hidden = progress.el.hidden = false;
                    ports.clear(); results.set([]); wrap.hidden = true;
                    progress.set(0, ids.length * 117);
                    delete status.dataset.hint;
                    status.textContent = 'GPIOs vorbereiten …';
                    if (bisect.checked) {
                        progress.el.removeAttribute('value');
                        const report = await api.scanI2C(ids, {
                            signal: abort.signal, adaptive: true,
                            onProgress({ phase, attempts, tests, remaining }) {
                                status.textContent = `${phase === 'verify' ? 'Rollen verifizieren' : 'Gruppen-Scan'} · ${attempts} Konfigurationen · ${tests} Adressversuche · ${remaining} noch nicht geprüfte Belegungen`;
                            }
                        });
                        report.found.forEach(show);
                        const roles = [report.scl == null ? '' : `SCL IO${report.scl}`, report.sda == null ? '' : `SDA IO${report.sda}`,
                            ...((report.enables || []).map(({ pin, activeHigh }) => `EN/RST IO${pin} aktiv ${activeHigh ? 'HIGH' : 'LOW'}`))].filter(Boolean);
                        const candidates = report.candidates?.map(({ sda, address }) => `IO${sda} @ ${hex(address)}`).join(', ');
                        status.textContent = [...roles, report.verified ? `${hex(report.referenceAddress)}: I²C erneut bestätigt` : '', report.ambiguity, candidates,
                            `${report.tests} Adressversuche · ${report.attempts} Gruppenkonfigurationen · ${report.inconclusive} unvollständige Gruppen`].filter(Boolean).join(' · ');
                        return;
                    }
                    const { found, skipped } = await api.scanI2C(ids, {
                        signal: abort.signal, onFound: show,
                        onPair(index, count, scl, sda, first, levels) {
                            progress.set((index - 1) * 117 + first - 3, count * 117);
                            const controls = levels ? levels.map(([id, high]) => `IO${id} ${high ? 'HIGH' : 'LOW'} · `).join('') : '';
                            status.textContent = `GPIO-Einzelprüfung ${index}/${count} · SCL IO${scl} · SDA IO${sda} · ${controls}${hex(first)}–${hex(Math.min(119, first + 7))}`;
                        },
                        onProgress(index, scl, first, total) {
                            progress.set(index * 117 + first - 3, total * 117);
                            status.textContent = `SCL IO${scl} · ${index + 1}/${total} · ${hex(first)}–${hex(Math.min(119, first + 7))}`;
                        }
                    });
                    status.textContent = `Busse: ${ports.size} · Bestätigte Adressen: ${found.length}` +
                        (skipped.length ? ` · GPIO-Scan unvollständig (LOW/Timeout): ${skipped.map(id => 'SCL IO' + id).join(', ')}` : '');
                });
            } catch (error) {
                status.textContent = error.name === 'AbortError' ? 'Abgebrochen. Bisherige Treffer bleiben sichtbar.' : 'Scan fehlgeschlagen.';
                throw error;
            } finally {
                api.signal.removeEventListener('abort', cancel);
                running = null;
                progress.el.hidden = true;
                refresh();
            }
        }
        api.ui.onRefresh(refresh);
        refresh();
    }
};
