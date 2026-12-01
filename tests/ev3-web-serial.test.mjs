import assert from 'node:assert/strict';
import test from 'node:test';
import {Ev3WebSerial} from '../extensions/ev3-web-serial.js';

class Runtime {
    static PERIPHERAL_LIST_UPDATE = 'list';
    static PERIPHERAL_SCAN_TIMEOUT = 'scan-timeout';
    static PERIPHERAL_CONNECTED = 'connected';
    static PERIPHERAL_DISCONNECTED = 'disconnected';
    static PERIPHERAL_REQUEST_ERROR = 'request-error';
    static PERIPHERAL_CONNECTION_LOST_ERROR = 'connection-lost';

    events = [];
    emit(event, data) { this.events.push([event, data]); }
}

function createPort(onWrite) {
    let input;
    const writes = [];
    const device = {
        async open(options) {
            assert.deepEqual(options, {baudRate: 115200});
            this.readable = new ReadableStream({start(controller) { input = controller; }});
            this.writable = new WritableStream({
                write(bytes) { writes.push([...bytes]); onWrite(input, bytes); }
            });
        },
        async close() {
            assert.equal(this.readable.locked, false);
            assert.equal(this.writable.locked, false);
            this.closed = true;
        }
    };
    return {device, writes, input: () => input};
}

function mockChooser(requestPort) {
    Object.defineProperty(navigator, 'serial', {configurable: true, value: {requestPort}});
}

test('verifies the EV3, frames split and coalesced replies, and closes both serial streams', async () => {
    const reply = Uint8Array.of(3, 0, 2, 0, 2);
    const {device, writes, input} = createPort((controller, bytes) => {
        if (bytes[2] !== 0x45) return;
        assert.deepEqual([...bytes], [11, 0, 0x45, 0x33, 0, 33, 0, 0x98, 0x81, 32, 0x60, 0xe1, 0x20]);
        const response = Uint8Array.of(36, 0, 0x45, 0x33, 2, ...Array(33).fill(126));
        controller.enqueue(response.subarray(0, 1));
        controller.enqueue(response.subarray(1));
    });
    mockChooser(async options => {
        assert.deepEqual(options, {filters: [{bluetoothServiceClassId: '00001101-0000-1000-8000-00805f9b34fb'}]});
        return device;
    });
    const runtime = new Runtime();
    const messages = [];
    let processedBoth;
    const received = new Promise(resolve => { processedBoth = resolve; });
    const transport = new Ev3WebSerial(runtime, 'ev3', {}, () => {}, assert.fail, ({message}) => {
        messages.push([...Buffer.from(message, 'base64')]);
        if (messages.length === 2) processedBoth();
    });
    await Promise.resolve();
    assert.equal(runtime.events.at(-1)[0], Runtime.PERIPHERAL_LIST_UPDATE);
    await transport.connectPeripheral('ev3');
    assert.equal(runtime.events.at(-1)[0], Runtime.PERIPHERAL_CONNECTED);
    input().enqueue(Uint8Array.of(...reply, ...reply));
    await received;
    assert.deepEqual(messages, [[...reply], [...reply]]);
    await transport.sendMessage({message: 'AwAAAAI='});
    assert.deepEqual(writes.at(-1), [3, 0, 0, 0, 2]);
    await transport.disconnect();
    assert.equal(transport.isConnected(), false);
    assert.equal(device.closed, true);
});

test('rejects a serial device that does not return a valid EV3 discovery reply', async () => {
    const {device} = createPort(controller => controller.enqueue(Uint8Array.of(3, 0, 0x45, 0x33, 4)));
    mockChooser(async () => device);
    const runtime = new Runtime();
    let resets = 0;
    const transport = new Ev3WebSerial(runtime, 'ev3', {}, assert.fail, () => { resets++; }, assert.fail);
    await Promise.resolve();
    await transport.connectPeripheral('ev3');
    assert.equal(transport.isConnected(), false);
    assert.equal(runtime.events.at(-1)[0], Runtime.PERIPHERAL_REQUEST_ERROR);
    assert.equal(resets, 1);
    await transport.disconnect();
    assert.equal(device.closed, true);
});

test('allows the student to cancel the serial chooser and retry', async () => {
    mockChooser(async () => { throw new DOMException('No port selected', 'NotFoundError'); });
    const runtime = new Runtime();
    new Ev3WebSerial(runtime, 'ev3', {}, assert.fail, assert.fail, assert.fail);
    await Promise.resolve();
    assert.deepEqual(runtime.events, [[Runtime.PERIPHERAL_SCAN_TIMEOUT, undefined]]);
});
