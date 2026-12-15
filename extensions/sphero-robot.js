// Sphero API v2 framing and sensor layouts used by the standalone drive test.
const uuid = short => short + '-574f-4f20-5370-6865726f2121';
const apiService = uuid('00010001');
const apiCharacteristic = uuid('00010002');
const unlockService = uuid('00020001');
const unlockCharacteristic = uuid('00020005');
const escapeBytes = new Map([[0x8d, 0x05], [0xd8, 0x50], [0xab, 0x23]]);
const unescapeBytes = new Map([...escapeBytes].map(([raw, escaped]) => [escaped, raw]));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const turnTolerance = 8;
const streamInterval = 100;
const boltMask = 0x0007e078; // Attitude, accelerometer, locator, velocity.
const boltExtendedMask = 0x03800000; // Gyroscope.
const rvrStreams = [
    {processor: 1, token: 1, ids: [3], bytes: 5},
    {processor: 1, token: 2, ids: [10], bytes: 4},
    {processor: 2, token: 1, ids: [1, 2, 4], bytes: 36},
    {processor: 2, token: 2, ids: [6, 7, 8, 11], bytes: 28}
];
const lightGroups = {
    bolt: {'Front and back': 0x3f, Front: 0x07, Back: 0x38},
    rvr: {'All RGB lights': 0x3fffffff, Headlights: 0x3f, 'Status lights': 0xfc0,
        'Battery door': 0x3f000, 'Power button': 0xfc0000, 'Brake lights': 0x3f000000}
};

function bigEndian(value, bytes) {
    return Array.from({length: bytes}, (_, index) => (value >>> (8 * (bytes - index - 1))) & 255);
}

function view(data) {
    return new DataView(Uint8Array.from(data).buffer);
}

function packet(flags, address, device, command, sequence, data) {
    const bytes = [flags, ...address, device, command, sequence, ...data];
    const checksum = 0xff - (bytes.reduce((sum, byte) => sum + byte, 0) & 0xff);
    const escaped = [0x8d];
    for (const byte of [...bytes, checksum]) {
        if (escapeBytes.has(byte)) escaped.push(0xab, escapeBytes.get(byte));
        else escaped.push(byte);
    }
    return Uint8Array.from([...escaped, 0xd8]);
}

// Notifications and serial reads can split packets anywhere, including after an escape.
function receivePackets(onPacket) {
    let frame = null;
    let escape = false;
    return bytes => {
        for (let byte of bytes) {
            if (byte === 0x8d) {
                frame = [];
                escape = false;
            } else if (frame && byte === 0xd8) {
                if (!escape && frame.length >= 6 &&
                    (frame.reduce((sum, value) => sum + value, 0) & 0xff) === 0xff) {
                    const [flags] = frame;
                    const offset = 1 + Boolean(flags & 0x10) + Boolean(flags & 0x20);
                    const response = Boolean(flags & 1);
                    if (frame.length >= offset + 4 + Number(response)) {
                        const [device, command, sequence] = frame.slice(offset);
                        onPacket({device, command, sequence, response,
                            error: response ? frame[offset + 3] : 0,
                            data: frame.slice(offset + 3 + Number(response), -1)});
                    }
                }
                frame = null;
            } else if (frame) {
                if (escape) {
                    byte = unescapeBytes.get(byte);
                    if (byte === undefined) { frame = null; continue; }
                    escape = false;
                } else if (byte === 0xab) {
                    escape = true;
                    continue;
                }
                frame.push(byte);
                if (frame.length > 1024) frame = null;
            }
        }
    };
}

function hex(number) {
    return number.toString(16).padStart(2, '0');
}

export class SpheroRobot {
    constructor(mode, {onLoss, onError}) {
        this.mode = mode;
        this.onError = onError;
        this.sequence = 0;
        this.heading = 0;
        this.queue = Promise.resolve();
        this.matrixQueue = Promise.resolve();
        this.pending = new Map();
        this.telemetry = {};
        this.isBolt = mode === 'bolt';
        this.receive = receivePackets(reply => {
            if (!reply.response || (reply.sequence === 255 && reply.device === 0x18)) {
                this.sensorPacket(reply);
                return;
            }
            const key = [reply.device, reply.command, reply.sequence].join('/');
            const waiting = this.pending.get(key);
            if (reply.error) {
                const message = 'Robot returned error 0x' + hex(reply.error) +
                    ' for command ' + hex(reply.device) + '/' + hex(reply.command) + '.';
                if (!waiting) this.onError(message);
                waiting?.reject(new Error(message));
            } else {
                waiting?.resolve(reply.data);
            }
        });
        this.lost = () => { if (!this.closing) onLoss(); };
    }

