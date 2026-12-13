# IO-Lab Extensions

Eine Extension ist eine JS-Datei, die `module.exports` setzt. Sie läuft mit vollem Zugriff auf die Seite – nur vertrauenswürdige Dateien laden (Beim Laden von Platte kommt eine Rückfrage).

```js
module.exports = {
    id: 'my-ext', name: 'Meine Extension', version: '1.0', description: '…',
    interfaces: [{ id: 'bus', kinds: ['i2c'], label: 'Bus', optional: false }],
    gpios: [{ id: 'led', label: 'LED', mode: 'output', pull: 'none', level: 0, optional: false, hint: '' }],
    async load(api) { /* UI und Logik aufbauen */ },
    unload(api) { /* optional, zusätzliche Aufräumarbeiten */ }
};
```

- `interfaces`: benötigte, im Lab vorkonfigurierte Schnittstellen (`i2c`, `spi`, `rmt`, `pwm`). Gibt es genau eine passende, wird sie automatisch gewählt, sonst wählt der Nutzer in der Extension-Karte.
- `gpios`: zusätzliche Pins, die der Nutzer in der Karte zuordnet. Belegte Pins werden nicht doppelt angeboten.
- Ohne Anforderungen startet die Extension sofort beim Laden.

## API (`api`)

| Eintrag | Bedeutung |
|---|---|
| `esp` | `chip`, `board`, `session`, `pins`, `capabilities`, `identity` |
| `gpios.<id>` | deklarierter Pin: `configure`, `write`, `read`, `release` |
| `gpio(pin)` | beliebigen freien Pin anfordern |
| `interfaces.<id>` | `{kind, host, label, config}` |
| `i2c`, `spi`, `rmt`, `pwm` | Host der gewählten Schnittstelle |
| `controller`, `registers` | Roh-Zugriff auf GPIO-Controller / Register |
| `signal` | AbortSignal, wird beim Stoppen ausgelöst |
| `run(task)` | Aufgabe seriell mit den Lab-Operationen ausführen |
| `sleep(ms)`, `util`, `log(msg)` | Hilfsfunktionen |
| `ui.block(title)` | eigener UI-Block |

Block-Helfer: `row()`, `text()`, `button(label, fn, {primary, raw})`, `field(label, {value, type, options, width})`, `output()`, `table(headers)`, `progress()`, `setStatus()`, `setTitle()`, `remove()`.

Beim Stoppen/Entladen werden Blöcke entfernt und belegte GPIOs wieder auf Eingang gestellt.

## Beispiele

`gpio-blink.js`, `i2c-analyzer.js` (Scan, Registermap), `lattice-machxo2.js` (MachXO2 wahlweise per I²C oder Slave-SPI; Config-Flash programmieren, SRAM-Laden nur I²C und experimentell), `ws2812.js` (WS2812/SK6812 3ch/4ch über RMT). Beispiele werden per HTTP geladen (nicht über `file://`).

### I²C Scanner

`i2c-scanner.js` sucht direkt auf GPIOs. Ein vorkonfigurierter I²C-Port ist dafür nicht nötig. Aktive Ports behalten ihre Pins. Die Vorauswahl entspricht „Alle verfügbaren GPIOs“ im Usage-Scan, eingeschränkt auf freie, ausgangsfähige Pins. Reservierte Ausgänge sind nur einzeln zuschaltbar. Der Test schaltet Leitungen aktiv und kann z. B. Reset, Flash oder die USB-Verbindung beeinflussen.

Mit dem aktuellen RAM-Stub und digitaler GPIO-Messung prüft „Busse suchen“ jeden gewählten Pin als SCL. Die übrigen Pins senden dieselbe Schreibadresse parallel per Open Drain. Der Scanner prüft 0x03–0x77 ohne Nutzdaten und bestätigt jedes ACK separat auf dem jeweiligen Paar. Anschließend stellt der Scanner die Pinregister wieder her, wartet 250 ms und prüft auf jedem Paar mit mindestens einem ACK erneut alle 117 Adressen mit langsamerem GPIO-Takt. Das gilt auch bei fehlgeschlagener Einzelbestätigung. Bei N Pins und K Kandidaten sind das im Normalfall 117 × (N + K) Adressversuche zuzüglich Einzelbestätigungen.

