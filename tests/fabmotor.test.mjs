import assert from 'node:assert/strict';
import {EventEmitter, once} from 'node:events';
import test from 'node:test';
import {blockClass as FabMotor, entry} from '../extensions/sjcoeFabMotor.js';

const uuid = index => `5a43${String(index).padStart(4, '0')}-8b2f-4e6d-9c12-fab1ab000001`;

class Runtime extends EventEmitter {
    static PERIPHERAL_LIST_UPDATE = 'devices';
    static PERIPHERAL_CONNECTED = 'connected';
    static PERIPHERAL_DISCONNECTED = 'disconnected';
    static PERIPHERAL_REQUEST_ERROR = 'request-error';
    static PERIPHERAL_CONNECTION_LOST_ERROR = 'lost';
    registerPeripheralExtension(id) { assert.equal(id, entry.extensionId); }
}

async function setup(context, type) {
    const runtime = new Runtime();
    const motor = new FabMotor(runtime);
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
        id: 'fabmotor-1', name: 'FabMotor',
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
    context.mock.getter(globalThis, 'navigator', () => ({bluetooth: {async requestDevice({filters}) {
        assert.deepEqual(filters, [{services: [uuid(1)]}]);
        return device;
    }}}));
    context.after(() => motor.disconnect());
    const devices = once(runtime, 'devices');
    motor.scan();
    await devices;
    await motor.connect(device.id);
    return {runtime, motor, writes, device, receive(id, frame) {
        const characteristic = characteristics.get(uuid(id));
        characteristic.value = frame;
        characteristic.dispatchEvent(new Event('characteristicvaluechanged'));
    }};
}

test('Gold calibrated move sends 20 cm at 2 cm/s as a ten-second firmware command', async context => {
    const {runtime, motor, writes, device} = await setup(context, 2);
    assert.equal(motor.connected(), true);
    assert.equal(motor.motorKind(), 'Gold 360°');
    await motor.driveDistance({DISTANCE: 20, RATE: 2});
    assert.match(motor.status(), /Calibrate/);
    await motor.setAngle({DEG: 90});
    assert.equal(writes.length, 0);
    motor.setDriveCalibration({POWER: -25, RATE: 2});
    const move = motor.driveDistance({DISTANCE: 20, RATE: 2});
    await motor.ble.operations;
    assert.deepEqual(writes[0], [uuid(2), 2, 231, 255, 16, 39]);
    runtime.emit('PROJECT_STOP_ALL');
    await move;
    await motor.ble.operations;
    assert.deepEqual(writes.at(-1), [uuid(2), 3]);
    device.gatt.connected = false;
    device.dispatchEvent(new Event('gattserverdisconnected'));
    assert.equal(motor.connected(), false);
    assert.equal(motor.getVelocity(), 0);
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
