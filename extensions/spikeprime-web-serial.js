// SPIKE Prime Hub OS USB CDC: LEGO VID/PID and binary SPIKE RPC at 115200 baud.
// https://github.com/vittascience/interfaces/blob/master/openInterface/legoprime/assets/js/serial/legoPrimeLink.js
const filters = [{usbVendorId: 0x0694, usbProductId: 0x0009}];
const peripheralId = 'spikeprime-usb';

export class SpikePrimeWebSerial {
    constructor(runtime, extensionId, previousClose, onConnect, onBytes, reset) {
        Object.assign(this, {runtime, extensionId, previousClose, onConnect, onBytes, reset});
        this.active = true;
        this.writes = Promise.resolve();
        this.requestPort();
    }

    async requestPort() {
        try {
            const port = await navigator.serial.requestPort({filters});
            if (!this.active) return;
            this.port = port;
            this.runtime.emit('PERIPHERAL_LIST_UPDATE', {
                [peripheralId]: {peripheralId, name: 'SPIKE Prime USB'}
            });
        } catch (error) {
            if (!this.active) return;
            if (error.name === 'NotFoundError') {
                this.disconnect();
                this.reset();
                this.runtime.emit('PERIPHERAL_SCAN_TIMEOUT');
            } else {
                this.fail(error);
            }
        }
    }

    async connectPeripheral(id) {
        if (!this.active || id !== peripheralId || !this.port || this.opening) return;
        this.opening = this.open();
        try {
            await this.opening;
            if (!this.isConnected()) return;
            this.reading = this.read();
            await this.onConnect();
            if (this.isConnected()) {
                this.ready = true;
                this.runtime.emit('PERIPHERAL_CONNECTED');
            }
        } catch (error) {
            this.fail(error);
        }
    }

    async open() {
        await this.previousClose;
        if (!this.active) return;
        await this.port.open({baudRate: 115200});
        this.opened = true;
        if (!this.active) return;
        await this.port.setSignals?.({dataTerminalReady: true}).catch(() => {});
        if (!this.active) return;
        this.reader = this.port.readable.getReader();
        this.writer = this.port.writable.getWriter();
    }

    async read() {
        try {
            while (this.active) {
                const {value, done} = await this.reader.read();
                if (done) break;
                if (this.active) this.onBytes(value);
            }
            if (this.active) this.fail(new Error('The SPIKE Prime USB connection closed.'));
        } catch (error) {
            this.fail(error);
        } finally {
            this.reader.releaseLock();
        }
    }

    isConnected() { return this.active && Boolean(this.writer); }

    write(bytes) {
        const result = this.writes.then(async () => {
            if (!this.isConnected()) return false;
            await this.writer.write(bytes);
            return true;
        }).catch(error => {
            this.fail(error);
            return false;
        });
        this.writes = result;
        return result;
    }

    fail(error) {
        if (!this.active) return;
        const event = this.ready ? 'PERIPHERAL_CONNECTION_LOST_ERROR' : 'PERIPHERAL_REQUEST_ERROR';
        this.disconnect();
        this.reset();
        this.runtime.emit(event, {extensionId: this.extensionId, message: error.message});
    }

    disconnect() {
        if (!this.active) return this.closing;
        this.active = false;
        this.closing = this.close();
        if (this.ready) this.runtime.emit('PERIPHERAL_DISCONNECTED');
        return this.closing;
    }

    async close() {
        await this.opening?.catch(() => {});
        await Promise.allSettled([this.reader?.cancel(), this.writer?.abort()]);
        if (this.reading) await this.reading;
        else this.reader?.releaseLock();
        this.writer?.releaseLock();
        if (this.opened) await this.port.close().catch(() => {});
    }
}
