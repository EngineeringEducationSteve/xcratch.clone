import assert from 'node:assert/strict';
import test from 'node:test';
import {blockClass as SingleMotor} from '../extensions/legocsaisingle.js';
import {blockClass as SingleMotorB} from '../extensions/legocsaisingleb.js';
import {blockClass as SingleMotorC} from '../extensions/legocsaisinglec.js';
import {blockClass as DoubleMotor} from '../extensions/legocsaidouble.js';
import {blockClass as ColorSensor} from '../extensions/legocsaicolor.js';
import {blockClass as Controller} from '../extensions/legocsaicontroller.js';

class Runtime {
    static PERIPHERAL_LIST_UPDATE = 'list';
    static PERIPHERAL_REQUEST_ERROR = 'request-error';
    static PERIPHERAL_CONNECTED = 'connected';
    static PERIPHERAL_DISCONNECTED = 'disconnected';
    static PERIPHERAL_CONNECTION_LOST_ERROR = 'connection-lost';

    handlers = new Map();
    events = [];

    on(event, handler) { this.handlers.set(event, handler); }
    emit(event, payload) { this.events.push([event, payload]); }
    registerPeripheralExtension(_id, extension) { this.peripheral = extension; }
}

function simulateDevice(product, unsolicitedPayload, rpcMinor = 3, expectedPrefix = [2, product], id = 'kit') {
    const notify = Object.assign(new EventTarget(), {
        async startNotifications() {},
        deliver(bytes) {
            this.value = new DataView(Uint8Array.from(bytes).buffer);
            this.dispatchEvent(new Event('characteristicvaluechanged'));
        }
    });
    const writes = [];
    const writer = {
        properties: {writeWithoutResponse: true},
        async writeValueWithoutResponse(bytes) {
            writes.push([...bytes]);
            if (bytes[0] === 0) {
                notify.deliver([1, 2, rpcMinor, 0, 0, 1, 2, 0, 0, 1, 0, 0, 0, 244, 0, product, 2]);
            }
            if (bytes[0] === 40) {
                notify.deliver([41, 0]);
                notify.deliver([60, unsolicitedPayload.length, 0, ...unsolicitedPayload]);
            }
        }
    };
    const gatt = {
        connected: false,
        async connect() { this.connected = true; return this; },
        disconnect() { this.connected = false; },
        async getPrimaryService(uuid) {
            assert.equal(uuid, '0000fd02-0000-1000-8000-00805f9b34fb');
            return {
                async getCharacteristic(characteristic) {
                    return {
                        '0000fd02-0001-1000-8000-00805f9b34fb': writer,
                        '0000fd02-0002-1000-8000-00805f9b34fb': notify
                    }[characteristic];
                }
            };
        }
    };
    const device = Object.assign(new EventTarget(), {id, name: 'Kit', gatt});
    Object.defineProperty(navigator, 'bluetooth', {
        configurable: true,
        value: {
            async requestDevice(options) {
                const [filter] = options.filters;
                assert.deepEqual(filter.services, ['0000fd02-0000-1000-8000-00805f9b34fb']);
                assert.equal(filter.manufacturerData[0].companyIdentifier, 0x0397);
                assert.deepEqual([...filter.manufacturerData[0].dataPrefix], expectedPrefix);
                return device;
            }
        }
    });
    return {writes, notify, device};
}

async function connect(Extension, options) {
    const runtime = new Runtime();
    const extension = new Extension(runtime);
    extension.scan(options);
    await Promise.resolve();
    assert.equal(runtime.events.at(-1)[0], Runtime.PERIPHERAL_LIST_UPDATE);
    await extension.connect('kit');
    return {runtime, extension};
}

test('single motor sends signed power, reads position, and stops when the project stops', async () => {
    const {writes} = simulateDevice(0, [10, 1, 0, 0, 0, 0, 0, 0, 0xfe, 0xff, 0xff, 0xff, 0]);
    const {runtime, extension} = await connect(SingleMotor);
    assert.equal(extension.singleMotorPosition(), -2);
    await extension.singleMotorPower({POWER: -25});
    await runtime.handlers.get('PROJECT_STOP_ALL')();
    assert.deepEqual(writes, [[0], [40, 100, 0], [132, 1, 60, 246], [138, 1]]);
    await extension.disconnect();
    assert.equal(extension.singleMotorPosition(), 0);
});

