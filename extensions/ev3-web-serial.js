// EV3's stock firmware exposes Bluetooth Classic Serial Port Profile.
const serialPortProfile = '00001101-0000-1000-8000-00805f9b34fb';
const serialOptions = {baudRate: 115200};
const deviceListProbe = Uint8Array.of(11, 0, 0x45, 0x33, 0, 33, 0, 0x98, 0x81, 32, 0x60, 0xe1, 0x20);
const ev3DeviceListReplyLength = 38;

export class Ev3WebSerial {
    static isSupported() {
        return typeof globalThis.navigator?.serial?.requestPort === 'function';
    }

    constructor(runtime, extensionId, _options, onConnect, reset, onMessage) {
        this.runtime = runtime;
        this.extensionId = extensionId;
        this.onConnect = onConnect;
        this.reset = reset;
        this.onMessage = onMessage;
        this.active = true;
        this.connected = false;
        this.pendingBytes = new Uint8Array();
        this.writes = Promise.resolve();
        this.requestPort();
    }

    emit(event, data) {
        this.runtime.emit(this.runtime.constructor[event], data);
    }

    report(event, error) {
        this.emit(event, {extensionId: this.extensionId, message: error.message});
    }

    async requestPort() {
        try {
            const port = await navigator.serial.requestPort({
                filters: [{bluetoothServiceClassId: serialPortProfile}]
            });
            if (!this.active) return;
            this.port = port;
            this.emit('PERIPHERAL_LIST_UPDATE', {ev3: {peripheralId: 'ev3', name: 'EV3'}});
        } catch (error) {
            if (!this.active) return;
            this.active = false;
            if (error.name === 'NotFoundError') this.emit('PERIPHERAL_SCAN_TIMEOUT');
            else this.report('PERIPHERAL_REQUEST_ERROR', error);
        }
    }

    async connectPeripheral(id) {
        if (!this.active || id !== 'ev3' || !this.port || this.opening) return;
        try {
            this.opening = this.port.open(serialOptions);
            await this.opening;
            if (!this.active) return;
            this.writer = this.port.writable.getWriter();
            this.reader = this.port.readable.getReader();
            this.reading = this.read();

            await this.checkDevice();
            if (!this.active) return;
            this.connected = true;
            this.onConnect();
            this.emit('PERIPHERAL_CONNECTED');
        } catch (error) {
            if (!this.active) return;
            this.disconnect();
            this.reset();
            this.report('PERIPHERAL_REQUEST_ERROR', error);
        }
    }

    checkDevice() {
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => finish(new Error('The port did not answer as an EV3 brick.')), 5000);
            const finish = error => {
                clearTimeout(timeout);
                this.probe = null;
                if (error) reject(error);
                else resolve();
            };
            this.probe = finish;
            this.writer.write(deviceListProbe).catch(finish);
        });
    }

    async read() {
        try {
            while (this.active) {
                const {value, done} = await this.reader.read();
                if (done) break;
                if (this.active) this.receive(value);
            }
            if (this.active) this.fail(new Error('The EV3 serial connection closed.'));
        } catch (error) {
            this.fail(error);
        } finally {
            this.reader.releaseLock();
        }
    }

    receive(bytes) {
        const buffer = new Uint8Array(this.pendingBytes.length + bytes.length);
        buffer.set(this.pendingBytes);
        buffer.set(bytes, this.pendingBytes.length);
        let offset = 0;
        while (offset + 2 <= buffer.length) {
            const length = 2 + buffer[offset] + (buffer[offset + 1] << 8);
            if (length < 5 || length > 1028) throw new Error('The port sent an invalid EV3 reply.');
            if (offset + length > buffer.length) break;
            const packet = buffer.subarray(offset, offset + length);
            if (this.probe && packet[2] === 0x45 && packet[3] === 0x33) {
                if (length === ev3DeviceListReplyLength && packet[4] === 0x02) this.probe();
                else this.probe(new Error('The EV3 brick rejected the device-list request.'));
            } else if (this.connected) {
                this.onMessage({message: btoa(String.fromCharCode(...packet))});
            }
            offset += length;
        }
        this.pendingBytes = buffer.slice(offset);
    }

    isConnected() {
        return this.connected;
    }

    sendMessage({message}) {
        this.writes = this.writes.then(() => {
            if (this.connected) {
                const bytes = Uint8Array.from(atob(message), character => character.charCodeAt(0));
                return this.writer.write(bytes);
            }
        }).catch(error => this.fail(error));
        return this.writes;
    }

    fail(error) {
        if (!this.active) return;
        if (this.probe) {
            this.probe(error);
            return;
        }
        const event = this.connected ? 'PERIPHERAL_CONNECTION_LOST_ERROR' : 'PERIPHERAL_REQUEST_ERROR';
        this.disconnect();
        this.reset();
        this.report(event, error);
    }

    disconnect() {
        if (!this.active) return this.closing;
        this.active = false;
        this.connected = false;
        this.probe?.(new Error('The EV3 connection was cancelled.'));
        this.closing = this.closePort();
        this.emit('PERIPHERAL_DISCONNECTED');
        return this.closing;
    }

    async closePort() {
        if (!this.opening) return;
        try {
            await this.opening;
            await Promise.allSettled([this.reader?.cancel(), this.writer?.abort()]);
            await this.reading;
            this.writer?.releaseLock();
            await this.port.close();
        } catch {
            // The serial port may have already disappeared or failed to open.
        }
    }
}
