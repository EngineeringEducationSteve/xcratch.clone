import assert from 'node:assert/strict';
import {EventEmitter, once} from 'node:events';
import test from 'node:test';
import {blockClass as FabMotor, entry} from '../extensions/sjcoeFabMotor.js';

import {blockClass as SilverA, entry as entryA} from '../extensions/sjcoeFabMotorSilverA.js';
import {blockClass as SilverB, entry as entryB} from '../extensions/sjcoeFabMotorSilverB.js';

const uuid = index => `5a43${String(index).padStart(4, '0')}-8b2f-4e6d-9c12-fab1ab000001`;

class Runtime extends EventEmitter {
    static PERIPHERAL_LIST_UPDATE = 'devices';
    static PERIPHERAL_CONNECTED = 'connected';
    static PERIPHERAL_DISCONNECTED = 'disconnected';
    static PERIPHERAL_REQUEST_ERROR = 'request-error';
    static PERIPHERAL_CONNECTION_LOST_ERROR = 'lost';
    peripheralExtensions = {};
    registerPeripheralExtension(id, motor) { this.peripheralExtensions[id] = motor; }
}

function deviceFixture(type, id = 'fabmotor-1') {
    const writes = [];
    const info = Uint8Array.of(type);
    const characteristics = new Map(Array.from({length: 6}, (_, index) => {
        const id = uuid(index + 2);
        return [id, Object.assign(new EventTarget(), {
            properties: {write: true, writeWithoutResponse: false},
            async writeValueWithResponse(bytes) { writes.push([id, ...bytes]); },
            async startNotifications() {},
            async readValue() { return new DataView(info.buffer); }
        })];
    }));
    const device = Object.assign(new EventTarget(), {
        id, name: 'FabMotor',
        gatt: {
            connected: false,
            async connect() { this.connected = true; return this; },
            disconnect() { this.connected = false; },
            async getPrimaryService(service) {
                assert.equal(service, uuid(1));
                return {async getCharacteristic(id) {
                    assert(characteristics.has(id));
                    return characteristics.get(id);
                }};
            }
        }
    });
    return {writes, device, receive(id, frame) {
        const characteristic = characteristics.get(uuid(id));
        characteristic.value = frame;
        characteristic.dispatchEvent(new Event('characteristicvaluechanged'));
    }};
}

function mockPicker(context) {
    let choice;
    context.mock.getter(globalThis, 'navigator', () => ({bluetooth: {async requestDevice({filters}) {
        assert.deepEqual(filters, [{services: [uuid(1)]}]);
        return choice;
    }}}));
    return async (runtime, motor, device) => {
        choice = device;
        const devices = once(runtime, 'devices');
        motor.scan();
        await devices;
        await motor.connect(device.id);
    };
}

async function setup(context, type) {
    const runtime = new Runtime();
    const motor = type === 2 ? new FabMotor(runtime) : new SilverA(runtime);
    const fixture = deviceFixture(type);
    context.after(() => motor.disconnect());
    await mockPicker(context)(runtime, motor, fixture.device);
    return {runtime, motor, ...fixture};
}

test('Gold drives at signed power and stays available for a live displacement condition', async context => {
    const {runtime, motor, writes, device, receive} = await setup(context, 2);
    assert.equal(motor.connected(), true);
    const blocks = motor.getInfo().blocks.filter(block => block.opcode && !block.hideFromPalette);
    assert(!blocks.some(block => /calibrate|driveDistance/i.test(block.opcode)));
    await motor.resetTimer();
    await motor.startTimer();
    await motor.setSpeed({SPEED: -25});
    assert.deepEqual(writes, [[uuid(2), 7], [uuid(2), 6], [uuid(2), 2, 231, 255, 0, 0]]);
    const kin = new DataView(new ArrayBuffer(20));
    kin.setInt16(6, 205, true);
    receive(7, kin);
    assert(motor.getDisplacement({DISP: 'total'}) > 20);
    runtime.emit('PROJECT_STOP_ALL');
    await motor.ble.operations;
    assert.deepEqual(writes.at(-1), [uuid(2), 3]);
    device.gatt.connected = false;
    device.dispatchEvent(new Event('gattserverdisconnected'));
    assert.equal(motor.connected(), false);
    assert.equal(motor.getDisplacement({DISP: 'total'}), 0);
});

