(function (root) {
    'use strict';
    const $ = id => document.getElementById('rmt-' + id);
    const presets = {
        clock: Array.from({ length: 6 }, () => [1, 500, 0, 500]),
        duty: [250, 500, 750, 1000, 1250, 1500, 1750].map(t => [1, t, 0, 2000 - t]),
        bits: [0, 1, 0, 0, 1, 1, 0, 1].map(bit => bit ? [1, 700, 0, 550] : [1, 350, 0, 900])
    };
    const number = value => String(+value.toFixed(4));
    const duration = us => us >= 1000 ? number(us / 1000) + ' ms' : number(us) + ' µs';
    const keys = ['pin', 'port', 'resolution', 'idle'];

    root.ESPIO.createRMTPanel = function (ctx) {
        let host = null, actionId = 0, last = null, editor = null, showingLast = false, drawTimer;
        const drafts = new Map();
        function draft() {
            const key = ctx.chip().id + ':' + ctx.board().id;
            if (!drafts.has(key)) drafts.set(key, {
                pin: '', port: 0, resolution: 20000000, idle: 0, pause: 80,
                sequence: JSON.stringify(presets.clock), index: 0
            });
            return drafts.get(key);
        }
        const live = () => host?.ready && host.controller === ctx.controller();
        const supported = () => !!ctx.controller()?.transport.supports?.('RMT');
        const panel = document.createElement('div');
        panel.id = 'rmt-panel';
        panel.className = 'sd-panel';
        panel.hidden = true;
        panel.innerHTML = `
            <div class="rmt-row rmt-head">
                <h3>RMT</h3>
                <label>Ausgang <select id="rmt-pin"></select></label>
                <label>TX-Kanal <select id="rmt-port"></select></label>
                <button class="primary" id="rmt-apply">Aktivieren</button>
                <button id="rmt-release" hidden>Freigeben</button>
                <span id="rmt-state" class="chip-badge"></span>
            </div>
            <p id="rmt-note" class="sd-note"></p>
            <details id="rmt-advanced">
                <summary>Erweitert <span id="rmt-settings"></span></summary>
                <div class="bus-config">
                    <label>Auflösung Hz<input id="rmt-resolution" type="number" min="100000" max="80000000" required></label>
                    <label>Ruhepegel<select id="rmt-idle"><option value="0">LOW</option><option value="1">HIGH</option></select></label>
                    <label>Endpause µs<input id="rmt-pause" type="number" min="0" max="1000000" required></label>
                </div>
                <p class="sd-note">Für Änderungen an Kanal, Auflösung und Ruhepegel den Ausgang freigeben. Maximal 1024 beliebige Symbole oder 32768 aus zwei Typen. Bei langen Folgen mindestens 1 µs pro Symbol.</p>
            </details>
            <div class="rmt-row rmt-toolbar">
                <button id="rmt-edit">Entwurf</button>
                <button id="rmt-last" disabled>Zuletzt gesendet</button>
                <span id="rmt-metrics"></span>
            </div>
            <div id="rmt-plot">
                <canvas id="rmt-wave" role="img" aria-label="RMT-Zeitdiagramm der Sendedaten"></canvas>
                <div class="rmt-row" id="rmt-scroll" hidden>
                    <span id="rmt-window"></span>
                    <input type="range" min="0" value="0" id="rmt-offset" aria-label="Erstes sichtbares Symbol">
                </div>
            </div>
            <p id="rmt-error" class="sd-note error" role="alert"></p>
            <p id="rmt-history" class="sd-note" hidden>Sendedaten mit der konfigurierten Taktrate. Keine Messung am Pin.</p>
            <div id="rmt-editor">
                <div class="rmt-row rmt-presets">
                    <span>Beispiele</span>
                    <button data-example="clock">1 MHz</button>
                    <button data-example="duty">PWM</button>
                    <button data-example="bits">WS2812 · 8 Bit</button>
                </div>
                <div class="rmt-row" id="rmt-fields">
                    <label>Symbol <input id="rmt-index" type="number" min="1"></label>
                    <label><select id="rmt-a" aria-label="Pegel 1"><option value="1">HIGH</option><option value="0">LOW</option></select>
                        <input id="rmt-t" type="number" min="1" aria-label="Dauer 1 in ns"> ns</label>
                    <label><select id="rmt-b" aria-label="Pegel 2"><option value="1">HIGH</option><option value="0">LOW</option></select>
                        <input id="rmt-u" type="number" min="1" aria-label="Dauer 2 in ns"> ns</label>
                    <button id="rmt-add" title="Symbol duplizieren" aria-label="Symbol duplizieren">+</button>
                    <button id="rmt-remove" title="Symbol entfernen" aria-label="Symbol entfernen">−</button>
                    <button class="primary" id="rmt-send">Sequenz senden</button>
                </div>
                <details id="rmt-json">
                    <summary>JSON · [Pegel, ns, Pegel, ns]</summary>
                    <label class="rmt-sequence-field"><textarea id="rmt-sequence" rows="3" spellcheck="false" aria-label="Symbole"></textarea></label>
                </details>
            </div>
            <p id="rmt-result" class="sd-note" role="status"></p>`;
        document.getElementById('i2c-panel').after(panel);

        const visibleCount = () => Math.max(2, Math.floor(($('wave').clientWidth - 76) / 55));
        let hitAreas = [];
        function draw() {
            if (panel.hidden) return;
            const data = showingLast ? last : editor;
            $('plot').hidden = !data;
            $('metrics').textContent = '';
            if (!data) return;
            const { sequence, totalTicks, hz, repeat = 1 } = data;
            const us = totalTicks * repeat * 1e6 / hz;
            const pause = showingLast ? data.idleUs : draft().pause;
            $('metrics').textContent = (showingLast ? 'IO' + data.pin + ' · ' : '') +
                sequence.length + (repeat > 1 ? ' × ' + repeat : '') + ' Symbole · ' + duration(us) + ' + ' + pause + ' µs';
            const canvas = $('wave'), width = canvas.clientWidth, height = canvas.clientHeight;
            if (!width || !height) return;
            const scale = root.devicePixelRatio || 1;
            canvas.width = width * scale;
            canvas.height = height * scale;
            const c = canvas.getContext('2d');
            c.scale(scale, scale);
            const size = visibleCount();
            const offset = $('offset'), max = Math.max(0, sequence.length - size);
            $('scroll').hidden = !max;
            offset.max = max;
            const start = Number(offset.value), end = Math.min(start + size, sequence.length);
            $('window').textContent = (start + 1) + '–' + end + ' / ' + sequence.length;
            const ticks = w => (w & 32767) + ((w >>> 16) & 32767);
            let base = 0, span = 0;
            for (let i = 0; i < start; i++) base += ticks(sequence[i]);
            for (let i = start; i < end; i++) span += ticks(sequence[i]);
            const x = t => 37 + (width - 76) * t / span;
            c.font = '11px Consolas, monospace';
            c.fillStyle = '#9babb7';
            c.fillText('1', 13, 26);
            c.fillText('0', 13, 76);
            c.textAlign = 'center';
            const unit = 1e6 / hz, length = span * unit;
            const target = length / Math.max(1, Math.floor((width - 76) / 88));
            const power = 10 ** Math.floor(Math.log10(target));
            const step = [1, 2, 2.5, 5, 10].find(n => n * power >= target) * power;
            function mark(us) {
                const px = x(us / unit);
                c.fillStyle = '#ffffff20';
                c.fillRect(px, 12, 1, 73);
                c.fillStyle = '#9babb7';
                c.fillText(number(base * unit + us) + ' µs', px, 104, 72);
            }
            mark(0);
            for (let t = step; t < length && x(span) - x(t / unit) >= 76; t += step) mark(t);
            mark(length);
            hitAreas = [];
            c.fillStyle = '#ffffff22';
            for (const y of [22, 72]) c.fillRect(x(0), y, x(span) - x(0), 1);
            let t = 0;
            c.beginPath();
            for (let i = start; i < end; i++) {
                const w = sequence[i];
                hitAreas.push({ left: x(t), right: x(t + ticks(w)), index: i });
                if (!showingLast && i === draft().index) {
                    c.fillStyle = '#b5f38620';
                    c.fillRect(x(t), 10, x(t + ticks(w)) - x(t), 75);
                }
                for (const half of [w, w >>> 16]) {
                    const y = half & 32768 ? 22 : 72;
                    c.lineTo(x(t), y);
                    t += half & 32767;
                    c.lineTo(x(t), y);
                }
            }
            c.strokeStyle = '#b5f386';
            c.lineWidth = 2;
            c.stroke();
        }

        function update() {
            const ready = live(), blocked = ctx.blocked() || !supported() || ctx.controller()?.fault;
            $('state').textContent = ready ? 'AKTIV · IO' + host.config.pin + ' · TX ' + host.config.port : 'NICHT AKTIV';
            $('state').classList.toggle('ready', !!ready);
            $('note').textContent = supported() ? '' : 'Beschleunigten Stub mit RMT-Unterstützung laden.';
            for (const key of keys) $(key).disabled = blocked || ready;
            $('apply').hidden = !!ready;
            $('apply').disabled = blocked || draft().pin === '' || $('pin').value === '' || !$('resolution').validity.valid;
            $('release').hidden = !ready;
            $('release').disabled = blocked;
            $('send').disabled = blocked || !ready || !editor || !$('pause').validity.valid;
            $('last').disabled = !last;
        }
        const fields = ['a', 't', 'b', 'u'];
        function refresh() {
            const d = draft(), hz = live() ? host.actualHz : d.resolution;
            $('settings').textContent = number(hz / 1e6) + ' MHz · ' + (Number(d.idle) ? 'HIGH' : 'LOW') + ' · ' + d.pause + ' µs';
            $('error').textContent = '';
            editor = null;
            try {
                if (!$('resolution').validity.valid || !$('pause').validity.valid) throw new Error('Auflösung oder Endpause unter „Erweitert“ prüfen.');
                editor = root.ESPIO.parseRMTPulses(d.sequence, hz);
                const count = editor.pulses.length;
                d.index = Math.min(d.index, count - 1);
                $('index').max = count;
                $('index').value = d.index + 1;
                fields.forEach((key, i) => $(key).value = editor.pulses[d.index][i]);
                $('remove').disabled = count === 1;
                $('add').disabled = count >= 32768;
            } catch (error) {
                $('error').textContent = error.message;
            }
            $('fields').hidden = !editor;
            $('error').hidden = showingLast && $('resolution').validity.valid && $('pause').validity.valid;
            $('editor').hidden = showingLast;
            $('history').hidden = !showingLast;
            $('wave').style.cursor = showingLast ? 'default' : 'pointer';
            $('wave').title = showingLast ? '' : 'Symbol zum Bearbeiten anklicken';
            $('edit').setAttribute('aria-pressed', !showingLast);
            $('last').setAttribute('aria-pressed', showingLast);
            update();
            draw();
        }
        function view(history) {
            showingLast = history;
            $('offset').value = 0;
            refresh();
        }
        function observe(next) {
            next.onSent = data => {
                if (host !== next || !live()) return;
                last = data;
                $('last').disabled = false;
                if (panel.hidden || !showingLast || drawTimer) return;
                drawTimer = setTimeout(() => { drawTimer = null; draw(); }, 100);
            };
            host = next;
        }
        function render(selected) {
            const opening = panel.hidden && selected === 'rmt';
            panel.hidden = selected !== 'rmt';
            const d = draft();
            $('pin').replaceChildren(new Option('GPIO wählen …', ''));
            for (const id of ctx.pins().slice().sort((a, b) => a - b)) $('pin').add(ctx.gpioOption(id));
            const count = ctx.chip().id === 'esp32' ? 8 : ['esp32s2', 'esp32s3', 'esp32p4'].includes(ctx.chip().id) ? 4 : 2;
            $('port').replaceChildren();
            for (let i = 0; i < count; i++) $('port').add(new Option('TX ' + i, i));
            if (d.port >= count) d.port = 0;
            for (const key of [...keys, 'pause', 'sequence']) $(key).value = d[key];
            if (opening && last) { showingLast = true; $('offset').value = 0; }
            refresh();
        }
        function setPulses(pulses, index) {
            draft().index = Math.min(index, pulses.length - 1);
            draft().sequence = $('sequence').value = JSON.stringify(pulses);
            refresh();
            reveal(draft().index);
        }
        function reveal(index) {
            const width = visibleCount();
            const start = Number($('offset').value);
            if (index < start || index >= start + width) {
                $('offset').value = index;
                draw();
            }
        }
        for (const key of [...keys, 'pause']) $(key).addEventListener('change', () => {
            draft()[key] = $(key).value === '' ? '' : Number($(key).value);
            refresh();
        });
        $('edit').onclick = () => view(false);
        $('last').onclick = () => view(true);
        $('offset').oninput = draw;
        $('wave').onclick = event => {
            if (showingLast || !editor) return;
            const hit = hitAreas.find(area => event.offsetX >= area.left && event.offsetX < area.right);
            if (hit) { draft().index = hit.index; refresh(); }
        };
        new ResizeObserver(draw).observe($('wave'));
        $('sequence').oninput = () => {
            draft().sequence = $('sequence').value;
            refresh();
        };
        for (const button of panel.querySelectorAll('[data-example]')) {
            button.onclick = () => setPulses(presets[button.dataset.example], 0);
        }
        $('index').onchange = () => {
            const index = Math.max(0, Math.min(editor.pulses.length - 1, Math.floor(Number($('index').value)) - 1));
            draft().index = index;
            refresh();
            reveal(index);
        };
        for (const key of fields) $(key).onchange = () => {
            const pulse = fields.map(id => Number($(id).value));
            try {
                root.ESPIO.parseRMTPulses(JSON.stringify([pulse]), editor.hz);
                editor.pulses[draft().index] = pulse;
                setPulses(editor.pulses, draft().index);
            } catch (error) {
                refresh();
                $('error').textContent = error.message;
            }
        };
        $('add').onclick = () => {
            const index = draft().index;
            editor.pulses.splice(index, 0, editor.pulses[index].slice());
            setPulses(editor.pulses, index + 1);
        };
        $('remove').onclick = () => {
            editor.pulses.splice(draft().index, 1);
            setPulses(editor.pulses, draft().index);
        };

        async function action(task) {
            if (ctx.blocked() || !supported()) return;
            const token = ++actionId, d = draft();
            ctx.setOperation(true);
            try {
                if (task === 'release') {
                    await host.close();
                    host = null;
                    $('result').textContent = 'Freigegeben.';
                } else if (task === 'apply') {
                    const next = new root.ESPIO.RMTHost(ctx.controller());
                    await next.open({ pin: d.pin, port: d.port, resolution: d.resolution, idle: d.idle });
                    if (token !== actionId) return;
                    observe(next);
                    $('result').textContent = '';
                } else {
                    $('result').textContent = 'Sequenz hochladen und senden …';
                    const result = await host.send(editor.sequence, { idleUs: d.pause });
                    if (token !== actionId) return;
                    const [count, refills, elapsed] = result.values;
                    $('result').textContent = `Gesendet · ${count} Symbole · ${refills} Nachfüllungen · ${elapsed} µs`;
                }
            } catch (error) {
                if (token === actionId) { $('result').textContent = error.message; ctx.log('RMT:', error.message); }
            } finally {
                if (token === actionId) { ctx.setOperation(false); refresh(); }
            }
        }
        for (const task of ['apply', 'release', 'send']) $(task).onclick = () => action(task);
        // Reuse the panel's TX channel and GPIO restore path for LED extensions.
        async function selectOutput(pin, signal) {
            signal.throwIfAborted();
            const controller = ctx.controller();
            if (!supported() || controller.fault) throw new Error('Beschleunigten Stub mit RMT-Unterstützung laden.');
            const previous = live() ? host : null;
            if (previous?.config.pin === pin && previous.config.resolution === 20000000 && !previous.config.idle) return previous;
            const config = { pin, port: previous?.config.port ?? draft().port, resolution: 20000000, idle: 0 };
            const token = ++actionId;
            try {
                await previous?.close();
                signal.throwIfAborted();
                if (token !== actionId) throw new DOMException('RMT reset', 'AbortError');
                const next = new root.ESPIO.RMTHost(controller);
                await next.open(config, signal);
                if (token !== actionId || signal.aborted) {
                    if (controller.active && next.ready) await next.close();
                    throw new DOMException('RMT reset', 'AbortError');
                }
                observe(next);
                Object.assign(draft(), config);
                for (const key of Object.keys(config)) $(key).value = String(config[key]);
                $('result').textContent = '';
                refresh();
                return host;
            } catch (error) {
                if (token === actionId) $('result').textContent = error.message;
                throw error;
            }
        }
        return {
            render, update, selectOutput,
            host: () => live() ? host : null,
            reset() {
                ++actionId;
                host = last = null;
                showingLast = false;
                $('result').textContent = '';
                $('offset').value = 0;
            },
            role: id => live() && host.config.pin === id ? 'RMT TX' : ''
        };
    };
})(globalThis);
