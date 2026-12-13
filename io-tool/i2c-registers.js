(function (root) {
    'use strict';
    const isI2CScanError = error => !!error.response && [4, 5].includes(error.response.status ?? error.status);
    function registerScanOptions({ bits = 8, endian = 'BE', start = '0', end = '255', readLength = 1 } = {}) {
        const number = value => {
            const text = String(value).trim();
            if (!/^(?:0x[\da-f]+|\d+)$/i.test(text)) throw new Error('Registeradresse als Dezimalzahl oder 0x-Hexzahl eingeben.');
            return BigInt(text);
        };
        if (!Number.isInteger(bits) || bits < 1 || bits > 64 || !['BE', 'LE'].includes(endian) || !Number.isInteger(readLength) || readLength < 1 || readLength > 32) throw new Error('Adressbits 1–64, BE/LE und 1–32 Lesebytes wählen.');
        const first = number(start), last = number(end), max = (1n << BigInt(bits)) - 1n;
        if (last < first || last > max || last - first >= 4096n) throw new Error('Registerbereich muss zur Bitbreite passen und höchstens 4096 Register enthalten.');
        return { bits, endian, first, last, readLength, bytes: Math.ceil(bits / 8) };
    }
    function encodeI2CRegister(value, bits, endian) {
        if (typeof value !== 'bigint') value = BigInt(value);
        if (!Number.isInteger(bits) || bits < 1 || bits > 64 || !['BE', 'LE'].includes(endian) || value < 0n || value >= (1n << BigInt(bits))) throw new Error('Ungültige Registeradresse.');
        const bytes = new Uint8Array(Math.ceil(bits / 8));
        for (let i = 0; i < bytes.length; ++i) bytes[endian === 'LE' ? i : bytes.length - i - 1] = Number(value >> BigInt(i * 8) & 255n);
        return bytes;
    }
    async function scanI2CRegisters(host, address, options, { signal, onRow = () => {} } = {}) {
        const o = registerScanOptions(options);
        if (host.info && o.readLength > host.info[5]) throw new Error(`RX-FIFO: maximal ${host.info[5]} Lesebytes.`);
        let count = 0;
        for (let register = o.first; register <= o.last; ++register) {
            if (signal?.aborted) throw new DOMException('Register-Scan abgebrochen.', 'AbortError');
            const row = { register, write: encodeI2CRegister(register, o.bits, o.endian), read: new Uint8Array(), error: '' };
            try { row.read = await host.transfer(address, row.write, o.readLength, signal); }
            catch (error) { row.error = error.message; if (!isI2CScanError(error)) { onRow(row); throw error; } }
            onRow(row); count++;
        }
        return count;
    }
    // Each check is [register, expected, optional mask]. Multiple checks must
    // all match. Word registers are read MSB first, including the vendor ID.
    const addresses = (first, count) => Array.from({ length: count }, (_, i) => first + i);
    const power = addresses(0x40, 16);
    const ti = (id, vendor = 0xFE) => [[vendor, 0x5449], [vendor + 1, id, vendor === 0xFE ? 0xFFF0 : 0xFFFF]];
    const pressure = [0x76, 0x77], imu = [0x68, 0x69];
    const axes = { 0x28: 'OUT_X_L', 0x29: 'OUT_X_H', 0x2A: 'OUT_Y_L', 0x2B: 'OUT_Y_H', 0x2C: 'OUT_Z_L', 0x2D: 'OUT_Z_H' };
    const barometer = { 0x0F: 'WHO_AM_I', 0x27: 'STATUS_REG', 0x28: 'PRESS_OUT_XL', 0x29: 'PRESS_OUT_L', 0x2A: 'PRESS_OUT_H', 0x2B: 'TEMP_OUT_L', 0x2C: 'TEMP_OUT_H' };
    const bmp3 = { 0: 'CHIP_ID', 1: 'REV_ID', 2: 'ERR_REG', 3: 'STATUS', 4: 'PRESS_XLSB', 7: 'TEMP_XLSB', 0x1B: 'PWR_CTRL', 0x1C: 'OSR', 0x1D: 'ODR' };
    const tiIds = { 0xFE: 'Manufacturer ID', 0xFF: 'Device ID' };
    function sensor(name, addresses, checks, regs, width = 1) {
        const keys = Object.keys(regs).map(Number);
        return { name, addresses, width, regs, checks, burst: false, range: [Math.min(...keys), Math.max(...keys)] };
    }
    const i2cSensorProfiles = [
        sensor('BMP085 / BMP180', [0x77], [[0xD0, 0x55]], { 0xD0: 'CHIP_ID', 0xF4: 'CTRL_MEAS', 0xF6: 'OUT_MSB', 0xF7: 'OUT_LSB' }),
        sensor('BMP388', pressure, [[0, 0x50]], bmp3),
        sensor('BMP390', pressure, [[0, 0x60]], bmp3),
        sensor('BME680 / BME688', pressure, [[0xD0, 0x61]], { 0x1D: 'MEAS_STATUS_0', 0x72: 'CTRL_HUM', 0x74: 'CTRL_MEAS', 0x75: 'CONFIG', 0xD0: 'CHIP_ID', 0xF0: 'VARIANT_ID' }),
        sensor('LPS25H / LPS25HB', [0x5C, 0x5D], [[0x0F, 0xBD]], { ...barometer, 0x20: 'CTRL_REG1' }),
        sensor('LPS22HB', [0x5C, 0x5D], [[0x0F, 0xB1]], { ...barometer, 0x10: 'CTRL_REG1' }),
        sensor('LPS22HH', [0x5C, 0x5D], [[0x0F, 0xB3]], { ...barometer, 0x10: 'CTRL_REG1' }),
        sensor('HTS221', [0x5F], [[0x0F, 0xBC]], { 0x0F: 'WHO_AM_I', 0x20: 'CTRL_REG1', 0x27: 'STATUS_REG', 0x28: 'HUMIDITY_OUT_L', 0x29: 'HUMIDITY_OUT_H', 0x2A: 'TEMP_OUT_L', 0x2B: 'TEMP_OUT_H' }),
        sensor('CCS811', [0x5A, 0x5B], [[0x20, 0x81]], { 0: 'STATUS', 1: 'MEAS_MODE', 0x20: 'HW_ID', 0x21: 'HW_VERSION' }),
        sensor('ADXL345 / ADXL343', [0x1D, 0x53], [[0, 0xE5]], { 0: 'DEVID', 0x2C: 'BW_RATE', 0x2D: 'POWER_CTL', 0x31: 'DATA_FORMAT', 0x32: 'DATAX0', 0x34: 'DATAY0', 0x36: 'DATAZ0' }),
        sensor('LIS3DH / LIS2DH12', [0x18, 0x19], [[0x0F, 0x33]], { 0x0F: 'WHO_AM_I', 0x20: 'CTRL_REG1', 0x23: 'CTRL_REG4', ...axes }),
        sensor('LIS2DW12', [0x18, 0x19], [[0x0F, 0x44]], { 0x0F: 'WHO_AM_I', 0x20: 'CTRL1', 0x25: 'CTRL6', ...axes }),
        sensor('LIS3MDL', [0x1C, 0x1E], [[0x0F, 0x3D]], { 0x0F: 'WHO_AM_I', 0x20: 'CTRL_REG1', 0x22: 'CTRL_REG3', ...axes }),
        sensor('LIS2MDL', [0x1E], [[0x4F, 0x40]], { 0x4F: 'WHO_AM_I', 0x60: 'CFG_REG_A', 0x67: 'STATUS_REG', 0x68: 'OUTX_L', 0x6A: 'OUTY_L', 0x6C: 'OUTZ_L' }),
        sensor('HMC5883L', [0x1E], [[0x0A, 0x48], [0x0B, 0x34], [0x0C, 0x33]], { 0: 'CONFIG_A', 1: 'CONFIG_B', 2: 'MODE', 0x0A: 'ID_A', 0x0B: 'ID_B', 0x0C: 'ID_C' }),
        sensor('BMI160', imu, [[0, 0xD1]], { 0: 'CHIP_ID', 2: 'ERR_REG', 3: 'PMU_STATUS', 0x40: 'ACC_CONF', 0x42: 'GYR_CONF' }),
        sensor('BMI270', imu, [[0, 0x24]], { 0: 'CHIP_ID', 2: 'ERR_REG', 3: 'STATUS', 0x40: 'ACC_CONF', 0x42: 'GYR_CONF' }),
        sensor('ICM-20948', imu, [[0, 0xEA]], { 0: 'WHO_AM_I', 6: 'PWR_MGMT_1', 7: 'PWR_MGMT_2', 0x7F: 'REG_BANK_SEL' }),
        sensor('BNO055', [0x28, 0x29], [[0, 0xA0]], { 0: 'CHIP_ID', 1: 'ACC_ID', 2: 'MAG_ID', 3: 'GYR_ID', 0x35: 'CALIB_STAT', 0x3D: 'OPR_MODE' }),
        sensor('APDS-9960', [0x39], [[0x92, 0xAB]], { 0x80: 'ENABLE', 0x92: 'ID', 0x93: 'STATUS', 0x94: 'CDATAL', 0x9C: 'PDATA' }),
        sensor('TSL2591', [0x29], [[0xB2, 0x50]], { 0xA0: 'ENABLE', 0xA1: 'CONTROL', 0xB2: 'ID', 0xB3: 'STATUS', 0xB4: 'C0DATAL', 0xB6: 'C1DATAL' }),
        sensor('LTR-390', [0x53], [[6, 0xB2]], { 0: 'MAIN_CTRL', 4: 'MEAS_RATE', 5: 'GAIN', 6: 'PART_ID', 7: 'MAIN_STATUS' }),
        sensor('MAX30102 / MAX30105', [0x57], [[0xFF, 0x15]], { 9: 'MODE_CONFIG', 0x0A: 'SPO2_CONFIG', 0xFE: 'REV_ID', 0xFF: 'PART_ID' }),
        sensor('MCP9808', addresses(0x18, 8), [[6, 0x0054], [7, 0x0400, 0xFF00]], { 1: 'CONFIG', 5: 'Ambient temperature', 6: 'Manufacturer ID', 7: 'Device ID / revision' }, 2),
        sensor('OPT3001', addresses(0x44, 4), ti(0x3001, 0x7E), { 0: 'Result', 1: 'Configuration', 2: 'Low limit', 3: 'High limit', 0x7E: 'Manufacturer ID', 0x7F: 'Device ID' }, 2),
        sensor('HDC1080', [0x40], [[0xFE, 0x5449], [0xFF, 0x1050]], { 2: 'Configuration', ...tiIds }, 2),
        sensor('INA260', power, ti(0x2270), { 0: 'Configuration', 1: 'Current', 2: 'Bus voltage', 3: 'Power', ...tiIds }, 2),
        sensor('INA3221', addresses(0x40, 4), ti(0x3220), { 0: 'Configuration', 1: 'Shunt 1', 2: 'Bus 1', 3: 'Shunt 2', 4: 'Bus 2', 5: 'Shunt 3', 6: 'Bus 3', ...tiIds }, 2)
    ];

    // Address-only candidates include command-based devices without a fixed ID register.
    const hints = new Map();
    function hint(ids, names) {
        for (const address of ids) {
            if (!hints.has(address)) hints.set(address, new Set());
            for (const name of names.split(' / ')) hints.get(address).add(name);
        }
    }
    hint([0x0C], 'AK8963 (MPU-9250)');
    hint([0x0D], 'QMC5883L');
    hint([0x20, 0x27], 'PCF8574 / MCP23017');
    hint([0x23, 0x5C], 'BH1750');
    hint([0x29], 'VL53L0X / VL53L1X / TCS34725 / TCS34727');
    hint([0x34], 'AXP192 / AXP2101');
    hint([0x36], 'MAX17048 / AS5600');
    hint([0x38], 'AHT10 / AHT20 / FT6x36 / PCF8574A');
    hint([0x39], 'TSL2561');
    hint([0x3C, 0x3D], 'SSD1306/SH1106 OLED');
    hint([0x40], 'PCA9685 / Si7021 / HTU21D / MachXO2');
    hint([0x44, 0x45], 'SHT3x');
    hint([0x44, 0x45, 0x46], 'SHT4x');
    hint(addresses(0x48, 4), 'ADS1115 / ADS1015 / TMP117');
    hint(addresses(0x48, 8), 'LM75');
    hint(power, 'INA219 / INA226');
    hint(addresses(0x50, 8), 'EEPROM 24Cxx');
    hint([0x51], 'PCF8563');
    hint([0x58], 'SGP30');
    hint([0x59], 'SGP40 / SGP41');
    hint([0x5A], 'MLX90614');
    hint([0x60], 'MCP4725 / Si5351');
    hint([0x61], 'SCD30');
    hint([0x62], 'SCD4x');
    hint([0x68], 'DS3231 / DS1307');
    hint(imu, 'MPU-6050 / MPU-6500 / MPU-9250 / MPU-9255');
    hint([0x69], 'SEN5x / SPS30');
    hint([0x6A, 0x6B], 'LSM6DS3 / LSM6DSx / BQ25895 / QMI8658');
    hint([0x70], 'TCA9548A / HT16K33 / SHTC3');
    hint(pressure, 'BMP280 / BME280');
    for (const profile of i2cSensorProfiles) hint(profile.addresses, profile.name);
    const i2cAddressHints = Object.fromEntries([...hints].map(([address, names]) => [address, [...names].join(' / ')]));

    async function checkSensorId(device, read) {
        const ids = [], width = device.width || 1;
        for (const [reg, expected, mask = 0xFFFF] of device.checks) {
            const bytes = await read(reg, width);
            if (bytes.length !== width) return '';
            const value = width === 1 ? bytes[0] : (bytes[0] << 8) | bytes[1];
            if ((value & mask) !== expected) return '';
            ids.push('0x' + value.toString(16).toUpperCase().padStart(width * 2, '0'));
        }
        return device.name + ' (ID ' + ids.join(' / ') + ')';
    }
    const api = { i2cAddressHints, i2cSensorProfiles, checkSensorId, registerScanOptions, encodeI2CRegister, scanI2CRegisters, isI2CScanError };
    if (typeof module === 'object' && module.exports) module.exports = api; else Object.assign(root.ESPIO ||= {}, api);
})(globalThis);
