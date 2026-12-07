import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {blockClass as SpiderBot} from '../extensions/spiderbot.js';

const serviceId = 'f7b56001-9661-494f-8556-5e18e69884cd';
const receiveId = 'f7b56002-9661-494f-8556-5e18e69884cd';

class Runtime extends EventEmitter {
    static PERIPHERAL_LIST_UPDATE = 'list';
    static PERIPHERAL_CONNECTED = 'connected';
    static PERIPHERAL_DISCONNECTED = 'disconnected';
    static PERIPHERAL_CONNECTION_LOST_ERROR = 'lost';
    static PERIPHERAL_REQUEST_ERROR = 'error requesting';
    static PERIPHERAL_SCAN_TIMEOUT = 'cancelled';

    registerPeripheralExtension(id, extension) {
        assert.equal(id, 'spiderbot');
        assert(extension instanceof SpiderBot);
    }
}

function setup(context, deviceName = 'SBD-01 🔴🟢🔵') {
    const writes = [];
    const writer = {
        properties: {write: true, writeWithoutResponse: true},
        async writeValueWithResponse(bytes) {
            writes.push([...bytes]);
        },
        async writeValueWithoutResponse() {
            assert.fail('The flashlight requires a write with response.');
        }
    };
    const device = Object.assign(new EventTarget(), {
        id: 'simulated-flashlight',
        name: deviceName,
        gatt: {
            connected: false,
            async connect() { this.connected = true; return this; },
            disconnect() { this.connected = false; },
            async getPrimaryService(id) {
                assert.equal(id, serviceId);
                return {
                    async getCharacteristic(id) {
                        assert.equal(id, receiveId);
                        return writer;
                    }
                };
            }
        }
    });

    const bluetooth = {
        async requestDevice(options) {
            assert.deepEqual(options, {filters: [{namePrefix: 'SBD-'}], optionalServices: [serviceId]});
            if (!options.filters.some(({namePrefix}) => device.name.startsWith(namePrefix))) {
                throw new DOMException('The assigned device is not in the picker', 'NotFoundError');
            }
            return device;
        }
    };
    context.mock.getter(globalThis, 'navigator', () => ({bluetooth}));

    const runtime = new Runtime();
    const extension = new SpiderBot(runtime);
    const scan = async () => {
        const found = new Promise(resolve => runtime.once(Runtime.PERIPHERAL_LIST_UPDATE, resolve));
        extension.scan();
        const list = await found;
        assert.equal(list[device.id].name, device.name);
    };
    return {extension, device, writer, writes, bluetooth, runtime, scan};
}

test('discovers the standalone Pico W and sends exactly FIRE with response only when triggered', async context => {
    const {extension, device, writes, scan} = setup(context, 'SBD-02 🔴🟢🔵');
    assert.equal(extension.flash(), undefined);
    await scan();
    await extension.connect(device.id);
    assert.equal(extension.isConnected(), true);
    assert.deepEqual(writes, []);
    await Promise.all([extension.flash(), extension.flash()]);
    assert.deepEqual(writes, [[0x46, 0x49, 0x52, 0x45], [0x46, 0x49, 0x52, 0x45]]);
    extension.disconnect();
    assert.equal(extension.isConnected(), false);
    assert.equal(extension.flash(), undefined);
});

test('rejects a flashlight that offers only writes without response', async context => {
    const {extension, device, writer, writes, runtime, scan} = setup(context);
    writer.properties.write = false;
    const error = new Promise(resolve => runtime.once(Runtime.PERIPHERAL_REQUEST_ERROR, resolve));
    await scan();
    await extension.connect(device.id);
    assert.match((await error).message, /writes with response/);
    assert.equal(extension.isConnected(), false);
    assert.equal(device.gatt.connected, false);
    assert.equal(extension.flash(), undefined);
    assert.deepEqual(writes, []);
});

test('allows retry after cancelling and clears connection state when Bluetooth drops', async context => {
    const {extension, device, bluetooth, writes, runtime, scan} = setup(context);
    const request = bluetooth.requestDevice;
    bluetooth.requestDevice = async () => { throw new DOMException('No device selected', 'NotFoundError'); };
    const cancelled = new Promise(resolve => runtime.once(Runtime.PERIPHERAL_SCAN_TIMEOUT, resolve));
    extension.scan();
    await cancelled;
    bluetooth.requestDevice = request;

    await scan();
    await extension.connect(device.id);
    device.dispatchEvent(new Event('gattserverdisconnected'));
    assert.equal(extension.isConnected(), false);
    assert.equal(extension.flash(), undefined);

    await scan();
    await extension.connect(device.id);
    await extension.flash();
    assert.equal(writes.length, 1);
});
