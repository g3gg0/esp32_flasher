(function () {
    'use strict';
    const { chips, boardConfigs, GPIOController, RegisterTransport, DemoTransport, adcProfiles, SDHost, sdProfiles, sdCommands, sdRoles } = ESPIO;
    const $ = id => document.getElementById(id);
    const t = text => ESPIO.i18n.t(text);
    const NS = 'http://www.w3.org/2000/svg';
    const hex = value => `0x${(value >>> 0).toString(16).padStart(8, '0')}`;
    const labels = { observe: 'BEOBACHTEN', input: 'INPUT', output: 'OUTPUT', unknown: 'FEHLER', sd: 'SD', i2c: 'I²C', spi: 'SPI', pwm: 'PWM', rmt: 'RMT' };
    const functions = [
        { id: 'flash', name: 'FLASH', blocks: ['spi_mem', 'spi'] },
        { id: 'fuses', name: 'FUSES', blocks: ['efuse'] },
        { id: 'i2c', name: 'I²C', blocks: ['i2c'] },
        { id: 'spi', name: 'SPI', blocks: ['spi'] },
        { id: 'sd', name: 'SD', blocks: ['sdmmc', 'spi'] },
        { id: 'rmt', name: 'RMT', blocks: ['rmt'] },
        { id: 'pwm', name: 'PWM / LEDC', blocks: ['ledc'] },
        { id: 'adc', name: 'ADC', blocks: ['apb_saradc', 'saradc', 'lp_adc', 'sens'] },
        { id: 'uart', name: 'UART', blocks: ['uart'] },
        { id: 'i2s', name: 'I²S', blocks: ['i2s'] }
    ];
    let chip = chips.esp32c3, board = boardConfigs.boards.find(item => item.chip === chip.id), selectedPin = 0;
    let flasher = null, transport = null, controller = null;
    ESPIO.setPacketLogging = enabled => {
        if (!flasher) throw new Error('No active serial connection.');
        flasher.setPacketLogging(enabled);
    };
    let session = 'offline', busy = false, operation = false, disconnecting = false;
    // Port of the live session, and the lost device we wait for to reappear: { vid, pid, port, state }.
    let activePort = null, reconnect = null;
    let gpioFeedbackPending = false;
    let planned = null, peripheral = 'gpio', layout = [], mapHeight = 560;
    let catalog = null, catalogRequest = 0, boardRequest = 0, renderedFrame = 0;
    let sampleTimes = [], lastPoll = null, lastUI = 0, lastPerfClear = 0, logs = [];
    let lastFrame = 0;
    let scanAbort = null, scanResults = [], scanMetadata = null;
    let sdHost = null, sdAbort = null, sdLog = [], sdCardResult = null;
    let sdDownloadActive = false, sdLastLogUI = 0;
    const sdDrafts = new Map();
    function sdDraft() {
        const key = `${chip.id}:${board.id}`;
        if (!sdDrafts.has(key)) sdDrafts.set(key, { pins: Object.fromEntries(sdRoles.map(role => [role, null])), width: 1, clockHz: 400000 });
        return sdDrafts.get(key);
    }
    function sdRole(id) { return Object.entries(sdHost?.ready ? sdHost.config.pins : sdDraft().pins).find(([, pin]) => pin === id)?.[0]; }
    const isAnalog = () => controller?.readMode === 'adc';
    const accelerated = () => transport instanceof ESPIO.AcceleratedTransport;
    const rpcModuleReason = module => !accelerated() ? 'Beschleunigten Stub laden.' : !transport.supports(module) ? `${module} RPC is not available in this stub. Load a current build for this chip.` : '';
    const adcChannel = id => adcProfiles[chip.id]?.channels[id];
    const i2cPanel = ESPIO.createI2CPanel({ controller: () => controller, chip: () => chip, board: () => board, pins: exposedPins,
        session: () => session, blocked: () => busy || operation || !accelerated(), backendReason: () => rpcModuleReason('I2C'), gpioOption, log,
        setOperation: value => { operation = value; updateControls(); }, update: updateControls });

    const peripheralPanels = ESPIO.createPeripheralPanels({ controller: () => controller, chip: () => chip, board: () => board, pins: exposedPins, gpioOption, log, blocked: () => busy || operation || !accelerated(), setOperation: value => { operation = value; updateControls(); } });

    const rmtPanel = ESPIO.createRMTPanel({ controller: () => controller, chip: () => chip, board: () => board, pins: exposedPins, gpioOption, log, blocked: () => busy || operation || !accelerated(), setOperation: value => { operation = value; updateControls(); } });

    const flashPanel = ESPIO.createFlashPanel({ controller: () => controller, chip: () => chip, blocked: () => busy || operation || !accelerated(), setOperation: value => { operation = value; updateControls(); }, log });

    const fusesPanel = ESPIO.createFusesPanel({ controller: () => controller, chip: () => chip, blocked: () => busy || operation || !accelerated(), setOperation: value => { operation = value; updateControls(); }, log });

    const extensionPanel = ESPIO.createExtensionPanel({ controller: () => controller, chip: () => chip, board: () => board, pins: exposedPins, session: () => session, gpioOption, log,
        blocked: () => busy || operation || !accelerated(), setOperation: value => { operation = value; updateControls(); },
        busy: () => busy || operation, rmtPanel, scanDefaults: () => scanTargets(true),
        hosts: { i2c: () => i2cPanel.host(), spi: () => peripheralPanels.host('spi'), pwm: () => peripheralPanels.host('pwm'), rmt: () => rmtPanel.host() } });

    function gpioOption(id) {
        const pin = chip.pins.find(pin => pin.id === id);
        const reason = pinReason(id), note = board.notes?.[id];
        const option = new Option(`IO${id}`, String(id));
        // Separate text nodes let the locale switch translate the board note
        // independently, while keeping the pin number and separator unchanged.
        if (note) option.append(' – ', document.createTextNode(note));
        if (reason || !pin.output) option.append(' · ', document.createTextNode(reason ? 'reserviert' : 'Input'));
        option.title = [`IO${id}`, note, reason || (!pin.output ? 'nur Input' : '')].filter(Boolean).join(' · ');
        option.disabled = !pin.output || pin.mux == null;
        return option;
    }
    function peripheralRole(id) { return controller?.pinOwners.get(id)?.startsWith('I²C') ? i2cPanel.role(id) : rmtPanel.role(id) || peripheralPanels.role(id) || sdRole(id) || i2cPanel.role(id); }

    const traceStart = performance.now();
    function trace(step, details) {
        const time = `+${(performance.now() - traceStart).toFixed(0)}ms`;
        if (details === undefined) console.info('[ESPIO]', time, step);
        else console.info('[ESPIO]', time, step, details);
    }
    function deviceState(device) {
        if (!device) return null;
        return { chip: device.current_chip, synced: device.synced, stubLoaded: device.stubLoaded,         baud: device.initialBaudRate,
            skipBootloaderReset: device.skipBootloaderReset, isEspressifUsbJtag: device.isEspressifUsbJtag, maxBaudRate: device.maxBaudRate,
            portInfo: device.port?.getInfo?.(), ramBlockSize: device.ramBlockSize, ramCommandTimeout: device.ramCommandTimeout,
            security: device.securityInfo && { chipId: device.securityInfo.chip_id_hex, flags: device.securityInfo.flags_hex, eco: device.securityInfo.eco_version_hex } };
    }
    function log(...parts) {
        const message = parts.map(part => typeof part === 'string' ? part : JSON.stringify(part)).join(' ');
        console.log('[ESPIO log]', message);
        logs.push(`${new Date().toLocaleTimeString(globalThis.ESPIO?.i18n?.locale)}  ${message}`);
        if (logs.length > 250) logs.shift();
        $('log').textContent = logs.join('\n');
        $('log-count').textContent = String(logs.length);
    }
    function status(message, kind = session === 'demo' ? 'demo' : '') {
        $('status').textContent = message; $('status').className = kind;
    }
    function svg(tag, attributes, parent, content) {
        const node = document.createElementNS(NS, tag);
        for (const [key, value] of Object.entries(attributes || {})) node.setAttribute(key, value);
        if (content !== undefined) node.textContent = content;
        if (parent) parent.append(node);
        return node;
    }
    const maskedPhotoCache = new Map();
    function maskedPhoto(config) {
        const { crop } = config;
        const tolerance = config.maskBackgroundTolerance ?? 3;
        const key = `${config.image}:${crop.x},${crop.y},${crop.width},${crop.height}:${tolerance}`;
        if (!maskedPhotoCache.has(key)) maskedPhotoCache.set(key, new Promise((resolve, reject) => {
            const source = new Image();
            source.onload = () => {
                try {
                    const canvas = document.createElement('canvas');
                    canvas.width = crop.width; canvas.height = crop.height;
                    const context = canvas.getContext('2d', { willReadFrequently: true });
                    context.drawImage(source, -crop.x, -crop.y);
                    const pixels = context.getImageData(0, 0, crop.width, crop.height);
                    ESPIO.maskBackgroundPixels(pixels, tolerance);
                    context.putImageData(pixels, 0, 0);
                    resolve(canvas.toDataURL('image/png'));
                } catch (error) { reject(error); }
            };
            source.onerror = () => reject(new Error(`Board image unavailable: ${config.image}`));
            source.src = config.image;
        }));
        return maskedPhotoCache.get(key);
    }
    function photo(target, config, x, y, width, height) {
        const crop = config.crop;
        const nested = svg('svg', { x, y, width, height, viewBox: `${crop.x} ${crop.y} ${crop.width} ${crop.height}`, preserveAspectRatio: 'none', overflow: 'hidden' }, target);
        // Explicit source dimensions prevent implicit SVG image scaling.
        const picture = svg('image', { href: config.image, x: 0, y: 0, width: config.imageSize.width, height: config.imageSize.height,
            visibility: config.maskBackground ? 'hidden' : 'visible' }, nested);
        if (config.maskBackground) maskedPhoto(config).then(url => {
            if (!picture.isConnected) return;
            picture.setAttribute('href', url);
            picture.setAttribute('x', crop.x);
            picture.setAttribute('y', crop.y);
            picture.setAttribute('width', crop.width);
            picture.setAttribute('height', crop.height);
            picture.setAttribute('visibility', 'visible');
        }).catch(() => picture.setAttribute('visibility', 'visible')); // Keep the source image if canvas reading is unavailable.
    }
    function availableBoards() { return [...boardConfigs.boards.filter(item => item.chip === chip.id), boardConfigs.raw(chip)]; }
    function pinReason(id) {
        return chip.pins.find(pin => pin.id === id)?.reserved || '';
    }
    function exposedPins() { return [...new Set([...board.pins.map(pin => pin.gpio), ...(board.back?.pins || []).map(pin => pin.gpio), ...(board.extra || [])].filter(id => id !== null))]; }
    function supported(fn) { if (['flash','fuses'].includes(fn.id)) return !chip.readOnlyGPIO; return chip.peripherals.some(block => fn.blocks.includes(block.id)); }

    let devicesKey = '';
    function renderDevices() {
        $('preview-chip').value = chip.id;
        $('preview-chip').disabled = session !== 'offline' || busy;
        $('chip-badge').textContent = `${chip.name} · ${session === 'offline' ? 'Vorschau' : session === 'demo' ? 'Simulation' : 'RAM-Stub'}`;
        const key = `${chip.id}:${board.id}:${ESPIO.i18n.locale}`;
        if (devicesKey === key) {
            for (const button of $('board-cards').children) button.disabled = busy || operation;
            return;
        }
        devicesKey = key;
        $('board-cards').replaceChildren();
        for (const config of availableBoards()) {
            const button = document.createElement('button');
            button.className = 'board-card' + (board.id === config.id ? ' selected' : '');
            button.dataset.board = config.id; button.setAttribute('aria-pressed', String(board.id === config.id));
            button.disabled = busy || operation;
            const thumb = document.createElement('span'); thumb.className = 'board-thumb';
            if (config.image) {
                const drawing = svg('svg', { viewBox: '0 0 64 72', 'aria-hidden': 'true' }, thumb);
                const ratio = config.crop.width / config.crop.height;
                const height = Math.min(66, 58 / ratio), width = height * ratio;
                photo(drawing, config, (64 - width) / 2, (72 - height) / 2, width, height);
            } else {
                const icon = document.createElement('span'); icon.className = 'raw-icon'; icon.textContent = 'IC'; thumb.append(icon);
            }
            const title = document.createElement('span');
            const strong = document.createElement('strong'); strong.textContent = config.name;
            const small = document.createElement('small'); small.textContent = config.subtitle;
            title.append(strong, small); button.append(thumb, title);
            button.addEventListener('click', () => chooseBoard(config));
            $('board-cards').append(button);
        }
        $('board-description').textContent = board.description;
        $('board-source').href = board.source;
        const diagram = $('board-diagram');
        diagram.hidden = !board.diagram;
        if (board.diagram) {
            $('board-diagram-image').src = board.diagram;
            $('board-diagram-image').alt = `${board.name} Pinout-Diagramm mit vollständiger Pin-Tabelle`;
            $('board-diagram-credit').textContent = `${board.name} · ${board.attribution}`;
        }
        $('board-source').textContent = `${t(board.attribution)} ↗`;
        $('pin-count').textContent = `${exposedPins().length} GPIOs`;
    }

    function renderMap() {
        const drawing = $('board-svg'); drawing.replaceChildren();
        $('quick-controls').replaceChildren(); layout = [];
        const placements = [];
        let bx, by, bw, bh, bottom;
        if (board.image) {
            bw = board.displayWidth ?? 300;
            bx = (1000 - bw) / 2;
            bottom = 45;
            for (const [index, view] of [board, ...(board.back ? [board.back] : [])].entries()) {
                if (index) bottom += 65;
                bh = bw * view.crop.height / view.crop.width;
                placements.push({ view, by: bottom, bh, label: board.back ? index ? 'RÜCKSEITE' : 'VORDERSEITE' : '' });
                bottom += bh;
            }
            mapHeight = bottom + (board.extra ? 65 + Math.ceil(board.extra.length / 2) * 34 : 55);
        } else {
            bw = 260; bx = 370; by = 45;
            const rows = Math.ceil(board.pins.length / 2);
            bh = Math.max(360, rows * 34 + 30); mapHeight = bh + 90;
            svg('rect', { x: bx, y: by, width: bw, height: bh, rx: 14, fill: '#182127', stroke: '#44535f', 'stroke-width': 2 }, drawing);
            svg('rect', { x: bx + 30, y: by + bh / 2 - 60, width: bw - 60, height: 120, rx: 7, fill: '#0c1217', stroke: '#354451' }, drawing);
            svg('text', { x: 500, y: by + bh / 2 - 7, 'text-anchor': 'middle', fill: '#b6c6d2', 'font-size': 20, 'font-family': 'Consolas, monospace' }, drawing, chip.name);
            svg('text', { x: 500, y: by + bh / 2 + 18, 'text-anchor': 'middle', fill: '#718494', 'font-size': 11 }, drawing, 'LOGISCHE GPIO-ANSICHT');
        }
        const pinLayouts = [];
        for (const placement of placements.length ? placements : [{ view: board, by, bh }]) {
            const { view } = placement;
            const points = view.pins.map(pad => ({
                pad,
                x: view.image ? bx + (pad.x - view.crop.x) / view.crop.width * bw : bx + pad.x / 100 * bw,
                y: view.image ? placement.by + (pad.y - view.crop.y) / view.crop.height * placement.bh : by + 28 + pad.y / 12 * 34
            }));
            for (const point of points) point.traceY = connectorTraceY(point.pad, point.x, point.y, points, bx, bw);
            for (const side of ['left', 'right']) {
                let previous = -Infinity;
                for (const point of points.filter(point => point.pad.gpio !== null && point.pad.side === side).sort((a, b) => a.traceY - b.traceY)) {
                    point.traceY = Math.max(point.traceY, previous + 18);
                    previous = point.traceY;
                }
            }
            pinLayouts.push({ placement, points });
        }
        const lowestPin = Math.max(0, ...pinLayouts.flatMap(({ points }) => points
            .filter(point => Number.isFinite(point.traceY)).map(point => point.traceY)));
        const lowestExtra = board.extra?.length
            ? (board.image ? bottom : by + bh) + 34 + 22 + (Math.ceil(board.extra.length / 2) - 1) * 34
            : 0;
        mapHeight = Math.max(mapHeight, lowestPin + 30, lowestExtra + 30);
        drawing.setAttribute('viewBox', `0 0 1000 ${mapHeight}`);
        $('pinmap').style.aspectRatio = `1000 / ${mapHeight}`;
        for (const placement of placements) {
            const { view, label } = placement;
            if (label) svg('text', { x: 500, y: placement.by - 14, fill: '#8e9ba8', 'text-anchor': 'middle', 'font-size': 13 }, drawing, label);
            photo(drawing, view, bx, placement.by, bw, placement.bh);
        }
        for (const { placement, points } of pinLayouts) {
            for (const { pad, x, y, traceY } of points) {
                addPin(drawing, pad, x, y, traceY);
            }
        }
        if (board.extra) {
            const startY = (board.image ? bottom : by + bh) + 34;
            svg('text', { x: 500, y: startY - 8, fill: '#8e9ba8', 'text-anchor': 'middle', 'font-size': 11 }, drawing, board.extraLabel || 'ZUSATZPADS · SCHEMATISCH');
            board.extra.forEach((id, index) => {
                const side = index % 2 === 0 ? 'left' : 'right';
                const y = startY + 22 + Math.floor(index / 2) * 34;
                addPin(drawing, { gpio: id, label: String(id), side }, side === 'left' ? 405 : 595, y, y);
            });
        }
        updateMapState();
    }
    function connectorTraceY(pad, x, y, points, bx, bw) {
        if (!pad.gpio && pad.gpio !== 0) return y;
        const left = pad.side === 'left';
        const depth = left ? x - bx : bx + bw - x;
        const offset = Math.min(24, Math.max(0, depth - 32) * .15);
        if (offset < 1) return y;
        const edge = left ? 309 : 691;
        const end = left ? x - 14 : x + 14;
        const clearance = direction => {
            const traceY = y + direction * offset;
            return Math.min(...points.filter(other => other.pad !== pad && other.pad.gpio !== null && other.pad.side === pad.side &&
                (left ? other.x < x : other.x > x) && (left ? other.x > edge : other.x < edge))
                .map(other => Math.abs(traceY + (y - traceY) * (other.x - edge) / (end - edge) - other.y)), 100);
        };
        const preferred = left ? 1 : -1;
        const direction = clearance(-preferred) > clearance(preferred) ? -preferred : preferred;
        return y + direction * offset;
    }
    function addPin(drawing, pad, x, y, traceY) {
        const left = pad.side === 'left', edge = left ? 309 : 691;
        if (pad.gpio === null) {
            svg('path', { class: 'pin-connector', d: `M${edge} ${traceY} L${left ? x - 9 : x + 9} ${y}` }, drawing);
            const g = svg('g', { class: 'power-pad' }, drawing);
            svg('circle', { cx: x, cy: y, r: 6 }, g);
            svg('text', { x: left ? edge - 5 : edge + 5, y: traceY + 4, 'text-anchor': left ? 'end' : 'start' }, g, pad.label);
            return;
        }
        const id = pad.gpio;
        svg('path', { class: 'pin-connector', d: `M${edge} ${traceY} L${left ? x - 14 : x + 14} ${y}` }, drawing);
        const g = svg('g', { class: 'pin-hit', tabindex: 0, role: 'button', 'aria-label': `GPIO ${id}`, 'data-pin': id }, drawing);
        svg('title', {}, g, [`GPIO${id}`, board.notes?.[id], pinReason(id)].filter(Boolean).join(' · '));
        // Large transparent hit area remains comfortable even on dense headers.
        svg('circle', { cx: x, cy: y, r: 15, style: 'fill:transparent;stroke:none' }, g);
        svg('circle', { cx: x, cy: y, r: 8 }, g);
        svg('text', { x: left ? edge - 5 : edge + 5, y: traceY + 4, 'text-anchor': left ? 'end' : 'start' }, g, `IO${id}`);
        g.addEventListener('click', () => selectPin(id));
        g.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectPin(id); } });
        const toggle = document.createElement('button'); toggle.className = 'quick-toggle'; toggle.hidden = true;
        toggle.style.left = left ? '0.7%' : '96%'; toggle.style.top = `${traceY / mapHeight * 100}%`;
        toggle.setAttribute('aria-label', `GPIO ${id} Ausgang umschalten`);
        toggle.addEventListener('click', () => { const state = controller?.pins.get(id); if (state) changeLevel(id, state.level ? 0 : 1); });
        $('quick-controls').append(toggle);
        layout.push({ id, x: left ? 45 : 750, y: traceY - 12, width: 205, height: 24, g, toggle });
    }
    function updateMapState() {
        for (const pin of layout) {
            const state = controller?.pins.get(pin.id);
            pin.g.classList.toggle('selected', selectedPin === pin.id);
            pin.g.classList.toggle('high', state?.read != null && state.read >= .5);
            pin.g.classList.toggle('reserved-pin', !!pinReason(pin.id));
            const title = pin.g.querySelector('title');
            const titleText = [`GPIO${pin.id}`, board.notes?.[pin.id], pinReason(pin.id)].filter(Boolean).map(t).join(' · ');
            if (title.textContent !== titleText) title.textContent = titleText;
            const role = peripheralRole(pin.id);
            pin.g.classList.toggle('sd-pin', !!sdRole(pin.id)); pin.g.classList.toggle('i2c-pin', !!i2cPanel.role(pin.id));
            const label = pin.g.querySelector('text'), labelText = `IO${pin.id}${role ? ` · ${role.toUpperCase()}` : ''}`;
            if (label && label.textContent !== labelText) label.textContent = labelText;
            const pressed = String(selectedPin === pin.id);
            if (pin.g.getAttribute('aria-pressed') !== pressed) pin.g.setAttribute('aria-pressed', pressed);
            pin.toggle.hidden = state?.mode !== 'output'; pin.toggle.disabled = controlsLocked() || !controller?.running || controller?.pinOwners.has(pin.id);
            const levelText = state?.level ? '1' : '0';
            if (pin.toggle.textContent !== levelText) pin.toggle.textContent = levelText;
        }
    }
    function renderFunctions() {
        const select = $('pin-function'); select.replaceChildren();
        const pin = chip.pins.find(item => item.id === selectedPin);
        if (controller?.pins.get(selectedPin)?.mode === 'observe') { const option = new Option('Unverändert · nur beobachten', 'observe'); option.disabled = true; select.add(option); }
        for (const [id, name] of [['input', 'GPIO · Input'], ['output', 'GPIO · Output']]) {
            const option = new Option(name, id); option.disabled = id === 'output' && !pin?.output; select.add(option);
        }
        for (const fn of functions) {
            const implemented = fn.id === 'adc' && !!adcProfiles[chip.id], sd = fn.id === 'sd', i2c = fn.id === 'i2c' && !!ESPIO.i2cProfiles[chip.id];
            const option = new Option(`${fn.name} · ${i2c ? 'im I²C-Block konfigurieren' : sd ? 'im SD-Block konfigurieren' : implemented ? 'über Messquelle' : supported(fn) ? 'geplant' : 'nicht verfügbar'}`, fn.id);
            option.disabled = !supported(fn) || implemented || sd || i2c; select.add(option);
        }
    }
    function selectPin(id) { selectedPin = id; planned = null; sampleTimes = []; renderFunctions(); updateInspector(); updateMapState(); updateScanControls(); }
    function updateInspector() {
        const pin = chip.pins.find(item => item.id === selectedPin);
        if (!pin) return;
        const state = controller?.pins.get(selectedPin), reason = pinReason(selectedPin), owner = controller?.pinOwners.get(selectedPin);
        $('pin-name').textContent = `GPIO ${selectedPin}`;
        $('pin-subtitle').textContent = owner ? `${owner}-Port · ${peripheralRole(selectedPin)?.toUpperCase() || ''}` : reason ? 'Reserviert · Änderung nur explizit, auf eigenes Risiko' : pin.output ? 'Digitaler Ein- / Ausgang' : 'Nur digitaler Eingang';
        $('pin-state').textContent = state ? labels[state.mode] : reason ? 'RESERVIERT' : 'VORSCHAU';
        const stale = !controller?.running || state?.read == null || performance.now() - (state?.lastRead || 0) > Math.max(250, (state?.samplePeriod || Number($('interval').value)) * 4);
        $('read-label').textContent = isAnalog() ? 'ADC · ROHWERT / 4095' : 'GELESEN';
        $('read-level').textContent = isAnalog() && !adcChannel(selectedPin) ? 'kein ADC' : stale ? '—' : isAnalog() ? String(state.adcRaw) : state.read ? '1 / HIGH' : '0 / LOW';
        $('drive-level').textContent = state?.mode === 'output' ? state.level ? '1 / HIGH' : '0 / LOW' : '—';
        $('pin-function').value = planned || (state?.mode === 'output' ? 'output' : state?.mode === 'observe' ? 'observe' : 'input');
        $('pin-pull').value = state?.pull || 'none';
        $('pin-drive').value = state?.driveStrength == null ? '' : String(state.driveStrength);
        $('pin-note').textContent = [reason, pin.strap ? 'Strapping-Pin: Pegel wird beim Reset ausgewertet.' : '', board.notes?.[selectedPin] || '', !pin.pulls ? 'Keine internen Pull-Widerstände.' : '', adcChannel(selectedPin) ? `ADC${adcChannel(selectedPin).unit}, Kanal ${adcChannel(selectedPin).channel}.` : isAnalog() ? 'Kein unterstützter ADC-Kanal; keine Analogmessung.' : ''].filter(Boolean).map(t).join(' ');
        const disabled = !accelerated() || controlsLocked() || !!owner || !controller || !controller.running;
        $('pin-function').disabled = disabled;
        $('pin-pull').disabled = disabled || !pin.pulls || !!planned;
        $('pin-drive').disabled = disabled || !pin.output || !!planned;
        $('planned-function').hidden = !planned;
        if (planned) $('planned-function').textContent = `${functions.find(fn => fn.id === planned)?.name}: vorbereitet, noch ohne Steuerung. Die aktuelle GPIO-Konfiguration bleibt aktiv.`;
        $('output-controls').hidden = state?.mode !== 'output';
        for (const [id, level] of [['set-low', 0], ['set-high', 1]]) {
            $(id).disabled = disabled || state?.mode !== 'output';
            $(id).classList.toggle('active', state?.mode === 'output' && state.level === level);
        }
        $('inspector-help').textContent = owner ? `${owner} steuert diesen Pin. Zum Umkonfigurieren zuerst den Port freigeben.` : reason && state?.mode === 'observe' ? 'Reservierter Pin: wird nur gelesen und beim Scan aller GPIOs übersprungen. Eine explizite Änderung kann Flash/USB/Konsole stören.' : !controller ? 'Zum Steuern mit Hardware verbinden oder die Demo starten.' : controller.scanning ? 'Usage-Scan läuft. Die vorherige Konfiguration wird anschließend wiederhergestellt.' : !controller.running ? 'Messung angehalten. Fortsetzen, um Pins zu bedienen.' : isAnalog() ? 'Grün: ADC-Rohwert. Rot: Output-Sollwert 0/1 als Skalenenden, keine kalibrierte Spannung.' : 'Änderungen werden sofort angewendet. Grün liest immer den tatsächlichen digitalen Pinpegel zurück.';
        const bank = chip.gpio.banks[Math.floor(selectedPin / 32)];
        const input = chip.gpio.inputOverrides?.[selectedPin]?.address ?? bank.input;
        const registers = [['IO MUX', pin.mux], ['MATRIX OUT', chip.gpio.matrix == null ? null : chip.gpio.matrix + selectedPin * 4],
            ['GPIO PIN', selectedPin === 16 && chip.id === 'esp8266' ? 0x60000790 : chip.gpio.pinConfig + selectedPin * 4],
            ['INPUT BANK', input], ['OUT SET', chip.readOnlyGPIO ? null : bank.set], ['OUT CLEAR', chip.readOnlyGPIO ? null : bank.clear]];
        const registerKey = JSON.stringify(registers), registerList = $('pin-registers');
        if (registerList.dataset.registerKey !== registerKey) {
            registerList.dataset.registerKey = registerKey;
            registerList.replaceChildren();
            for (const [name, value] of registers) {
                const dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = name; dd.textContent = value == null ? '—' : hex(value); registerList.append(dt, dd);
            }
        }
    }
    function availablePeripheralFunctions() {
        const all=[...(ESPIO.ldo4Profiles[chip.id]?[{id:'ldo4',name:'LDO4',blocks:['pmu']}]:[]),...functions];
        const modules={ldo4:'REGISTERS',flash:'FLASH',fuses:'FUSES',i2c:'I2C',spi:'SPI',sd:'SDMMC',rmt:'RMT',pwm:'PWM'};
        return all.filter(fn=>accelerated()&&!!modules[fn.id]&&transport.supports(modules[fn.id])&&(fn.id!=='sd'||!!sdProfiles[chip.id]));
    }
    let peripheralButtonsKey='';
    function renderPeripheralButtons() {
        const available=availablePeripheralFunctions(),selectionChanged=peripheral!=='gpio'&&!available.some(fn=>fn.id===peripheral);
        if(selectionChanged)peripheral='gpio';
        const key=[chip.id,available.map(fn=>fn.id).join(','),peripheral,busy,operation].join(':');
        if(key===peripheralButtonsKey)return false;
        peripheralButtonsKey=key;
        $('peripherals').replaceChildren();
        for (const fn of available) {
            const button = document.createElement('button'); button.textContent = fn.name; button.dataset.peripheral = fn.id;
            button.className = fn.id === peripheral ? 'active' : ''; button.disabled = busy || operation;
            const small = document.createElement('small'); small.textContent = 'AKTIV'; button.append(small);
            button.addEventListener('click', () => {
                peripheral = ['sd', 'i2c', 'spi', 'pwm', 'rmt', 'ldo4', 'flash', 'fuses'].includes(fn.id) && peripheral === fn.id ? 'gpio' : fn.id;
                $('register-block').value = fn.id === 'gpio' ? 'gpio' : chip.peripherals.find(block => fn.blocks.includes(block.id))?.id || '*';
                $('peripheral-description').textContent = fn.id === 'i2c' && ESPIO.i2cProfiles[chip.id] ? 'I²C-Port: SDA/SCL zuordnen, Adressen scannen und Bytes übertragen.' : fn.id === 'sd' ? 'SD-Port: Pins zuordnen und die Karte über den nativen Host identifizieren.' : fn.id === 'gpio' ? 'GPIO Input / Output: Registerzugriffe aktiv.' : fn.id === 'adc' && adcProfiles[chip.id] ? 'ADC verfügbar: Messquelle im Live-Pinout auf ADC umschalten. 12-Bit-Rohwerte, sequenziell, ohne Spannungskalibrierung.' : `${fn.name} ist als Erweiterung vorgesehen. Der Registerkatalog ist verfügbar; es werden keine Peripherieregister geschrieben.`;
                if (['i2c', 'spi', 'pwm', 'rmt', 'flash', 'fuses'].includes(fn.id)) $('peripheral-description').textContent = fn.name + ': beschleunigter RPC im RAM-Stub.';
                if (fn.id === 'ldo4') $('peripheral-description').textContent = ESPIO.ldo4Profiles[chip.id].description;
                renderPeripherals(); renderCatalog();
            });
            $('peripherals').append(button);
        }
        return selectionChanged;
    }
    function renderPeripherals() {
        renderPeripheralButtons();
        $('catalog-count').textContent = `${chip.peripherals.length} Registerblöcke`;
        const previous = $('register-block').value;
        $('register-block').replaceChildren(new Option('Alle Registerblöcke', '*'));
        for (const block of chip.peripherals) $('register-block').add(new Option(`${block.name} (${block.registerCount})`, block.id));
        $('register-block').value = chip.peripherals.some(block => block.id === previous) ? previous : 'gpio';
        renderSD();
        updateLDO4Controls();
        i2cPanel.render(peripheral === 'i2c'); peripheralPanels.render(peripheral); rmtPanel.render(peripheral); flashPanel.render(peripheral); fusesPanel.render(peripheral);
    }
    async function loadCatalog() {
        const request = ++catalogRequest;
        if (catalog?.chip === chip.id) return renderCatalog();
        $('register-list').textContent = 'Registerkatalog wird geladen …';
        try {
            const response = await fetch(`configs/registers/${chip.id}.json`);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            if (request !== catalogRequest) return;
            catalog = data; renderCatalog();
        } catch (error) {
            if (request !== catalogRequest) return;
            $('register-list').textContent = `Registerkatalog nicht geladen (${error.message}). Bei file:// bitte über localhost öffnen; siehe README.`;
        }
    }
    function renderCatalog() {
        if (!$('catalog-details').open) return;
        if (catalog?.chip !== chip.id) { loadCatalog(); return; }
        const filter = $('register-filter').value.trim().toUpperCase();
        const selectedBlock = $('register-block').value;
        const rows = catalog.blocks.flatMap(block => {
            if (!filter && selectedBlock !== '*' && block.id !== selectedBlock) return [];
            return block.registers.filter(reg => !filter || reg.name.includes(filter)).map(reg => ({ ...reg, block: block.id, source: block.source }));
        });
        const table = document.createElement('table'); table.className = 'register-table';
        const head = table.createTHead().insertRow();
        for (const label of ['Register', 'Adresse / Ausdruck']) { const th = document.createElement('th'); th.textContent = label; head.append(th); }
        for (const reg of rows.slice(0, 250)) {
            const row = table.insertRow(), name = row.insertCell(), value = row.insertCell();
            const link = document.createElement('a'); link.href = reg.source; link.target = '_blank'; link.rel = 'noreferrer'; link.textContent = reg.name + (reg.parameters === undefined ? '' : `(${reg.parameters})`); name.append(link);
            value.textContent = reg.address === undefined ? reg.expression : hex(reg.address);
        }
        const count = document.createElement('p'); count.className = 'muted'; count.textContent = `${rows.length} Register${rows.length > 250 ? ' · erste 250 angezeigt; Suche verfeinern' : ''}. Symbolische Ausdrücke werden nur dokumentiert.`;
        $('register-list').replaceChildren(count, table);
    }

    function updateControls() {
        if (gpioFeedbackPending) return;
        $('load-accelerated').hidden = session !== 'hardware';
        $('load-accelerated').disabled = busy || operation || accelerated() || !ESPIO.acceleratedTargets[chip.id] || !!controller?.fault;
        $('load-accelerated').textContent = accelerated() ? 'Accelerated stub active' : 'Load accelerated stub';
        $('load-accelerated').title = 'Release I/O, return to ROM, upload the matching chip stub to RAM and verify SYNC.';
        const identity = accelerated() ? transport.identity : null;
        $('accelerated-info').hidden = !identity;
        if (identity) $('accelerated-info').textContent = `${identity.chip} · ${identity.cpu} / ${identity.cpu_cores} cores · MAC ${identity.flags & ESPIO.rpcProtocol.identityFlags.MAC_VALID ? Array.from(identity.mac, byte => byte.toString(16).padStart(2, '0')).join(':') : 'unknown'} · stub ${identity.build} / IDF ${identity.idf} · protocol ${identity.protocol_major}.${identity.protocol_minor} · flash unprobed · GPIO/ADC${transport.supports('SDMMC') ? ' · accelerated SDMMC sector reads' : ''}.`;
        $('connect').hidden = false; $('connect').disabled = busy || operation;
        $('connect').textContent = reconnect?.state === 'waiting' ? 'Waiting for USB device… (cancel)' : reconnect?.state === 'connecting' ? 'Reconnecting…' : session === 'offline' ? 'Verbinden' : 'Trennen';
        if (reconnect?.state === 'waiting') $('connect').disabled = false;
        if (reconnect?.state === 'connecting') $('connect').disabled = true;
        $('connect').classList.toggle('reconnecting', !!reconnect);
        $('disconnect').hidden = true; $('disconnect').disabled = busy || operation;
        $('disconnect').textContent = session === 'demo' ? 'Demo beenden' : 'Trennen & Reset';
        $('demo').hidden = session !== 'offline'; $('demo').disabled = busy;
        $('baud').disabled = session !== 'offline' || busy;
        $('connection-options').disabled = busy || operation;
        for (const input of document.querySelectorAll('[name="connection-baud"], #classic-stub')) input.disabled = session !== 'offline' || busy;
        for (const input of document.querySelectorAll('[name="connection-baud"]')) input.checked = input.value === $('baud').value;
        $('session-badge').className = `session-badge ${session === 'hardware' ? 'live' : session === 'demo' ? 'demo' : ''}`;
        $('session-badge').textContent = session === 'hardware' ? '● LIVE / RAM' : session === 'demo' ? '● DEMO / SIMULATION' : 'OFFLINE';
        $('pause').disabled = !controller || busy || operation || controller.fault;
        $('pause').textContent = controller?.running ? 'Ⅱ Pause' : '▶ Fortsetzen';
        $('preview-chip').disabled = session !== 'offline' || busy;
        $('interval').disabled = busy || operation;
        $('read-mode').disabled = !accelerated() || !controller || busy || operation || controller.fault;
        $('read-mode').options[1].disabled = !adcProfiles[chip.id] || !transport?.supports?.('CAPTURE');
        $('read-mode').value = controller?.readMode || 'digital';
        $('adc-info').hidden = !isAnalog();
        $('measurement-note').textContent = isAnalog() ? 'Grün zeigt ADC-Rohwerte 0–4095, keine kalibrierte Spannung. ADC-fremde Pins haben keine Messkurve.' : 'Grün zeigt den digitalen Pinpegel, keine Spannung. Kurze Pulse zwischen Abtastungen können fehlen.';
        renderDevices(); updateInspector(); updateMapState();
        updateScanControls();
        updateSDControls();
        updateLDO4Controls();
        if(renderPeripheralButtons()){renderSD();i2cPanel.render(false);peripheralPanels.render(peripheral);rmtPanel.render(peripheral);flashPanel.render(peripheral);fusesPanel.render(peripheral);}
        i2cPanel.update(); peripheralPanels.update(); rmtPanel.update(); flashPanel.update(); fusesPanel.update(); extensionPanel.update();
    }
    async function initializeBoard() {
        const token = ++boardRequest;
        sampleTimes = []; lastPoll = null;
        if (controller) { await controller.release(); await controller.close(); controller = null; }
        sdHost = null; clearSDResults(); renderSD(); i2cPanel.reset(); peripheralPanels.reset(); rmtPanel.reset(); flashPanel.reset(); fusesPanel.reset(); extensionPanel.reset(); i2cPanel.render(peripheral === 'i2c'); peripheralPanels.render(peripheral); rmtPanel.render(peripheral); flashPanel.render(peripheral); fusesPanel.render(peripheral);
        if (!transport || session === 'offline') return;
        const current = new GPIOController(transport, chip, {
            readOnly: !accelerated(),
            onSample: (_, time, id) => {
                lastPoll = time;
                if (id == null || id === selectedPin) sampleTimes.push(time);
                while (sampleTimes.length > 1 && sampleTimes[0] < time - 2000) sampleTimes.shift();
                if (time - lastPerfClear > 2000) {
                    lastPerfClear = time;
                    for (const name of ['esp32_flasher_receive_start', 'esp32_flasher_receive_end', 'esp32_flasher_send_start', 'esp32_flasher_send_end']) performance.clearMarks(name);
                    for (const name of ['esp32_flasher_receive', 'esp32_flasher_send', 'esp32_flasher_latency']) performance.clearMeasures(name);
                }
            },
            onError: error => {
                if (controller !== current) return;
                error = transport?.failure || error;
                status(`Messung gestoppt: ${error.message || error}. Verbindung prüfen und neu verbinden.`, 'error');
                log('Polling-Fehler:', error.message || error); updateControls();
            }
        });
        controller = current;
        await current.initialize(exposedPins());
        if (token !== boardRequest || !transport || session === 'offline') { await current.close(); return; }
        renderSD(); i2cPanel.render(peripheral === 'i2c'); peripheralPanels.render(peripheral); rmtPanel.render(peripheral); flashPanel.render(peripheral); fusesPanel.render(peripheral);
        current.start(Number($('interval').value));
    }
    async function chooseBoard(config) {
        if (busy || operation) return;
        busy = true; board = config; planned = null;
        $('board-diagram').open = false;
        clearScan();
        const ids = exposedPins(); selectedPin = ids.find(id => !pinReason(id)) ?? ids[0];
        renderDevices(); renderMap(); renderFunctions(); updateControls();
        try {
            await initializeBoard();
            status(session === 'offline' ? `${board.name} · Vorschau. Mit ESP verbinden oder Demo starten.` : `${session === 'demo' ? 'DEMO / SIMULATION · ' : ''}${board.name} · ${controller.pins.size} GPIOs als Input konfiguriert. Polling läuft.`);
        } catch (error) { await failure(error); }
        finally { busy = false; updateControls(); }
    }
    async function failure(error) {
        if (reconnect) { log('Fehler nach Verbindungsverlust:', error.message || error); return; }
        await controller?.pause();
        if (controller) controller.fault = true;
        status(error.message || String(error), 'error'); log('Fehler:', error.message || error);
    }
    const ESPRESSIF_USB_VID = 0x303A;
    const BOOT_PROMPT_TIMEOUT_MS = 60000;
    const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
    async function quietSync(device) {
        // Expected failures while probing the boot state should not flood the log.
        const logError = device.logError;
        device.logError = (...args) => console.debug('[ESPIO] sync (quiet):', ...args);
        try { await device.sync(); return true; }
        catch (error) { trace('enterLoader: sync failed', error.message || String(error)); return false; }
        finally { device.logError = logError; }
    }
    async function releaseLines(device) {
        // USB-UART bridges such as the CH343 apply a DTR/RTS change only with the next transmitted
        // byte and effectively one call late. Releasing twice before the first TX keeps EN and IO0
        // high; otherwise every packet pulses RTS→EN and resets the chip.
        if (device.isEspressifUsbJtag) return;
        trace('enterLoader: release DTR/RTS', await device.setDtrRts(false, false) && await device.setDtrRts(false, false));
        await delay(50);
    }
    // Escalation: talk to whatever is running → DTR/RTS reset into the bootloader → ask for BOOT+RESET.
    // Returns an accelerated transport if one is already running, otherwise null with the ROM (or a
    // reusable classic stub when ROM is not required) synchronized.
    async function enterLoader(device, requireRom, { allowAccelerated }) {
        const usable = () => !(requireRom && device.stubLoaded === true);
        await releaseLines(device);
        if (allowAccelerated) {
            status('Checking for a running accelerated stub…');
            const running = await ESPIO.probeAccelerated(device);
            trace('enterLoader: accelerated probe', running ? running.identity : 'no answer');
            if (running) {
                device.current_chip = running.identity.chip;
                device.synced = true;
                log('Reusing the running accelerated stub; ROM synchronization and RAM upload skipped.');
                return running;
            }
        }
        status('Talking to the chip without reset…');
        if (await quietSync(device) && usable()) {
            log('Chip answered without reset (bootloader already active).');
            return null;
        }
        if (flasher !== device) throw new Error('Serial device lost.');
        status('No answer: resetting into the bootloader via DTR/RTS…');
        log('No answer from the chip → trying the DTR/RTS bootloader reset.');
        trace('enterLoader: hardReset(true)', await device.hardReset(true));
        await releaseLines(device);
        if (await quietSync(device) && usable()) {
            log('Bootloader entered via DTR/RTS reset.');
            return null;
        }
        log('DTR/RTS reset did not reach the bootloader (no auto-reset circuit?) → waiting for BOOT+RESET.');
        const deadline = performance.now() + BOOT_PROMPT_TIMEOUT_MS;
        while (performance.now() < deadline) {
            if (flasher !== device) throw new Error('Serial device lost.');
            const left = Math.ceil((deadline - performance.now()) / 1000);
            status(`Automatic bootloader entry failed. Hold BOOT, press and release RESET, then release BOOT. Waiting ${left} s…`, 'action');
            if (await quietSync(device) && usable()) {
                log('Bootloader entered manually (BOOT+RESET).');
                return null;
            }
            await delay(200);
        }
        throw new Error('No bootloader answer. Hold BOOT, press and release RESET, release BOOT and connect again.');
    }
    async function connect(reusePort = null) {
        if (busy || session !== 'offline') return;
        if (!navigator.serial || !isSecureContext) { status('Web Serial benötigt Chrome/Edge und einen sicheren Kontext (localhost oder HTTPS).', 'error'); return; }
        busy = true; updateControls();
        let device, autoAccelerate = false, accelFailed = false;
        try {
            status(reusePort ? 'USB device is back: reconnecting…' : 'Seriellen Port auswählen …');
            // Raw TX/RX hex dumps in the DevTools console: ?debug=1 or localStorage['espio.debug']='1'; ?debug=all disables the log rate limit.
            const debugPackets = new URLSearchParams(location.search).has('debug') || localStorage.getItem('espio.debug') === '1';
            // Invoke the port chooser within the original click's user activation.
            const port = reusePort || await navigator.serial.requestPort();
            const portInfo = port.getInfo?.() || {};
            const nativeUsb = portInfo.usbVendorId === ESPRESSIF_USB_VID;
            const baudChoice = $('baud').value;
            // Native Espressif USB ignores the baud rate; USB-UART bridges in front of the ROM
            // loader are only reliable at 115200 (e.g. CH343 + ESP32-P4), so use compatibility mode.
            const baud = baudChoice === 'auto' ? (nativeUsb ? 921600 : 115200) : Number(baudChoice);
            device = new ESPFlasher({ initialBaudRate: baud, logMessage: log, logWarning: log, logError: log,
                ramBlockSize: 0x1800, ramCommandTimeout: 2000,
                writeChunkSize: 0,
                logPackets: debugPackets, devMode: debugPackets, maxDebugLogsPerSecond: new URLSearchParams(location.search).get('debug') === 'all' ? 0 : 20,
                logDebug: (...args) => console.debug('[ESPFlasher]', ...args) });
            device.slipLayer.logPackets = debugPackets;
            flasher = device; activePort = port;
            trace('connect: options', { baudChoice, baud, portInfo, nativeUsb, classicStub: $('classic-stub').checked, debugPackets });
            await device.openPortWithPort(port);
            trace('connect: port open', deviceState(device));
            log(`${baudChoice === 'auto' ? (nativeUsb ? 'Auto: native Espressif USB' : 'Auto: USB-UART bridge, compatibility mode') : 'Manual baud rate'} · ${device.initialBaudRate} baud`);
            device.disconnected = () => { if (!disconnecting && flasher === device) unexpectedDisconnect(); };
            transport = await enterLoader(device, !$('classic-stub').checked, { allowAccelerated: true });
            if (!chips[device.current_chip]) throw new Error(`${device.current_chip}: Noch kein geprüftes GPIO-Registerprofil vorhanden. Es werden keine GPIO-Register geschrieben.`);
            log(`Erkannt: ${device.current_chip}`);
            const readOnlyChip = !!chips[device.current_chip].readOnlyGPIO;
            // Load the accelerated stub directly from the ROM session that is already synced.
            // Starting the classic stub first would require a DTR/RTS reset back into ROM,
            // which boards without a working auto-reset circuit (e.g. some ESP32-P4 boards) cannot do.
            if (!transport && !readOnlyChip && !$('classic-stub').checked) {
                status('Loading accelerated RAM stub from the existing bootloader session…');
                trace('connect: path = accelerated stub directly from ROM');
                try {
                    const manifest = await ESPIO.prepareAccelerated(device.current_chip);
                    // Already synced with ROM: no second reset needed.
                    const savedSkip = device.skipBootloaderReset;
                    device.skipBootloaderReset = true;
                    try { transport = await ESPIO.startAccelerated(device, manifest); }
                    finally { device.skipBootloaderReset = savedSkip; }
                } catch (accelError) {
                    accelFailed = true;
                    console.error('[ESPIO] accelerated stub from ROM failed', accelError, { cause: accelError?.cause, state: deviceState(device) });
                    log('Accelerated stub:', accelError.message || accelError, '→ falling back to the classic stub.');
                    trace('connect: fallback enterLoader() for classic stub');
                    await enterLoader(device, false, { allowAccelerated: false });
                }
            }
            if (!transport && !readOnlyChip) {
                trace('connect: path = classic stub', { hasStub: !!device.chip_descriptions[device.current_chip]?.stub });
                if (!device.chip_descriptions[device.current_chip]?.stub) throw new Error(`Für ${device.current_chip} ist kein RAM-Stub vorhanden.`);
                status(`${device.current_chip}: RAM-Stub wird geladen …`);
                let alreadyStub = device.stubLoaded === true;
                if (!alreadyStub) {
                    trace('connect: isStubLoader()');
                    alreadyStub = await device.isStubLoader();
                    trace('connect: isStubLoader result', alreadyStub);
                }
                if (!alreadyStub) {
                    trace('connect: downloadStub()');
                    const ok = await device.downloadStub();
                    trace('connect: downloadStub result', { ok, state: deviceState(device) });
                    if (!ok) throw new Error('RAM-Stub konnte nicht gestartet werden.');
                }
                // isStubLoader in the existing flasher stores a Promise on some chips.
                device.stubLoaded = true;
            }
            transport ||= new RegisterTransport(device); session = 'hardware';
            trace('connect: transport ready', { accelerated: accelerated(), chip: device.current_chip });
            if (accelerated()) {
                $('interval').value = '1';
                const id = transport.identity;
                log(`SYNC → IDEN: ${id.chip}, stub ${id.build}, protocol ${id.protocol_major}.${id.protocol_minor}, capabilities 0x${id.capabilities.toString(16)}`);
            }
            const changed = chip.id !== device.current_chip;
            chip = chips[device.current_chip];
            clearScan();
            if (changed) board = availableBoards()[0];
            const ids = exposedPins(); selectedPin = ids.find(id => !pinReason(id)) ?? ids[0];
            catalog = null; ++catalogRequest; peripheral = 'gpio'; planned = null;
            renderDevices(); renderMap(); renderFunctions(); renderPeripherals(); renderCatalog();
            trace('connect: initializeBoard()', { board: board?.id, pins: ids.length });
            await initializeBoard();
            trace('connect: initializeBoard done', { pins: controller?.pins.size });
            status(readOnlyChip ? `${chip.name} erkannt · ROM-Registerzugriff · ${board.name} · ${controller.pins.size} GPIOs beobachten. Polling läuft.` :
                accelerated() ? `${chip.name} · Accelerated RAM stub active · SYNC verified · ${board.name} · ${controller.pins.size} GPIOs${transport.supports('SDMMC') ? ' · SDMMC sector reads ready.' : '.'}` :
                `${chip.name} erkannt · RAM-Stub aktiv · ${board.name} · ${controller.pins.size} GPIOs als Input. Polling läuft.`);
            log(readOnlyChip ? 'ESP8266: GPIO_IN und RTC_GPIO_IN_DATA werden nur gelesen.' : 'Stub aktiv. Beim Verbinden wird Flash weder beschrieben noch gelöscht.');
            autoAccelerate = !readOnlyChip && !$('classic-stub').checked && !accelerated() && !accelFailed;
            if (reconnect) log('Reconnected after the USB device reappeared.');
            reconnect = null;
        } catch (error) {
            const cancelled = error?.name === 'NotFoundError';
            console.error('[ESPIO] connect failed', error, { cause: error?.cause, state: deviceState(device) });
            const lost = reconnect?.state === 'waiting';
            await shutdown(false);
            if (lost) status('USB device disconnected. Waiting for it to reappear to reconnect automatically…', 'action');
            else {
                reconnect = null;
                status(cancelled ? 'Portauswahl abgebrochen.' : /BOOT/.test(error.message || '') ? error.message : `${error.message || error} Falls nötig: BOOT halten, RESET drücken und erneut verbinden.`, cancelled ? '' : 'error');
            }
            if (!cancelled) log('Verbindungsfehler:', error.message || error);
        } finally { busy = false; updateControls(); }
        if (autoAccelerate) await loadAccelerated();
    }
    async function demo() {
        if (busy || session !== 'offline') return;
        reconnect = null;
        busy = true; session = 'demo'; transport = new DemoTransport(chip); clearScan(); updateControls();
        try { await initializeBoard(); status(`DEMO / SIMULATION · ${board.name} · Signale werden lokal simuliert. Keine Hardware verbunden.`, 'demo'); }
        catch (error) { await failure(error); }
        finally { busy = false; updateControls(); }
    }
    async function loadAccelerated() {
        if (busy || operation || session !== 'hardware' || accelerated() || controller?.fault) return;
        busy = true; updateControls();
        let handoff = false;
        try {
            status('Checking accelerated RAM stub…');
            // Fetch and validate before disturbing the existing session.
            const manifest = await ESPIO.prepareAccelerated(chip.id);
            handoff = true;
            status('Releasing I/O and loading accelerated stub into RAM…');
            await controller.release(); await controller.close(); controller = null;
            transport.close(); transport = null;
            sdHost = null; i2cPanel.reset(); peripheralPanels.reset(); rmtPanel.reset(); flashPanel.reset(); fusesPanel.reset(); extensionPanel.reset(); clearScan();
            // Same escalation as connect(): a running classic stub needs a reset into ROM first.
            await enterLoader(flasher, true, { allowAccelerated: false });
            status('Releasing I/O and loading accelerated stub into RAM…');
            const savedSkip = flasher.skipBootloaderReset;
            flasher.skipBootloaderReset = true;
            try { transport = await ESPIO.startAccelerated(flasher, manifest); }
            finally { flasher.skipBootloaderReset = savedSkip; }
            $('interval').value = '1';
            await initializeBoard();
            const id = transport.identity;
            log(`SYNC → IDEN: ${id.chip}, stub ${id.build}, protocol ${id.protocol_major}.${id.protocol_minor}, capabilities 0x${id.capabilities.toString(16)}`);
            status(`Accelerated RAM stub active · SYNC verified · GPIO/ADC ready${transport.supports('SDMMC') ? ' · SDMMC sector reads ready.' : '.'}`);
        } catch (error) {
            console.error('[ESPIO] accelerated stub failed', error, { cause: error?.cause, handoff, state: deviceState(flasher) });
            if (handoff) await shutdown(true);
            status(`Accelerated stub: ${error.message || error}${handoff ? ' Reconnect to use the legacy stub.' : ''}`, 'error');
            log('Accelerated stub:', error.message || error);
        } finally { busy = false; updateControls(); }
    }
    async function shutdown(reset = true) {
        disconnecting = true; ++boardRequest;
        const oldController = controller, oldTransport = transport, device = flasher;
        // Mark offline immediately so another UI operation cannot queue a write.
        controller = null; transport = null; flasher = null; activePort = null; session = 'offline';
        if (oldController) {
            try { await oldController.release(); } catch (error) { log('GPIO-Freigabe:', error.message || error); }
            await oldController.close();
        }
        oldTransport?.close();
        sdHost = null;
        if (device?.port) {
            if (reset) { try { await device.hardReset(false); } catch (error) { log('Reset:', error.message || error); } }
            await device.disconnect();
        }
        disconnecting = false; sampleTimes = []; lastPoll = null;
    }
    async function unexpectedDisconnect() {
        const device = flasher, port = activePort, info = port?.getInfo?.() || {};
        log('USB-/Serial-Verbindung verloren.');
        trace('unexpectedDisconnect', { session, busy, portInfo: info });
        const current = controller; controller = null;
        transport?.close(); transport = null; flasher = null; activePort = null; session = 'offline'; ++boardRequest;
        sdHost = null;
        // Close in the background: cancelling the reader of a vanished device can stall.
        const cleanup = device ? Promise.race([device.disconnect().catch(() => {}), delay(1000)]) : Promise.resolve();
        reconnect = port ? { vid: info.usbVendorId, pid: info.usbProductId, port, state: 'waiting', cleanup } : null;
        status(reconnect ? 'USB device disconnected. Waiting for it to reappear to reconnect automatically…' : 'Verbindung verloren. Messung gestoppt; erneut verbinden.', reconnect ? 'action' : 'error');
        updateControls();
        try { await current?.close(); } catch { /* port already gone */ }
        updateControls();
        if (reconnect) {
            // The device may already be back (short glitch) before the connect event was observed.
            const ports = await navigator.serial.getPorts().catch(() => []);
            const back = ports.find(item => item !== port && matchesLost(item));
            if (back) reconnectTo(back);
        }
    }
    function matchesLost(port) {
        const info = port?.getInfo?.() || {};
        return !!reconnect && reconnect.vid !== undefined && info.usbVendorId === reconnect.vid && info.usbProductId === reconnect.pid;
    }
    async function reconnectTo(port) {
        if (!reconnect || reconnect.state !== 'waiting') return;
        reconnect.state = 'connecting'; updateControls();
        log('USB device reappeared → reconnecting.');
        await reconnect.cleanup;
        // Let the OS finish enumerating the device and the driver settle before opening.
        await delay(500);
        while (busy) await delay(100);
        if (!reconnect || reconnect.state !== 'connecting') return;
        await connect(port);
    }
    function cancelReconnect() {
        if (!reconnect) return;
        reconnect = null;
        status('Automatic reconnect cancelled.');
        updateControls();
    }
    if (navigator.serial) {
        // React to unplug directly instead of waiting for ESPFlasher's own cleanup.
        navigator.serial.addEventListener('disconnect', event => {
            if (activePort && event.target === activePort && !disconnecting) unexpectedDisconnect();
        });
        navigator.serial.addEventListener('connect', event => {
            trace('serial connect event', event.target?.getInfo?.());
            if (reconnect?.state === 'waiting' && (event.target === reconnect.port || matchesLost(event.target))) reconnectTo(event.target);
        });
    }
    function controlsLocked() { return busy || (operation && !gpioFeedbackPending); }
    async function runGPIOOperation(action) {
        operation = true;
        gpioFeedbackPending = true;
        // Keep the command lock immediate, but avoid flashing disabled controls
        // for ordinary GPIO round trips. Slow commands still show busy feedback.
        const feedbackTimer = setTimeout(() => {
            gpioFeedbackPending = false;
            updateControls();
        }, 150);
        try {
            await action();
        } catch (error) { await failure(error); }
        finally {
            clearTimeout(feedbackTimer);
            gpioFeedbackPending = false;
            operation = false;
            updateControls();
        }
    }
    async function changePin(mode, pull, driveStrength) {
        if (!controller || operation || busy || !controller.running) return;
        const current = controller, id = selectedPin, old = current.pins.get(id);
        await runGPIOOperation(() => current.configure(id, mode, pull, old?.level ?? 0, driveStrength));
    }
    async function changeLevel(id, level) {
        if (!controller || operation || busy || !controller.running) return;
        await runGPIOOperation(() => controller.setLevel(id, level));
    }

    function updateLDO4Controls() {
        $('ldo4-panel').hidden = peripheral !== 'ldo4' || !ESPIO.ldo4Profiles[chip.id];
        const state = controller?.ldo4?.state;
        const occupied = [...(controller?.pinOwners.keys() || [])].some(id => controller.ldo4?.affects(id));
        const blocked = !accelerated() || !controller?.ldo4 || controller.fault || busy || operation;
        $('ldo4-state').textContent = !state ? 'UNBEKANNT' : !state.enabled ? 'AUS' : state.bypass ? 'EIN · 3,3-V-BYPASS' : 'EIN · ANDERE EINSTELLUNG';
        $('ldo4-apply').disabled = blocked || occupied;
        $('ldo4-refresh').disabled = blocked;
        $('ldo4-mode').disabled = blocked || occupied;
        $('ldo4-note').textContent = occupied ? 'Vor dem Umschalten Peripherieports der Versorgungsdomäne freigeben.' : state ?
            `PMU CTRL=${hex(state.control)}, ANA=${hex(state.analog)}. Keine Spannungsmessung; GPIOs bleiben unabhängig konfigurierbar.` :
            'Zustand noch nicht gelesen. Lesen und Schalten nur auf Anforderung; GPIOs bleiben unabhängig konfigurierbar.';
    }
    async function changeLDO4(mode) {
        if (!controller?.ldo4 || busy || operation || controller.fault) return;
        operation = true; updateControls();
        try {
            await controller.updateLDO4(mode);
            log(`LDO4: ${mode || 'Zustand gelesen'}`);
            status(mode ? 'LDO4-Einstellung übernommen. GPIO-Konfiguration unverändert.' : 'LDO4-Zustand gelesen.');
        } catch (error) {
            status(error.message || String(error), 'error'); log('LDO4:', error.message || error);
        } finally {
            operation = false;
            renderSD(); i2cPanel.render(peripheral === 'i2c'); peripheralPanels.render(peripheral); rmtPanel.render(peripheral); flashPanel.render(peripheral); fusesPanel.render(peripheral);
            updateControls();
        }
    }
    function clearSDResults() {
        sdLog = []; sdCardResult = null;
        $('sd-progress').textContent = ''; $('sd-progress').className = '';
        renderSDLog(); renderSDCard();
        $('sd-download-progress').value = 0; $('sd-download-status').textContent = 'Noch kein Download.';
    }
    function renderSD() {
        $('sd-panel').hidden = peripheral !== 'sd';
        const profile = sdProfiles[chip.id];
        $('sd-configuration').hidden = !profile;
        $('sd-backend').textContent = profile ? `${chip.name} · ${accelerated() && transport.supports('SDMMC') ? 'Accelerated RPC / DMA · 512 Bytes pro Sektor' : 'Register-Polling'} · Slot ${profile.slot} / GPIO-Matrix · 400 kHz · 3,3 V` : chip.peripherals.some(p => p.id === 'sdmmc') ? 'Nativer SDMMC-Host vorhanden. Die Steuerung ist bisher für P4 und S3 implementiert.' : 'SD über SPI vorgesehen: CLK = SCK, CMD = MOSI, D0 = MISO, D3 = CS. Für diesen Chip noch nicht implementiert.';
        const draft = sdDraft();
        for (const role of sdRoles) {
            const select = $(`sd-${role}`);
            select.replaceChildren(new Option(['d0', 'cmd', 'clk'].includes(role) ? 'Bitte wählen …' : 'Nicht verbunden', ''));
            for (const id of exposedPins().sort((a, b) => a - b)) {
                select.add(gpioOption(id));
            }
            select.value = draft.pins[role] === null ? '' : String(draft.pins[role]);
        }
        $('sd-width').value = String(draft.width);
        $('sd-clock-field').hidden = chip.id !== 'esp32p4';
        $('sd-clock').value = String(draft.clockHz);
        $('sd-board-preset').hidden = !board.sd;
        updateSDControls(); renderSDCard();
    }
    function updateSDControls() {
        const ready = !!sdHost?.ready, blocked = !controller || controller.fault || busy || operation || !!rpcModuleReason('SDMMC');
        let invalid = '';
        try {
            ESPIO.validateSDConfig(chip, new Set(exposedPins()), sdDraft());
        } catch (error) { invalid = error.message; }
        for (const role of sdRoles) $(`sd-${role}`).disabled = ready || busy || operation || !accelerated();
        $('sd-width').disabled = ready || busy || operation || !accelerated();
        $('sd-clock').disabled = ready || busy || operation || !accelerated();
        $('sd-board-preset').disabled = ready || busy || operation || !accelerated();
        $('sd-power-note').textContent = 'SDMMC schaltet keine Versorgung und keinen Power-GPIO. ' +
            (board.sd?.note ? `${board.sd.note} ` : '') +
            'Gemeinsame Masse und externe Pull-ups an CMD/DAT, auch D3 im 1-Bit-Modus, erforderlich.';
        $('sd-apply').disabled = blocked || ready || !!invalid;
        $('sd-release').hidden = !ready; $('sd-release').disabled = blocked;
        $('sd-identify').disabled = blocked || !!invalid;
        $('sd-send').disabled = blocked || !ready;
        $('sd-command').disabled = busy || operation || !accelerated(); $('sd-argument').disabled = busy || operation || !accelerated();
        $('sd-cancel').hidden = !sdAbort || sdDownloadActive; $('sd-cancel').disabled = sdAbort?.signal.aborted || false;
        $('sd-state').textContent = sdAbort ? 'LÄUFT' : ready ? `${session === 'demo' ? 'SIMULATION · ' : ''}AKTIV · ${sdHost.width} BIT` : 'NICHT AKTIV';
        $('sd-config-note').textContent = rpcModuleReason('SDMMC') || (ready ? 'Pins sind dem SD-Port zugewiesen. GPIO-Steuerung, ADC-Abtastung und Usage-Scan dieser Pins sind ausgesetzt.' : invalid || 'Pinzuordnung vollständig. Aktivieren oder direkt die Karte identifizieren.');
        $('sd-config-note').className = 'sd-note';
        $('sd-clear').disabled = !!sdAbort;
        let rangeError = '', range;
        try { range = ESPIO.sectorRange(sdHost?.card, $('sd-download-start').value, $('sd-download-end').value); }
        catch (error) { rangeError = error.message; }
        if (range && !window.showSaveFilePicker && range.bytes > 64 * 1024 * 1024) rangeError = 'Für große Abbilder Chrome/Edge mit direkter Dateiausgabe verwenden; dieser Browser kann bis 64 MiB puffern.';
        $('sd-download-range').textContent = rangeError || `LBA ${range.start.toLocaleString(globalThis.ESPIO?.i18n?.locale)}–${range.end.toLocaleString(globalThis.ESPIO?.i18n?.locale)} · ${range.sectors.toLocaleString(globalThis.ESPIO?.i18n?.locale)} Sektoren · ${range.bytes.toLocaleString(globalThis.ESPIO?.i18n?.locale)} Bytes · Rohabbild${!window.showSaveFilePicker ? ' · Browserpuffer bis 64 MiB' : ' · direkte Dateiausgabe'}`;
        $('sd-download').disabled = blocked || !ready || !!rangeError;
        for (const id of ['sd-download-start', 'sd-download-end', 'sd-download-all', 'sd-download-mib', 'sd-download-size']) $(id).disabled = busy || operation;
        $('sd-download-cancel').hidden = !sdDownloadActive;
        $('sd-download-cancel').disabled = sdAbort?.signal.aborted || false;
    }
    function renderSDLog() {
        $('sd-log').textContent = sdLog.length ? sdLog.map(entry => {
            const response = entry.response?.length ? entry.response.map((word, i) => `RESP${i}=${hex(word)}`).join(' ') : 'keine Antwortdaten';
            return `${entry.simulation ? '[SIMULIERT] ' : ''}${entry.command}  ARG=${hex(entry.argument)}  ${entry.responseType.toUpperCase()}  ${(entry.finishedAt - entry.startedAt).toFixed(1)} ms\n  ${response}${entry.events === undefined ? '' : `  IRQ(raw)=${hex(entry.events)}`}${entry.dma ? `\n  DMA: ${entry.dma.transferred} Bytes · DES0=${hex(entry.dma.descriptor)}` : ''}${entry.dataEvents === undefined ? '' : `  IRQ(Daten)=${hex(entry.dataEvents)}`}${entry.error ? `\n  FEHLER: ${entry.error}` : ''}`;
        }).join('\n\n') : 'Noch keine Kommandos.';
        $('sd-log').scrollTop = $('sd-log').scrollHeight;
    }
    function renderSDCard() {
        const target = $('sd-card'); target.replaceChildren(); target.hidden = !sdCardResult;
        if (!sdCardResult) return;
        const card = sdCardResult, heading = document.createElement('strong');
        heading.setAttribute('translate', 'no');
        heading.textContent = `${card.simulation ? t('SIMULATED CARD - ') : ''}${card.cid.product} · ${card.type}`;
        if (card.simulation) heading.className = 'simulation'; target.append(heading);
        const dl = document.createElement('dl');
        const capacity = card.csd.capacityBytes === null ? `CSD-Struktur ${card.csd.version} noch nicht dekodiert` : `${(card.csd.capacityBytes / 2 ** 30).toFixed(2)} GiB · ${card.csd.capacityBytes.toLocaleString(globalThis.ESPIO?.i18n?.locale)} Bytes`;
        for (const [label, value] of [['Hersteller-ID', hex(card.cid.manufacturer)], ['OEM', card.cid.oem], ['Produkt / Revision', `${card.cid.product} / ${card.cid.revision}`], ['Seriennummer', card.cid.serial], ['Herstellung', `${String(card.cid.month).padStart(2, '0')}/${card.cid.year}`], ['Kapazität', capacity], ['RCA / OCR', `${hex(card.rca)} / ${hex(card.ocr)}`], ['Bus', `${card.width} Bit · ${card.clockHz / 1000} kHz`], ['Status', hex(card.status)]]) {
            const dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = label; dd.textContent = value;
            if (['OEM', 'Produkt / Revision', 'Seriennummer'].includes(label)) dd.setAttribute('translate', 'no');
            dl.append(dt, dd);
        }
        target.append(dl);
    }
    function sdCommandArgument() {
        const spec = sdCommands[$('sd-command').value];
        $('sd-argument').value = hex(spec?.rca ? (sdHost?.rca || 0) << 16 : spec?.argument || 0);
    }
    async function sdAction(action) {
        if (!controller || operation || busy || controller.fault || rpcModuleReason('SDMMC')) return;
        operation = true; sdAbort = new AbortController();
        const signal = sdAbort.signal;
        $('sd-progress').className = ''; $('sd-progress').textContent = action === 'release' ? 'SD-Port wird freigegeben …' : 'SD-Port vorbereiten …';
        updateControls();
        try {
            if (action === 'release') {
                await sdHost?.close(); sdHost = null;
                $('sd-progress').textContent = 'SD-Port freigegeben. Vorherige GPIO-Konfiguration wiederhergestellt.';
            } else {
                if (!sdHost?.ready) {
                    sdHost = new SDHost(controller, { onCommand: entry => {
                        sdLog.push({ ...entry, simulation: session === 'demo' }); if (sdLog.length > 150) sdLog.shift();
                        const now = performance.now();
                        if (sdDownloadActive && entry.command === 'CMD17' && !entry.error && now - sdLastLogUI < 100) return;
                        sdLastLogUI = now;
                        renderSDLog(); $('sd-progress').textContent = `${entry.command}${entry.error ? ' fehlgeschlagen' : ' abgeschlossen'} …`;
                    } });
                    await sdHost.open(sdDraft(), signal);
                }
                if (action === 'identify') {
                    const card = await sdHost.identify(signal);
                    sdCardResult = { ...card, simulation: session === 'demo' };
                    $('sd-command').value = 'cmd13'; sdCommandArgument();
                    $('sd-progress').textContent = `${session === 'demo' ? 'SIMULATION · ' : ''}Karte identifiziert · ${card.cid.product} · ${card.width} Bit.`;
                } else if (action === 'send') {
                    const input = $('sd-argument').value.trim();
                    if (!/^(?:0x[0-9a-f]{1,8}|[0-9]{1,10})$/i.test(input) || Number(input) > 0xffffffff) throw new Error('Argument als 32-Bit-Zahl eingeben, z. B. 0x000001AA.');
                    const key = $('sd-command').value, result = await sdHost.send(key, Number(input), signal);
                    if (key === 'cmd0') sdCardResult = null;
                    $('sd-progress').textContent = `${session === 'demo' ? 'SIMULATION · ' : ''}${result.command} abgeschlossen.`;
                } else $('sd-progress').textContent = 'SD-Port aktiv · bereit für Kartenkommandos.';
            }
        } catch (error) {
            $('sd-progress').textContent = error.message || String(error);
            $('sd-progress').className = error.name === 'AbortError' ? '' : 'error';
            log('SD:', error.message || error);
        } finally {
            sdAbort = null; operation = false; renderSD(); updateControls();
        }
    }
    async function downloadSD() {
        if (!sdHost?.ready || operation || busy || controller?.fault) return;
        let range;
        try { range = ESPIO.sectorRange(sdHost.card, $('sd-download-start').value, $('sd-download-end').value); }
        catch (error) { $('sd-download-status').textContent = error.message; return; }
        const filename = `${session === 'demo' ? 'SIMULATION-' : ''}sd-${sdHost.card.cid.serial}-ab-LBA${range.start}.img`;
        // Invoke the picker synchronously in the click activation. A writable
        // file stream keeps full-card images out of browser RAM.
        let picker;
        try {
            if (window.showSaveFilePicker) picker = window.showSaveFilePicker({ suggestedName: filename, types: [{ description: 'SD-Rohabbild', accept: { 'application/octet-stream': ['.img', '.bin'] } }] });
            else if (range.bytes > 64 * 1024 * 1024) throw new Error('Ohne direkte Dateiausgabe ist der Browserpuffer auf 64 MiB begrenzt.');
        } catch (error) { $('sd-download-status').textContent = error.message; return; }
        operation = true; sdDownloadActive = true; sdAbort = new AbortController();
        const signal = sdAbort.signal, chunks = [], prefix = session === 'demo' ? 'SIMULATION · ' : '';
        let file, fileWriter, saved = 0, finished = false, failure = null, lastUI = 0;
        $('sd-download-progress').max = range.bytes; $('sd-download-progress').value = 0;
        $('sd-download-status').textContent = `${prefix}Dateiziel wählen …`; updateControls();
        const eta = seconds => seconds == null || !Number.isFinite(seconds) ? 'wird ermittelt' : `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(Math.ceil(seconds) % 60).padStart(2, '0')}`;
        try {
            if (picker) { file = await (await picker).createWritable(); fileWriter = new ESPIO.SDFileWriter(file); }
            if (signal.aborted) throw new DOMException('SD-Download abgebrochen.', 'AbortError');
            await sdHost.download({ start: range.start, end: range.end, signal,
                write: async data => { if (fileWriter) await fileWriter.write(data); else chunks.push(data); saved += data.length; },
                onProgress: p => {
                    const now = performance.now(); if (now - lastUI < 100 && p.completed !== p.sectors) return; lastUI = now;
                    $('sd-download-progress').value = p.bytesWritten;
                    $('sd-download-status').textContent = `${prefix}${(p.bytesWritten / p.bytes * 100).toFixed(2)} % · ${p.completed.toLocaleString(globalThis.ESPIO?.i18n?.locale)} / ${p.sectors.toLocaleString(globalThis.ESPIO?.i18n?.locale)} Sektoren · ${(p.bytesPerSecond / 1024).toFixed(1)} KiB/s · ETA ${eta(p.etaSeconds)}`;
                }
            });
            finished = true;
        } catch (error) { failure = error; }
        finally {
            let committed = false;
            try {
                if (fileWriter) { try { await fileWriter.close(); committed = true; } finally { saved = fileWriter.saved; } }
                else if (saved) {
                    const url = URL.createObjectURL(new Blob(chunks, { type: 'application/octet-stream' }));
                    const link = document.createElement('a'); link.href = url; link.download = filename.replace('.img', finished ? '.img' : '-TEILABBILD.img'); link.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
                    committed = true;
                }
            } catch (error) { failure = new Error(`Datei konnte nicht abgeschlossen werden: ${error.message}`); finished = false; }
            const count = saved / 512;
            $('sd-download-progress').value = saved;
            $('sd-download-status').textContent = `${prefix}${finished ? 'Fertig' : failure?.name === 'AbortError' ? 'Abgebrochen' : 'Fehler'} · ${committed ? `${finished ? 'Abbild' : 'Teilabbild'} gespeichert: ${saved.toLocaleString(globalThis.ESPIO?.i18n?.locale)} Bytes${count ? ` · LBA ${range.start}–${range.start + count - 1}` : ''}` : 'kein vollständiger Sektor gespeichert'}${failure && failure.name !== 'AbortError' ? ` · ${failure.message}` : ''}`;
            sdAbort = null; sdDownloadActive = false; operation = false; renderSDLog(); renderSD(); updateControls();
        }
    }

    function clearScan() {
        scanResults = []; scanMetadata = null;
        renderPinScope();
        $('scan-progress').textContent = '';
        $('scan-state').textContent = 'BEREIT';
        $('scan-results').replaceChildren();
        const p = document.createElement('p'); p.textContent = ''; $('scan-results').append(p);
    }
    function scanTargets(all = $('scan-target').value === 'all') {
        const ids = all ? [...(controller?.pins.keys() || [])] : [selectedPin];
        // Bulk scans skip reserved pins; a single, explicitly selected pin may be scanned.
        return ids.filter(id => controller?.pins.has(id) && !(all && pinReason(id)) && !controller.pinOwners.has(id));
    }
    function updateScanControls() {
        const active = !!scanAbort, targets = scanTargets();
        const analogCount = targets.filter(id => adcChannel(id)).length;
        const chosen=$('scan-switching').checked||$('scan-load-profile').checked||$('scan-step-response').checked;
        let stepError='';
        if($('scan-step-response').checked){try{if(!transport?.supportsStepResponse?.())throw new Error('Load accelerated stub 0.9.0 or newer for step response.');ESPIO.stepOptions(readStepOptions());}catch(error){stepError=error.message;}}
        const blocked = !accelerated() || !controller || controller.fault || busy || operation || !targets.length || !chosen || !!stepError;
        $('scan-start').disabled = blocked; $('scan-start').hidden = active;
        $('scan-cancel').hidden = !active;
        $('scan-target').disabled = active || busy || operation;
        $('scan-settle').disabled = active || busy || operation;
        $('scan-load-profile').disabled = active || busy || operation;
        $('scan-switching').disabled = active || busy || operation;
        $('scan-step-response').disabled = active || busy || operation;
        $('step-options').hidden = !$('scan-step-response').checked;
        for(const id of ['step-max','step-settle','step-repeats','step-min'])$(id).disabled=active||busy||operation;
        $('scan-export').disabled = !scanResults.length || active;
        $('scan-info').textContent = !targets.length ? 'Einen verfügbaren GPIO wählen oder alle GPIOs des Boards scannen.' : `${targets.length} GPIOs · ${analogCount} mit ADC, ${targets.length - analogCount} nur digital · Idle (High-Z), dann LOW → HIGH → LOW je Pull-/Treiberstufe. Dunkelgrün: Pulls, zunehmend hellgrün: D0 bis zur stärksten Stufe, Rot: Sollwert. Pins ohne passende Treiber/Pulls werden nur beobachtet. Vorherige Konfiguration wird wiederhergestellt.`;
        if(targets.length && $('scan-load-profile').checked) $('scan-info').textContent += ' Lastprofil: Idle (High-Z) → Pulls → alle Treiberstufen bis zur stärksten, je LOW und HIGH.';
        if(!chosen)$('scan-info').textContent='Select at least one measurement.';
        if(stepError)$('scan-info').textContent=stepError;
    }
    function readStepOptions(){return {maxDelayUs:Math.round(Number($('step-max').value)*1000),settleUs:Math.round(Number($('step-settle').value)*1000),repetitions:Number($('step-repeats').value),minDelayNs:Math.round(Number($('step-min').value)*1000)};}
    let lastPinScope = null;
    function renderPinScope() {
        if (scanAbort) return;
        const result = scanResults.find(result => result.id === selectedPin);
        if (lastPinScope === result) return;
        lastPinScope = result;
        $('pin-scope').hidden = !result;
        $('pin-scope').querySelector('strong').textContent = result?.stepResponse && result.switching===false ? 'Step response' : result?.method === 'observe' ? 'Usage-Scope · Eingangsmessung' : 'Usage-Scope · LOW → HIGH → LOW';
        $('pin-scope-plot').innerHTML = result && result.switching!==false ? ESPIO.scopeLegend(result) + ESPIO.scopeSVG(result) : '';
        $('pin-load-profile').innerHTML = result ? ESPIO.loadProfileHTML(result) : '';
        $('pin-step-response').innerHTML = result ? ESPIO.stepResponseHTML(result) : '';
        $('pin-scope-stats').textContent = result && result.switching!==false ? ESPIO.scopeStats(result) : '';
    }
    function renderScanResults() {
        if (scanAbort || !scanResults.length) return;
        const table = document.createElement('table'); table.className = 'register-table scan-table';
        const header = table.createTHead().insertRow();
        for (const label of ['Pin / Messung', 'Basis', 'LOW / Pull-down', 'HIGH / Pull-up', 'Δ / Skala', 'Beobachtung']) {
            const th = document.createElement('th'); th.textContent = label; header.append(th);
        }
        for (const result of scanResults) {
            const row = table.insertRow();
            const digital = result.measurement === 'digital', value = sample => sample ? digital ? String(sample.io) : String(sample.raw) : '—';
            const name = run => run.method === 'pull' ? 'Pull' : run.method === 'drive' ? `OUT D${run.driveStrength}` : 'IN';
            const phase = key => result.runs.map(run => `${name(run)}: ${value(run[key]?.[0])} → ${value(run[key]?.at(-1))}`).join('\n');
            const delta = digital ? '—' : result.runs.map(run => `${name(run)}: ${run.assessment.span == null ? '—' : (run.assessment.span * 100).toFixed(1) + ' %'}`).join('\n');
            for (const text of [`GPIO${result.id} · ${result.method === 'compare' ? 'Pull + Output' : result.method === 'drive' ? 'Output' : result.method === 'pull' ? 'Pull' : 'Input'} · ${digital ? 'GPIO 0/1' : 'ADC'}`, value(result.baseline),
                phase('low'), phase('high'), delta, result.assessment.label]) row.insertCell().textContent = text;
            const detail = table.insertRow().insertCell(); detail.colSpan = 6; detail.className = 'scan-detail';
            const note = document.createElement('p'); note.textContent = `${result.assessment.interpretation} ${result.assessment.note}`;
            if (result.timingQuality?.some(stage => !stage.passed)) note.textContent += ' Messung lückenhaft: Die 5-ms-Grenze wurde auch nach drei Wiederholungen überschritten.';
            if (result.skippedMethods?.length) note.textContent += ` Nicht verfügbar: ${result.skippedMethods.map(mode => mode === 'pull' ? 'interne Pulls' : 'Output-Treiber').join(', ')}.`;
            const chart = document.createElement('div'); chart.className = 'scope-plot'; chart.innerHTML = ESPIO.scopeLegend(result) + ESPIO.scopeSVG(result);
            const times = document.createElement('small'); times.textContent = `${ESPIO.scopeStats(result)}${digital ? ' · Nur digital; keine Analogbewertung' : ` · ADC-Hardwaretrim: ${result.calibration?.source || '—'}`} · Zeitachse pro Durchlauf, keine zeitliche Streckung.`;
            const showLoad = result.loadProfile || result.loadProfileSkipped;
            const plots = document.createElement('div'); plots.className = 'scan-plots'; if(result.switching!==false)plots.append(chart);
            if(showLoad){const loadPlot=document.createElement('div');loadPlot.innerHTML=ESPIO.loadProfileHTML(result);plots.append(loadPlot);}
            if(result.stepResponse){const stepPlot=document.createElement('div');stepPlot.innerHTML=ESPIO.stepResponseHTML(result);plots.append(stepPlot);}
            detail.append(note, plots);if(result.switching!==false)detail.append(times);
        }
        const source = document.createElement('p');
        source.className = scanMetadata?.simulation ? 'simulation-label' : '';
        source.textContent = `${scanMetadata?.simulation ? 'SIMULATION · keine Hardwaremessung' : 'Hardwaremessung'} · ${scanMetadata?.chip} · ${scanResults.some(result => result.measurement === 'adc') ? 'ADC raw 0–4095 / GPIO 0–1; ADC nicht spannungskalibriert.' : 'GPIO 0/1 · ohne ADC-Messung.'} Pull- und OUT-Werte getrennt.`;
        $('scan-results').replaceChildren(source, table);
        renderPinScope();
    }
    async function startScan() {
        if (!controller || busy || operation || scanAbort) return;
        const method = 'sweep';
        const ids = scanTargets(); if (!ids.length) return;
        const current = controller;
        scanMetadata = { chip: chip.id, board: board.id, simulation: session === 'demo', capturedAt: new Date().toISOString(), loadProfile: $('scan-load-profile').checked, switching:$('scan-switching').checked, stepResponse:$('scan-step-response').checked,stepOptions:readStepOptions() };
        scanAbort = new AbortController(); scanResults = []; operation = true; updateControls();
        $('scan-results').replaceChildren(); $('pin-scope').hidden = true; lastPinScope = null;
        $('scan-progress').textContent = 'Polling anhalten, Scan vorbereiten …';
        let lastStage = '';
        try {
            await current.scanUsage(ids, { method, settleMs: Number($('scan-settle').value), loadProfile: scanMetadata.loadProfile, switching:scanMetadata.switching,stepResponse:scanMetadata.stepResponse,stepOptions:scanMetadata.stepOptions,signal: scanAbort.signal,
                onPhase: (id, phase, { attempt = 1, maxAttempts = 4 } = {}) => {
                    const stage = phase.replace(/ (low|high|return-low|idle|observe)$/, '').replace(/^pull$/, 'Internal pulls').replace(/^idle$/, 'High-Z').replace(/^observe$/, 'Observe only').replace(/^drive /, 'Drive strength ');
                    const message = t(`Measuring GPIO${id}: ${stage} (attempt ${attempt} of ${maxAttempts})...`);
                    if (message === lastStage) return;
                    lastStage = message;
                    $('scan-state').textContent = `GPIO${id} · ${t(stage)}`;
                    $('scan-progress').textContent = message;
                },
                onResult: result => { scanResults.push(result); }
            });
            $('scan-state').textContent = 'FERTIG';
            $('scan-progress').textContent = `${scanResults.length} Pin(s) getestet. Vorherige Pin-Konfiguration wiederhergestellt.`;
            status(`${session === 'demo' ? 'DEMO / SIMULATION · ' : ''}Usage-Scan abgeschlossen. Ergebnisse sind Reaktionshinweise, kein Nachweis der Pinrichtung.`);
        } catch (error) {
            if (error.name === 'AbortError') {
                $('scan-state').textContent = 'ABGEBROCHEN';
                $('scan-progress').textContent = 'Scan abgebrochen. Getesteter Pin wurde wiederhergestellt.';
            } else {
                $('scan-state').textContent = 'FEHLER'; $('scan-progress').textContent = error.message || String(error);
                await failure(error);
            }
        } finally {
            scanAbort = null; operation = false; sampleTimes = []; updateControls();
            renderScanResults();
        }
    }
    async function changeReadMode(mode) {
        if (!controller || busy || operation) return;
        const current = controller, resume = current.running;
        operation = true; updateControls();
        try {
            await current.pause(); await current.setReadMode(mode);
            sampleTimes = []; lastPoll = null;
            if (resume) current.start(Number($('interval').value));
            status(`${session === 'demo' ? 'DEMO / SIMULATION · ' : ''}${mode === 'adc' ? 'ADC-Modus aktiv: Kanäle werden sequenziell gelesen. Rohwerte 0–4095; tatsächliche Rate pro ausgewähltem Pin beachten.' : 'Digitale GPIO-Messung aktiv. ADC-Register wiederhergestellt.'}`);
        } catch (error) { await failure(error); }
        finally { operation = false; updateControls(); }
    }

    function canvasContext(canvas) {
        const rect = canvas.getBoundingClientRect();
        const scale = Math.min(devicePixelRatio || 1, 2);
        const width = Math.round(rect.width * scale), height = Math.round(rect.height * scale);
        if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
        const context = canvas.getContext('2d'); context.setTransform(scale, 0, 0, scale, 0, 0);
        context.clearRect(0, 0, rect.width, rect.height);
        return { context, width: rect.width, height: rect.height };
    }
    function plot(context, history, t, x, y, width, height, detail = false, analog = false, period = 20) {
        context.save(); context.beginPath(); context.rect(x, y, width, height); context.clip();
        context.strokeStyle = '#293740'; context.lineWidth = .6;
        for (const fraction of [.2, .8]) { context.beginPath(); context.moveTo(x, y + height * fraction); context.lineTo(x + width, y + height * fraction); context.stroke(); }
        if (!history) { context.restore(); return; }
        history.prune(t);
        const gap = Math.max(Number($('interval').value) * 4, period * 3, 150);
        const opacity = context.createLinearGradient(x, y, x + width, y);
        // Both edges fade; the most recent sample is slightly inset at the right.
        const stroke = (key, rgb, lineWidth) => {
            opacity.addColorStop(0, `rgba(${rgb},0)`);
            opacity.addColorStop(.22, `rgba(${rgb},0.65)`);
            opacity.addColorStop(.82, `rgba(${rgb},1)`);
            opacity.addColorStop(1, `rgba(${rgb},0.12)`);
            context.strokeStyle = opacity; context.lineWidth = lineWidth; context.beginPath();
            let previous = null;
            for (const sample of history.samples) {
                const value = sample[key];
                if (value === null) {
                    if (key === 'drive') previous = null;
                    continue;
                }
                const px = x + (sample.t - (t - 1000)) / 1000 * width;
                const py = y + (value ? .2 : .8) * height;
                if (!previous || sample.t - previous.t > gap) context.moveTo(px, py);
                else { context.lineTo(px, previous.py); context.lineTo(px, py); }
                previous = { t: sample.t, py };
            }
            if (previous && t - previous.t <= gap) context.lineTo(x + width, previous.py);
            context.stroke();
        };
        // Draw the requested value wider, so overlapping readback stays visible.
        stroke('drive', '255,119,134', detail ? 4 : 3.4);
        // A separate gradient prevents the red trace's stops changing green.
        context.restore();
        context.save(); context.beginPath(); context.rect(x, y, width, height); context.clip();
        const green = context.createLinearGradient(x, y, x + width, y);
        green.addColorStop(0, 'rgba(104,232,165,0)'); green.addColorStop(.22, 'rgba(104,232,165,.65)'); green.addColorStop(.82, '#68e8a5'); green.addColorStop(1, 'rgba(104,232,165,.12)');
        context.strokeStyle = green; context.lineWidth = detail ? 1.7 : 1.4; context.beginPath();
        let previous = null;
        for (const sample of history.samples) {
            if (sample.breakRead) { previous = null; continue; }
            if (sample.read === null) continue;
            const px = x + (sample.t - (t - 1000)) / 1000 * width, py = y + (.8 - Math.max(0, Math.min(1, sample.read)) * .6) * height;
            if (!previous || sample.t - previous.t > gap) context.moveTo(px, py);
            else { if (!analog) context.lineTo(px, previous.py); context.lineTo(px, py); }
            previous = { t: sample.t, py };
        }
        if (previous && t - previous.t <= gap) context.lineTo(x + width, previous.py);
        context.stroke(); context.restore();
    }
    function frame(t) {
        renderedFrame = requestAnimationFrame(frame);
        if (scanAbort || document.hidden || t - lastFrame < 30) return;
        lastFrame = t;
        const map = canvasContext($('map-traces'));
        const sx = map.width / 1000, sy = map.height / mapHeight;
        for (const pin of layout) {
            const state = controller?.pins.get(pin.id);
            plot(map.context, state?.history, t, pin.x * sx, pin.y * sy, pin.width * sx, pin.height * sy, false, isAnalog(), state?.samplePeriod || 20);
        }
        const detail = canvasContext($('detail-trace'));
        const selectedState = controller?.pins.get(selectedPin);
        plot(detail.context, selectedState?.history, t, 8, 12, detail.width - 16, detail.height - 24, true, isAnalog(), selectedState?.samplePeriod || 20);
        if (t - lastUI > 100) {
            lastUI = t; updateMapState(); updateInspector(); renderPinScope();
            if (controller) {
                const count = sampleTimes.length;
                const hz = count > 1 ? (count - 1) * 1000 / (sampleTimes[count - 1] - sampleTimes[0]) : 0;
                const last = isAnalog() ? selectedState?.lastRead : lastPoll;
                const age = last == null ? null : Math.round(t - last);
                const adcCount = [...controller.pins.keys()].filter(id => adcChannel(id)).length;
                const captureTime = controller.transport.supports?.('CAPTURE') && Number.isFinite(controller.captureDurationUs) ? ` · ${controller.captureDurationUs} µs Gerät / Scan` : '';
                $('sampling').textContent = `${session === 'demo' ? 'SIMULIERT · ' : ''}${controller.running ? '●' : 'Ⅱ'} ${hz.toFixed(1)} Samples/s${isAnalog() ? ` an GPIO${selectedPin} · ${adcCount} ADC-Kanäle` : ` · ${controller.pins.size} Pins`}${captureTime}${age == null ? '' : ` · ${age} ms alt`}`;
            } else $('sampling').textContent = 'Vorschau · keine Messwerte';
        }
    }

    for (const config of Object.values(chips)) $('preview-chip').add(new Option(config.name, config.id));
    function closeConnectionMenu() { $('connection-menu').hidden = true; $('connection-options').setAttribute('aria-expanded', 'false'); }
    $('connection-options').addEventListener('click', () => { const open = $('connection-menu').hidden; $('connection-menu').hidden = !open; $('connection-options').setAttribute('aria-expanded', String(open)); });
    document.addEventListener('click', event => { if (!event.target.closest('.connect-control')) closeConnectionMenu(); });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && !$('connection-menu').hidden) { closeConnectionMenu(); $('connection-options').focus(); } });
    for (const input of document.querySelectorAll('[name="connection-baud"]')) input.addEventListener('change', () => { if (input.checked && session === 'offline') { $('baud').value = input.value; updateControls(); } });
    $('connect').addEventListener('click', () => { closeConnectionMenu(); if (reconnect?.state === 'waiting') cancelReconnect(); else if (session === 'offline') connect(); else $('disconnect').click(); });
    $('load-accelerated').addEventListener('click', loadAccelerated);
    $('demo').addEventListener('click', demo);
    $('disconnect').addEventListener('click', async () => {
        if (busy) return; busy = true; updateControls();
        try { await shutdown(); status('Getrennt. Bei Hardware: Neustart der vorhandenen Firmware angefordert.'); }
        catch (error) { status(`Trennen fehlgeschlagen: ${error.message || error}`, 'error'); }
        finally { busy = false; updateControls(); }
    });
    $('preview-chip').addEventListener('change', () => {
        if (session !== 'offline' || busy) return;
        chip = chips[$('preview-chip').value]; board = availableBoards()[0];
        clearScan();
        selectedPin = board.pins.find(pin => pin.gpio !== null && !pinReason(pin.gpio))?.gpio ?? 0;
        planned = null; peripheral = 'gpio'; catalog = null; ++catalogRequest;
        renderDevices(); renderMap(); renderFunctions(); renderPeripherals(); updateInspector(); renderCatalog();
        status(`${chip.name} · Vorschau. Hardware wird beim Verbinden automatisch erkannt.`);
    });
    $('pin-function').addEventListener('change', () => {
        const value = $('pin-function').value;
        if (value === 'input' || value === 'output') { planned = null; changePin(value, controller?.pins.get(selectedPin)?.pull || 'none'); }
        else { planned = value; updateInspector(); }
    });
    const pinMode = () => controller?.pins.get(selectedPin)?.mode === 'output' ? 'output' : 'input';
    $('pin-pull').addEventListener('change', () => changePin(pinMode(), $('pin-pull').value));
    $('pin-drive').addEventListener('change', () => changePin(pinMode(), controller?.pins.get(selectedPin)?.pull || 'none', Number($('pin-drive').value)));
    $('set-low').addEventListener('click', () => changeLevel(selectedPin, 0));
    $('set-high').addEventListener('click', () => changeLevel(selectedPin, 1));
    $('pause').addEventListener('click', async () => {
        if (!controller || busy || operation) return;
        operation = true; updateControls();
        try {
            if (controller.running) { await controller.pause(); status('Messung pausiert. Ausgangspegel bleiben aktiv.'); }
            else { sampleTimes = []; controller.start(Number($('interval').value)); status(`${session === 'demo' ? 'DEMO / SIMULATION · ' : ''}Messung fortgesetzt.`); }
        } finally { operation = false; updateControls(); }
    });
    $('interval').addEventListener('change', async () => {
        if (!controller || busy || operation) return;
        operation = true; const wasRunning = controller.running; updateControls();
        try { await controller.pause(); controller.interval = Number($('interval').value); sampleTimes = []; if (wasRunning) controller.start(controller.interval); }
        finally { operation = false; updateControls(); }
    });
    $('read-mode').addEventListener('change', () => changeReadMode($('read-mode').value));
    $('scan-start').addEventListener('click', startScan);
    $('scan-cancel').addEventListener('click', () => { scanAbort?.abort(); $('scan-progress').textContent = 'Abbruch angefordert; laufenden Zugriff beenden und Pin wiederherstellen …'; });
    for (const id of ['scan-target', 'scan-load-profile','scan-switching','scan-step-response','step-max','step-settle','step-repeats','step-min']) $(id).addEventListener('change', updateScanControls);
    $('scan-export').addEventListener('click', () => {
        const data = { format: 'esp-io-usage-scan-v3', ...scanMetadata, rawMax: 4095, calibrated: false, results: scanResults };
        const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
        const link = document.createElement('a'); link.href = url; link.download = `usage-scan-${chip.id}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    for (const role of sdRoles) $(`sd-${role}`).addEventListener('change', () => {
        if (sdHost?.ready || busy || operation) return;
        sdDraft().pins[role] = $(`sd-${role}`).value === '' ? null : Number($(`sd-${role}`).value);
        updateSDControls(); updateMapState();
    });
    $('sd-width').addEventListener('change', () => { sdDraft().width = Number($('sd-width').value); updateSDControls(); });
    $('sd-clock').addEventListener('change', () => { if (sdHost?.ready || busy || operation) return; sdDraft().clockHz = Number($('sd-clock').value); updateSDControls(); });
    $('ldo4-apply').addEventListener('click', () => changeLDO4($('ldo4-mode').value));
    $('ldo4-refresh').addEventListener('click', () => changeLDO4());
    $('sd-board-preset').addEventListener('click', () => {
        if (sdHost?.ready || busy || operation || !board.sd) return;
        Object.assign(sdDraft(), { pins: { ...board.sd.pins } });
        renderSD(); updateMapState();
    });
    for (const [key, spec] of Object.entries(sdCommands)) $('sd-command').add(new Option(spec.name, key));
    $('sd-command').value = 'cmd13'; sdCommandArgument();
    $('sd-command').addEventListener('change', sdCommandArgument);
    for (const [id, action] of [['sd-apply', 'apply'], ['sd-release', 'release'], ['sd-identify', 'identify'], ['sd-send', 'send']]) $(id).addEventListener('click', () => sdAction(action));
    $('sd-cancel').addEventListener('click', () => { sdAbort?.abort(); $('sd-progress').textContent = 'Abbruch angefordert; laufenden Registerzugriff und Freigabe abwarten …'; updateSDControls(); });
    $('sd-clear').addEventListener('click', () => { sdLog = []; renderSDLog(); });
    for (const id of ['sd-download-start', 'sd-download-end']) $(id).addEventListener('input', updateSDControls);
    $('sd-download-all').addEventListener('click', () => { $('sd-download-start').value = '0'; $('sd-download-end').value = 'max'; updateSDControls(); });
    $('sd-download-size').addEventListener('click', () => {
        if (busy || operation) return;
        try {
            const text = $('sd-download-start').value.trim();
            if (!/^\d+$/.test(text)) throw new Error('Startsektor als ganze Zahl eingeben.');
            const start = Number(text), end = start + Number($('sd-download-mib').value) * 2048 - 1;
            ESPIO.sectorRange(sdHost?.card, start, end);
            $('sd-download-end').value = String(end); updateSDControls();
        } catch (error) { $('sd-download-status').textContent = error.message; }
    });
    $('sd-download').addEventListener('click', downloadSD);
    $('sd-download-cancel').addEventListener('click', () => { sdAbort?.abort(); updateSDControls(); });
    $('catalog-details').addEventListener('toggle', () => { if ($('catalog-details').open) loadCatalog(); });
    $('register-filter').addEventListener('input', renderCatalog);
    $('register-block').addEventListener('change', renderCatalog);
    window.addEventListener('pagehide', () => {
        // Browser teardown is not a reliable place for asynchronous serial I/O.
        // Stop polling immediately; use the explicit disconnect action for reset.
        cancelAnimationFrame(renderedFrame);
        scanAbort?.abort();
        sdAbort?.abort();
        i2cPanel.abort();
        if (controller) { controller.running = false; clearTimeout(controller.timer); }
    });
    window.addEventListener('esp-i18n-change', () => { renderDevices(); updateInspector(); updateMapState(); renderSDCard(); });
    renderDevices(); renderMap(); renderFunctions(); renderPeripherals(); updateControls();
    if (!navigator.serial) status('Hardwarezugriff benötigt Chrome/Edge mit Web Serial. Die Vorschau und Demo sind verfügbar.');
    requestAnimationFrame(frame);
})();