    async open() {
        if (this.mode === 'rvr-serial') await this.openSerial();
        else await this.openBluetooth();
        await this.send(0x13, 0x0d, 1);
        await sleep(this.isBolt ? 400 : 2000);
        await this.readBattery();
    }

    async readBattery() {
        const data = await this.send(0x13, this.isBolt ? 0x03 : 0x10, 1, [], true);
        if (this.isBolt && data.length === 2) this.publish({batteryVolts: view(data).getUint16(0) / 100});
        if (!this.isBolt && data[0] <= 100) this.publish({batteryPercent: data[0]});
    }

    publish(readings) {
        Object.assign(this.telemetry, readings);
    }

    async startTelemetry() {
        if (this.isBolt) {
            const mask = [0, ...bigEndian(boltMask, 4)];
            await this.send(0x18, 0, 2, [0, 0, ...mask], true);
            await this.send(0x18, 0x0c, 2, bigEndian(boltExtendedMask, 4), true);
            await this.send(0x18, 0, 2, [...bigEndian(streamInterval, 2), ...mask], true);
        } else {
            for (const processor of [2, 1]) {
                try {
                    await this.send(0x18, 0x3b, processor);
                    await this.send(0x18, 0x3c, processor);
                    for (const stream of rvrStreams.filter(entry => entry.processor === processor)) {
                        const layout = stream.ids.flatMap(id => [...bigEndian(id, 2), id === 3 ? 0 : 2]);
                        await this.send(0x18, 0x39, processor, [stream.token, ...layout], true);
                    }
                    await this.send(0x18, 0x3a, processor, bigEndian(streamInterval, 2), true);
                } catch (error) {
                    if (!this.closing) this.onError('Sensor setup for RVR processor ' + processor + ': ' + error.message);
                }
            }
        }
    }

    stopTelemetry() {
        if (this.isBolt) return this.send(0x18, 0, 2, Array(7).fill(0));
        return Promise.all([1, 2].map(processor => this.send(0x18, 0x3b, processor)));
    }

    pollTelemetry() {
        if (this.polling || this.closing || this.motion) return;
        this.polling = true;
        const read = async () => {
            if (this.isBolt) {
                const data = await this.send(0x18, 0x30, 2, [], true);
                if (data.length === 4) this.publish({ambientLight: view(data).getFloat32(0)});
            }
            if (!this.lastBatteryPoll || performance.now() - this.lastBatteryPoll > 10000) {
                this.lastBatteryPoll = performance.now();
                await this.readBattery();
            }
        };
        read().catch(error => { if (!this.closing) this.onError('Sensor poll: ' + error.message); })
            .finally(() => { this.polling = false; });
    }

    sensorPacket({device, command, data}) {
        if (device !== 0x18) return;
        let readings;
        if (this.isBolt && command === 2 && data.length === 52) {
            const bytes = view(data);
            const values = Array.from({length: 13}, (_, index) => bytes.getFloat32(index * 4));
            if (!values.every(Number.isFinite)) return;
            readings = {pitch: values[0], roll: values[1], yaw: values[2],
                acceleration: values.slice(3, 6), position: values.slice(6, 8).map(n => n * 100),
                velocity: values.slice(8, 10).map(n => n * 100), gyroscope: values.slice(10)};
        } else if (!this.isBolt && command === 0x3d) {
            readings = this.rvrReadings(data);
        }
        if (!readings) return;
        this.lastStream = performance.now();
        if (readings.yaw !== undefined) this.lastYaw = this.lastStream;
        this.publish(readings);
        const turn = this.motion;
        if (turn?.startYaw !== undefined && readings.yaw !== undefined) {
            const traveled = (readings.yaw - turn.startYaw + 540) % 360 - 180;
            if (Math.abs(traveled) >= turn.angle - Math.min(turnTolerance, turn.angle / 4)) this.stop().catch(error => this.onError(error.message));
        }
    }

