// Bridges the LEGO extensions' BLE interface to the browser's device picker and GATT API.
export class LegoWebBluetooth {
    static isSupported() {
        return typeof globalThis.navigator?.bluetooth?.requestDevice === 'function';
    }

    constructor(runtime, extensionId, options, onConnect, reset) {
        this.runtime = runtime;
        this.extensionId = extensionId;
        this.onConnect = onConnect;
        this.onError = options.onError;
        this.reset = reset;
        this.active = true;
        this.device = null;
        this.server = null;
        this.notifications = new Map();
        this.characteristics = new Map();
        this.operations = Promise.resolve();
        this.onDisconnected = this.onDisconnected.bind(this);
        this.requestDevice(options);
    }

    async requestDevice(options) {
        // The Xcratch scan button calls this synchronously during the click.
        try {
            const filters = options.filters.map(({manufacturerData, ...filter}) => {
                if (!manufacturerData) return filter;
                return {
                    ...filter,
                    manufacturerData: Object.entries(manufacturerData).map(([id, {dataPrefix, mask}]) => {
                        const companyIdentifier = Number(id);
                        if (!dataPrefix.length) return {companyIdentifier};
                        return {
                            companyIdentifier,
                            dataPrefix: Uint8Array.from(dataPrefix),
                            ...(mask && {mask: Uint8Array.from(mask)})
                        };
                    })
                };
            });
            const device = await navigator.bluetooth.requestDevice({filters, optionalServices: options.optionalServices});
            if (!this.active) return;
            this.device = device;
            // Xcratch's auto-scan then calls connectPeripheral with the chosen ID.
            this.runtime.emit(this.runtime.constructor.PERIPHERAL_LIST_UPDATE, {
                [device.id]: {peripheralId: device.id, name: device.name}
            });
        } catch (error) {
            if (!this.active) return;
            this.active = false;
            if (error.name === 'NotFoundError') {
                this.runtime.emit(this.runtime.constructor.PERIPHERAL_SCAN_TIMEOUT);
            } else {
                this.reportError(this.runtime.constructor.PERIPHERAL_REQUEST_ERROR, error);
            }
        }
    }

    async connectPeripheral(id) {
        const device = this.device;
        if (!this.active || !device || device.id !== id || this.gattRequested) return;

        this.gattRequested = true;
        device.addEventListener('gattserverdisconnected', this.onDisconnected);
        try {
            const server = await device.gatt.connect();
            if (!this.active) return;
            this.server = server;
            await this.onConnect();
            if (this.isConnected()) {
                this.runtime.emit(this.runtime.constructor.PERIPHERAL_CONNECTED);
            }
        } catch (error) {
            if (!this.active) return;
            this.disconnect();
            this.reset();
            this.reportError(this.runtime.constructor.PERIPHERAL_REQUEST_ERROR, error);
        }
    }

    disconnect() {
        if (!this.active) return;
        this.active = false;
        this.device?.removeEventListener('gattserverdisconnected', this.onDisconnected);
        for (const [characteristic, listener] of this.notifications) {
            characteristic.removeEventListener('characteristicvaluechanged', listener);
        }
        this.notifications.clear();
        this.characteristics.clear();
        if (this.gattRequested) this.device?.gatt?.disconnect();
        this.device = null;
        this.server = null;
        this.runtime.emit(this.runtime.constructor.PERIPHERAL_DISCONNECTED);
    }

    isConnected() {
        return this.active && Boolean(this.server?.connected);
    }

    enqueue(serviceId, characteristicId, operation) {
        // Chromium may reject overlapping GATT operations on the same connection.
        const result = this.operations.then(async () => {
            if (!this.isConnected()) return;
            const key = `${serviceId}/${characteristicId}`;
            let characteristic = this.characteristics.get(key);
            if (!characteristic) {
                const service = await this.server.getPrimaryService(serviceId);
                characteristic = await service.getCharacteristic(characteristicId);
                if (!this.isConnected()) return;
                this.characteristics.set(key, characteristic);
            }
            return operation(characteristic);
        });
        this.operations = result.catch(() => {});
        return result;
    }

    startNotifications(serviceId, characteristicId, onMessage) {
        return this.enqueue(serviceId, characteristicId, async characteristic => {
            if (this.notifications.has(characteristic)) return;
            const listener = event => onMessage(this.toBase64(event.target.value));
            this.notifications.set(characteristic, listener);
            characteristic.addEventListener('characteristicvaluechanged', listener);
            await characteristic.startNotifications();
        });
    }

    toBase64({buffer, byteOffset, byteLength}) {
        return btoa(String.fromCharCode(...new Uint8Array(buffer, byteOffset, byteLength)));
    }

    read(serviceId, characteristicId) {
        return this.enqueue(serviceId, characteristicId, async characteristic => ({
            message: this.toBase64(await characteristic.readValue())
        })).catch(error => this.onDisconnected(error));
    }

    write(serviceId, characteristicId, message, encoding, withResponse) {
        const bytes = encoding === 'base64' ? Uint8Array.from(atob(message), char => char.charCodeAt(0)) : message;
        return this.enqueue(serviceId, characteristicId, async characteristic => {
            if (characteristic.properties.write && (withResponse || !characteristic.properties.writeWithoutResponse)) {
                await characteristic.writeValueWithResponse(bytes);
            } else {
                await characteristic.writeValueWithoutResponse(bytes);
            }
            return true;
        }).catch(error => {
            this.onDisconnected(error);
            return false;
        });
    }

    onDisconnected(event) {
        if (!this.active) return;
        this.disconnect();
        this.reset();
        this.reportError(this.runtime.constructor.PERIPHERAL_CONNECTION_LOST_ERROR, event);
    }

    reportError(event, error) {
        this.onError?.(error);
        this.runtime.emit(event, {
            message: error.message || 'Scratch lost connection to',
            extensionId: this.extensionId
        });
    }
}