test('two Silver slots and Gold stay connected, route commands, and stop independently', async context => {
    const runtime = new Runtime();
    const gold = new FabMotor(runtime);
    const silverA = new SilverA(runtime);
    const silverB = new SilverB(runtime);
    const pick = mockPicker(context);
    const devices = [deviceFixture(2, 'g'), deviceFixture(1, 's1'), deviceFixture(1, 's2')];
    context.after(() => Promise.all([gold.disconnect(), silverA.disconnect(), silverB.disconnect()]));
    for (const [index, motor] of [gold, silverA, silverB].entries()) {
        await pick(runtime, motor, devices[index].device);
        assert(motor.connected());
    }
    assert.deepEqual(Object.keys(runtime.peripheralExtensions), [entry.extensionId, entryA.extensionId, entryB.extensionId]);
    await Promise.all([silverA.setAngle({DEG: 20}), silverB.setAngle({DEG: 110}), gold.setSpeed({SPEED: 30})]);
    assert.deepEqual(devices.map(fixture => fixture.writes[0]), [
        [uuid(2), 2, 30, 0, 0, 0], [uuid(2), 1, 200, 0, 0, 0], [uuid(2), 1, 76, 4, 0, 0]
    ]);
    const kin = new DataView(new ArrayBuffer(20));
    kin.setInt16(6, 207, true);
    devices[0].receive(7, kin);
    assert.equal(gold.getDisplacement({DISP: 'x'}), 20.7);
    assert.equal(silverB.getDisplacement({DISP: 'x'}), 0);
    runtime.emit('PROJECT_STOP_ALL');
    await Promise.all([gold.ble.operations, silverA.ble.operations, silverB.ble.operations]);
    assert(devices.every(fixture => fixture.writes.at(-1)[1] === 3));
    await silverB.disconnect();
    const error = once(runtime, 'request-error');
    await pick(runtime, silverB, devices[1].device);
    assert.match((await error)[0].message, /assigned to Silver A/);
    assert(silverA.connected());
    assert(gold.connected());
    assert(!silverB.connected());
});

test('Silver handles signed telemetry, ignores short frames, and sends angle, color, and timer commands', async context => {
    const {motor, writes, receive} = await setup(context, 1);
    assert.equal(motor.motorKind(), 'Silver 180°');
    await motor.setAngle({DEG: 120.5});
    await motor.runFor({SPEED: 10, SEC: 10});
    await motor.setLedColor({COLOR: 0x12abff, BRIGHT: 60});
    await motor.startTimer();
    await motor.pauseTimer();
    await motor.resetTimer();
    await motor.calibrateImu();
    assert.deepEqual(writes, [
        [uuid(2), 1, 181, 4, 0, 0], [uuid(3), 18, 171, 255, 60],
        [uuid(2), 6], [uuid(2), 8], [uuid(2), 7], [uuid(2), 5]
    ]);
    const imu = new DataView(new ArrayBuffer(20));
    imu.setInt16(2, -230, true);
    imu.setInt16(12, 168, true);
    receive(4, imu);
    receive(4, new DataView(new ArrayBuffer(4)));
    assert.equal(motor.getAccel({AXIS: 'x'}), -0.23);
    assert.equal(motor.getGyro({AXIS: 'z'}), 16.8);
    const kin = new DataView(new ArrayBuffer(20));
    kin.setUint8(0, 2);
    kin.setUint8(1, 1);
    kin.setUint32(2, 10000, true);
    kin.setInt16(6, -200, true);
    kin.setInt16(12, 25, true);
    kin.setInt16(14, 20, true);
    kin.setUint16(16, 210, true);
    receive(7, kin);
    assert.equal(motor.timerState(), 'paused');
    assert.equal(motor.stationary(), true);
    assert.equal(motor.getTimer(), 10);
    assert.equal(motor.getDisplacement({DISP: 'x'}), -20);
    assert.equal(motor.getDisplacement({DISP: 'path'}), 21);
    assert.equal(motor.getDisplacement({DISP: 'total'}), 20);
    assert.equal(motor.getVelocity(), 2.5);
    assert.equal(motor.getAvgVelocity(), 2);
});