    rvrReadings([token, ...data]) {
        const stream = rvrStreams.find(entry => token === entry.token && data.length === entry.bytes);
        if (!stream) return;
        const bytes = view(data);
        const scaled = (index, min, max) => min + (max - min) * (bytes.getUint32(index * 4) / 0xffffffff);
        if (stream.processor === 1) {
            return token === 1 ? {floorColor: data.slice(0, 3), colorIndex: data[3],
                colorConfidence: data[4] / 255 * 100} : {ambientLight: scaled(0, 0, 120000)};
        }
        if (token === 1) {
            return {pitch: scaled(0, -180, 180), roll: scaled(1, -90, 90), yaw: scaled(2, -180, 180),
                acceleration: [3, 4, 5].map(i => scaled(i, -16, 16)),
                gyroscope: [6, 7, 8].map(i => scaled(i, -2000, 2000))};
        }
        return {position: [0, 1].map(i => scaled(i, -16000, 16000) * 100),
            velocity: [2, 3].map(i => scaled(i, -5, 5) * 100),
            speed: scaled(4, 0, 5) * 100, encoderTicks: [bytes.getUint32(20), bytes.getUint32(24)]};
    }

    setLights(zone, color) {
        const groups = lightGroups[this.isBolt ? 'bolt' : 'rvr'];
        if (!Object.hasOwn(groups, zone)) return;
        const mask = groups[zone];
        const channels = [];
        for (let bit = 0; bit < (this.isBolt ? 6 : 30); bit++) {
            if (mask & (1 << bit)) channels.push(color[bit % 3]);
        }
        return this.send(0x1a, this.isBolt ? 0x1c : 0x1a, 1,
            [...bigEndian(mask, this.isBolt ? 1 : 4), ...channels], true, this.isBolt);
    }

    queueMatrix(pattern) {
        const next = this.matrixQueue.then(() => this.showMatrix(pattern));
        this.matrixQueue = next.catch(() => {});
        return next;
    }

    async showMatrix(pattern) {
        const counts = new Map();
        for (const color of pattern) counts.set(color, (counts.get(color) || 0) + 1);
        const [background] = [...counts].sort((left, right) => right[1] - left[1])[0];
        await this.send(0x1a, 0x2f, 2, background.split(',').map(Number), true);
        for (const [index, color] of pattern.entries()) {
            if (color === background) continue;
            await this.send(0x1a, 0x2d, 2, [index % 8, Math.floor(index / 8), ...color.split(',').map(Number)], true);
            await sleep(40);
        }
    }

    async choose() {
        if (this.mode === 'rvr-serial') {
            if (!globalThis.navigator?.serial) throw new Error('Use desktop Chrome or Edge over HTTPS for Web Serial.');
            this.port = await navigator.serial.requestPort();
            return 'Sphero RVR USB-to-UART adapter';
        }
        if (!globalThis.navigator?.bluetooth) throw new Error('Use desktop Chrome or Edge over HTTPS for Web Bluetooth.');
        const prefix = this.isBolt ? 'SB-' : 'RV-';
        this.device = await navigator.bluetooth.requestDevice({
            filters: [{namePrefix: prefix}, {services: [apiService]}],
            optionalServices: this.isBolt ? [apiService, unlockService] : [apiService]
        });
        if (this.device.name && !this.device.name.startsWith(prefix)) {
            throw new Error('Choose a device whose name starts with ' + prefix + '.');
        }
        return this.device.name || (this.isBolt ? 'Sphero BOLT' : 'Sphero RVR');
    }