**Adaptiv** ersetzt Bisect und benötigt einen RAM-Stub mit `I2C_DISCOVER_GROUP`. Für 4–20 ausdrücklich freigegebene GPIOs sucht der Modus mit parallelen SCL- und SDA-Gruppen und statischen LOW/HIGH-Gruppen. Jede Testkonfiguration prüft Adressen von `0x03` bis `0x77`, sofern die Leitung benutzbar ist. Nach einem reproduzierbaren, eindeutigen SDA-ACK verkleinert die Suche die SCL-Gruppe und identifiziert bis zu zwei erforderliche Steuerleitungen, indem sie Gruppen relativ zur funktionierenden Einstellung invertiert. Gefundene Steuerleitungen bleiben während weiterer Tests auf dem aktiven Pegel. Ihre Reihenfolge hat keine Bedeutung.

Open Drain zieht LOW aktiv; für HIGH wird der Pin mit Pull-up freigegeben. Die Suche setzt keine gerätespezifischen Reset- oder Einschaltfolgen voraus. Ein gehaltenes Signal, mehrere antwortende SDA-Leitungen oder nicht reproduzierbare Antworten können eine eindeutige Zuordnung verhindern. Der Scanner meldet diese Fälle ausdrücklich und stellt die Pinregister auch bei Abbruch wieder her.

Abbrechen beendet den Scan nach dem laufenden Paket. Der Hardware-Scan bleibt separat im I²C-Block verfügbar.

Die Liste gruppiert bestätigte Adressen nach SCL und SDA. Modellnamen sind Adresshinweise. Gleich adressierte Geräte am selben Bus sind nicht unterscheidbar. Dauerhaft niedrige Leitungen, Schaltungen mit Multiplexern und Geräte ohne Antwort auf Schreibadressen können unentdeckt bleiben. Für die weitere Untersuchung kann man ein gefundenes Paar im I²C-Block aktivieren und im I²C Analyzer prüfen.

### Sensorerkennung im I²C Analyzer

GPIO-Scanner, Port-Scan und Analyzer verwenden die Adresshinweise aus `i2c-registers.js`. Die Spalte „Mögliche Geräte“ enthält Beispiele für die jeweilige Adresse. Der Analyzer prüft zusätzlich Registersignaturen und nennt die gelesenen IDs. Teilen sich Modelle dieselbe Kennung, bleibt die Modellgruppe sichtbar. Einige ältere Profile nutzen Plausibilitätsprüfungen, die in der Trefferzeile beschrieben sind.

Bei genau einem Treffer wählt „Automatisch“ dessen Registerkarte. Für die neuen Profile lesen leere Start- und Endfelder die benannten Register. Für einen eigenen Bereich beide Grenzen in Hex eintragen. Ohne eindeutige Zuordnung lässt sich die Registerkarte manuell wählen.

Ein neues Sensorprofil in `i2cSensorProfiles` ergänzt auch die Adresshinweise. Die Prüfliste enthält pro Register Adresse, erwarteten Wert und optional eine Maske. Die Breite 2 steht für MSB zuerst. Beispiele für die verwendeten Kennungen sind [MCP9808](https://ww1.microchip.com/downloads/en/DeviceDoc/25095A.pdf), [OPT3001](https://www.ti.com/lit/ds/symlink/opt3001.pdf), [INA260](https://www.ti.com/lit/ds/symlink/ina260.pdf) und [BMP390](https://www.bosch-sensortec.com/media/boschsensortec/downloads/datasheets/bst-bmp390-ds002.pdf).

### WS2812 / SK6812

Ein Klick öffnet den Editor. Ohne RMT ist die Farbvorschau lokal. Mit RMT aktiviert die GPIO-Auswahl den gemeinsamen TX-Kanal mit 20 MHz und Ruhepegel LOW. Beim Wechsel wird der alte GPIO freigegeben. Eine laufende Animation wechselt mit dem nächsten Bild, ein statisches Bild lässt sich mit „Senden“ erneut ausgeben. Der bisherige Streifen behält seine letzte Farbe. Bei Bedarf vorher „Alle aus“ senden. Der Ausgang bleibt nach dem Stoppen im RMT-Block verfügbar und lässt sich dort freigeben.

Bei optionalen Schnittstellen blendet `runtime: true` die statische Auswahl aus, wenn die Extension diese selbst anbietet. Mit `preview: true` kann eine Extension auch ohne Controller starten. Dann ist `api.controller` null. `api.rmtOutput.pins()` liefert freie Ausgänge und den aktiven RMT-Pin, `current()` den aktuellen Host. `await api.run(() => api.rmtOutput.select(pin))` richtet den Ausgang ein. `api.ui.gpioOption(id)` erzeugt eine Option mit Board-Hinweisen. `api.ui.onRefresh(fn)` registriert eine Funktion zum Abgleich mit dem Peripherie-Block.