test('double motor decodes both motor positions and the signed IMU angles', async () => {
    const orientation = [1, 0, 0, 0x0a, 0, 0xec, 0xff, 0x1e, 0, ...Array(12).fill(0)];
    const left = [10, 1, 0, 0, 0, 0, 0, 0, 120, 0, 0, 0, 0];
    const right = [10, 2, 0, 0, 0, 0, 0, 0, 90, 0, 0, 0, 0];
    const {writes} = simulateDevice(1, [...orientation, ...left, ...right]);
    const {extension} = await connect(DoubleMotor);
    assert.equal(extension.motorPosition({SIDE: '1'}), 120);
    assert.equal(extension.motorPosition({SIDE: '2'}), 90);
    assert.equal(extension.orientation({AXIS: 'pitch'}), -20);
    await extension.setMotorPower({MOTOR: '3', POWER: 200});
    await extension.disconnect();
    assert.deepEqual(writes.slice(2), [[132, 3, 16, 39], [138, 3]]);
});

test('color sensor and controller decode telemetry and ignore truncated packets', async () => {
    const {notify} = simulateDevice(2, [12, 9, 72, ...Array(11).fill(0)]);
    const {extension: color} = await connect(ColorSensor);
    assert.equal(color.detectedColor(), 'red');
    assert.equal(color.reflection(), 72);
    notify.deliver([60, 14, 0, 12, 1]);
    assert.equal(color.detectedColor(), 'red');
    await color.disconnect();
    simulateDevice(3, [15, 0xce, 60, 0xef, 0xff, 20, 0]);
    const {extension: controller} = await connect(Controller);
    assert.equal(controller.lever({SIDE: '1'}), -50);
    assert.equal(controller.leverAngle({SIDE: '2'}), 20);
    await controller.disconnect();
});

test('incompatible device firmware cannot reach the connected state', async () => {
    const {writes} = simulateDevice(0, [], 2);
    const {runtime, extension} = await connect(SingleMotor);
    assert.equal(extension.isConnected(), false);
    assert.equal(runtime.events.at(-1)[0], Runtime.PERIPHERAL_REQUEST_ERROR);
    assert.deepEqual(writes, [[0]]);
});

test('connection card filtering uses the LEGO firmware color IDs', async () => {
    const cases = [
        ['Red', 9], ['Yellow', 7], ['Blue', 3], ['Green', 6],
        ['Purple', 2], ['Magenta', 1], ['Azure', 4], ['Orange', 8],
        ['', undefined]
    ];
    for (const [cardColor, firmwareId] of cases) {
        const prefix = firmwareId === undefined ? [2, 0] : [2, 0, firmwareId];
        simulateDevice(0, [], 3, prefix);
        const {extension} = await connect(SingleMotor, {cardColor});
        assert.equal(extension.isConnected(), true, cardColor);
        await extension.disconnect();
    }
});

test('three single motors keep independent connections, telemetry, and stop commands', async () => {
    const runtime = new Runtime();
    const stopAll = [];
    runtime.on = (event, handler) => {
        assert.equal(event, 'PROJECT_STOP_ALL');
        stopAll.push(handler);
    };
    const slots = [SingleMotor, SingleMotorB, SingleMotorC].map(Extension => new Extension(runtime));
    const scan = async (slot, device) => {
        Object.defineProperty(navigator, 'bluetooth', {
            configurable: true, value: {async requestDevice() { return device; }}
        });
        slot.scan();
        await Promise.resolve();
        await slot.connect(device.id);
    };

    const devices = slots.map((_, i) =>
        simulateDevice(0, [10, 1, 0, 0, 0, 0, 0, 0, i + 10, 0, 0, 0, 0], 3, [2, 0], `motor-${i}`));
    await scan(slots[0], devices[0].device);
    await scan(slots[1], devices[0].device);
    assert.equal(slots[0].isConnected(), true);
    assert.equal(slots[1].isConnected(), false);
    assert.match(runtime.events.at(-1)[1].message, /already connected as Single Motor A/);
    await scan(slots[1], devices[1].device);
    await scan(slots[2], devices[2].device);
    assert.deepEqual(slots.map(slot => slot.getInfo().id), ['legocsaisingle', 'legocsaisingleb', 'legocsaisinglec']);
    assert.deepEqual(slots.map(slot => slot.singleMotorPosition()), [10, 11, 12]);

    await slots[1].singleMotorPower({POWER: 30});
    assert.deepEqual(devices[1].writes.at(-1), [132, 1, 184, 11]);
    assert.equal(devices[0].writes.length, 2);
    assert.equal(devices[2].writes.length, 2);
    await Promise.all(stopAll.map(stop => stop()));
    assert(devices.every(device => device.writes.at(-1).join() === '138,1'));

    await slots[0].disconnect();
    assert.deepEqual(slots.map(slot => slot.isConnected()), [false, true, true]);
    await Promise.all(slots.slice(1).map(slot => slot.disconnect()));
});