    async openBluetooth() {
        this.device.addEventListener('gattserverdisconnected', this.lost);
        const server = await this.device.gatt.connect();
        if (this.mode === 'bolt') {
            const service = await server.getPrimaryService(unlockService);
            const unlock = await service.getCharacteristic(unlockCharacteristic);
            await this.writeCharacteristic(unlock, new TextEncoder().encode('usetheforce...band'));
        }
        const service = await server.getPrimaryService(apiService);
        this.characteristic = await service.getCharacteristic(apiCharacteristic);
        this.notification = event => {
            const value = event.target.value;
            this.receive(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
        };
        this.characteristic.addEventListener('characteristicvaluechanged', this.notification);
        await this.characteristic.startNotifications();
        this.write = async bytes => {
            for (let offset = 0; offset < bytes.length; offset += 20) {
                await this.writeCharacteristic(this.characteristic, bytes.slice(offset, offset + 20));
            }
        };
    }

    writeCharacteristic(characteristic, bytes) {
        return characteristic.properties.write ?
            characteristic.writeValueWithResponse(bytes) : characteristic.writeValueWithoutResponse(bytes);
    }

    async openSerial() {
        await this.port.open({baudRate: 115200});
        this.portOpened = true;
        this.port.addEventListener('disconnect', this.lost);
        this.reader = this.port.readable.getReader();
        this.writer = this.port.writable.getWriter();
        this.write = bytes => this.writer.write(bytes);
        this.readTask = this.readSerial();
    }

    async readSerial() {
        try {
            while (true) {
                const {value, done} = await this.reader.read();
                if (done) break;
                this.receive(value);
            }
        } catch (error) {
            if (!this.closing) this.onError(error.message);
        } finally {
            this.reader.releaseLock();
            this.lost();
        }
    }

    send(device, command, processor, data = [], reply = false, addressed = false) {
        if (this.closing) return Promise.reject(new Error('Connection closed.'));
        const sequence = this.sequence;
        this.sequence = (sequence + 1) % 255;
        const flags = 0x08 | (reply ? 0x02 : 0);
        const address = this.mode === 'rvr-serial' ? [processor] :
            this.isBolt && processor === 1 && !addressed ? [] : [0x10 | processor, 1];
        const bytes = packet(flags | (address.length ? 0x10 : 0) |
            (address.length === 2 ? 0x20 : 0), address, device, command, sequence, data);
        const key = [device, command, sequence].join('/');
        let timeout;
        const response = reply ? new Promise((resolve, reject) => {
            this.pending.set(key, {resolve, reject});
            timeout = setTimeout(() => reject(new Error('No robot reply. Check the selected device and connection.')), 4000);
        }) : Promise.resolve();
        const written = this.queue.then(() => {
            if (this.closing) throw new Error('Connection closed.');
            return this.write(bytes);
        });
        this.queue = written.catch(() => {});
        return Promise.all([written, response]).then(([, result]) => result).finally(() => {
            clearTimeout(timeout);
            this.pending.delete(key);
        });
    }

    async stop() {
        const motion = this.motion;
        this.motion = null;
        clearTimeout(this.timer);
        try {
            if (!this.isBolt) await this.send(0x16, 0x42, 2);
            else await this.send(0x16, 0x07, 2, [0, this.heading >> 8, this.heading & 255, 0]);
        } finally {
            motion?.finish();
        }
    }

    async move(command, data, duration, turn) {
        this.motion?.finish();
        clearTimeout(this.timer);
        let finish;
        const done = new Promise(resolve => { finish = resolve; });
        const motion = {...turn, finish};
        this.motion = motion;
        this.timer = setTimeout(() => {
            if (this.motion === motion) this.stop().catch(error => this.onError(error.message));
        }, duration);
        try {
            await this.send(0x16, command, 2, data);
            await done;
        } finally {
            if (this.motion === motion) {
                this.motion = null;
                clearTimeout(this.timer);
            }
        }
    }

    roll(heading, percent, seconds) {
        this.heading = heading;
        const speed = Math.round(percent * 255 / 100);
        return this.move(0x07, [speed, heading >> 8, heading & 255, 0], seconds * 1000);
    }

    drive(direction, percent, seconds) {
        const speed = Math.round(percent * 127 / 100) * (direction === 'backward' ? -1 : 1);
        return this.move(0x35, [0, speed & 255, 1], seconds * 1000);
    }

    turn(direction, angle, percent) {
        if (!this.lastYaw || performance.now() - this.lastYaw >= 500) return false;
        if (angle <= 0 || percent <= 0) return true;
        const magnitude = Math.round(Math.min(28, Math.max(8, percent * 127 / 100)));
        const speed = direction === 'right' ? -magnitude : magnitude;
        const timeout = Math.max(1200, angle * 34);
        return this.move(0x35, [speed & 255, 0, 1], timeout, {angle, startYaw: this.telemetry.yaw});
    }

    async close() {
        this.closing = true;
        this.motion?.finish();
        this.motion = null;
        clearTimeout(this.timer);
        clearInterval(this.sensorPoll);
        for (const waiting of this.pending.values()) waiting.reject(new Error('Connection closed.'));
        this.device?.removeEventListener('gattserverdisconnected', this.lost);
        this.characteristic?.removeEventListener('characteristicvaluechanged', this.notification);
        if (this.device?.gatt.connected) this.device.gatt.disconnect();
        this.port?.removeEventListener('disconnect', this.lost);
        if (this.reader && this.port?.readable?.locked) await this.reader.cancel().catch(() => {});
        await this.readTask;
        this.writer?.releaseLock();
        if (this.portOpened) await this.port.close().catch(() => {});
    }
}
