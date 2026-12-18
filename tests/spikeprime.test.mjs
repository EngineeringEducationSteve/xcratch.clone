import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {encodePrimeMessage, PrimeMessageStream} from '../extensions/spikeprime-protocol.js';
import {blockClass as Prime} from '../extensions/spikeprime.js';
import {SpikePrimePythonConsole} from '../extensions/spikeprime-python-console.js';

const service = '0000fd02-0000-1000-8000-00805f9b34fb';
const rx = '0000fd02-0001-1000-8000-00805f9b34fb';
const tx = '0000fd02-0002-1000-8000-00805f9b34fb';

test('Prime framing preserves data across fragments and interleaved priority messages', () => {
    assert.deepEqual([...encodePrimeMessage([0], {priority: true})], [1, 0, 0, 2]); // LEGO InfoRequest
    assert.deepEqual([...encodePrimeMessage([0])], [0, 0, 2]);
    assert.deepEqual([...encodePrimeMessage([40, 100, 0])], [6, 43, 103, 0, 2]);
    const long = Array.from({length: 256}, (_, i) => i);
    const frame = encodePrimeMessage(long);
    const urgent = encodePrimeMessage([31, 0]);
    const stream = new PrimeMessageStream();
    const seen = [];
    const save = bytes => seen.push([...bytes]);
    stream.push(frame.slice(0, 64), save);
    stream.push(Uint8Array.of(1, ...urgent, ...frame.slice(64), ...encodePrimeMessage([41, 0])), save);
    assert.deepEqual(seen, [[31, 0], long, [41, 0]]);
});

class Runtime extends EventEmitter {
    static PERIPHERAL_LIST_UPDATE = 'devices';
    static PERIPHERAL_CONNECTED = 'connected';
    static PERIPHERAL_DISCONNECTED = 'disconnected';
    static PERIPHERAL_REQUEST_ERROR = 'request-error';
    static PERIPHERAL_CONNECTION_LOST_ERROR = 'lost';
    registerPeripheralExtension(id, extension) {
        assert.equal(id, 'spikeprime');
        assert(extension instanceof Prime);
    }
}

function setup(context, product = 0, {needsPriority = false, packetSize = 20, acknowledgeMotor = true} = {}) {
    const notify = Object.assign(new EventTarget(), {
        async startNotifications() {}
    });
    const emitMessage = message => {
        const bytes = encodePrimeMessage(message);
        for (let i = 0; i < bytes.length; i += 8) {
            const packet = bytes.slice(i, i + 8);
            notify.value = new DataView(packet.buffer);
            notify.dispatchEvent(new Event('characteristicvaluechanged'));
        }
    };
    const outgoing = [];
    const writePackets = [];
    const stream = new PrimeMessageStream();
    const writer = {
        properties: {writeWithoutResponse: true},
        async writeValueWithoutResponse(packet) {
            writePackets.push([...packet]);
            // A hub that starts unsynchronized ignores requests without a frame-start marker.
            if (needsPriority && packet[0] !== 1) return;
            stream.push(packet, bytes => {
                outgoing.push([...bytes]);
                if (bytes[0] === 0) {
                    emitMessage([1, 1, 0, 0, 0, 1, 6, 0, 0, packetSize, 0, 0, 2, 20, 0, product, 0]);
                } else if (bytes[0] === 40) {
                    emitMessage([41, 0]);
                } else if (bytes[0] === 30) {
                    emitMessage([31, 0]);
                } else if (bytes[0] === 50 && acknowledgeMotor) {
                    emitMessage([50, 5, 0, 70, 83, 80, 49, 1]);
                }
            });
        }
    };
    const device = Object.assign(new EventTarget(), {
        id: 'prime', name: 'Prime Hub',
        gatt: {
            connected: false,
            async connect() { this.connected = true; return this; },
            disconnect() { this.connected = false; },
            async getPrimaryService(uuid) {
                assert.equal(uuid, service);
                return {async getCharacteristic(uuid) {
                    assert([tx, rx].includes(uuid));
                    return uuid === tx ? notify : writer;
                }};
            }
        }
    });
    context.mock.getter(globalThis, 'navigator', () => ({
        bluetooth: {async requestDevice({filters}) {
            assert.deepEqual(filters, [{services: [service]}]);
            return device;
        }}
    }));
    const runtime = new Runtime();
    const extension = new Prime(runtime);
    const connect = async () => {
        const chosen = new Promise(resolve => runtime.once('devices', resolve));
        extension.scan();
        await chosen;
        await extension.connect(device.id);
    };
    context.after(() => extension.disconnect());
    return {extension, outgoing, runtime, connect, emitMessage, writePackets};
}

test('Prime negotiates the stock hub and decodes readings from ports A–F', async context => {
    const {extension, outgoing, connect, emitMessage} = setup(context);
    await connect();
    assert.equal(extension.isConnected(), true);
    await extension.sendMotorState(extension.session);
    assert.deepEqual(outgoing, [[0], [40, 100, 0]]);
    const payload = [
        0, 73,
        1, 0, 0, 255, 255, 55, 0, 234, 255, ...new Uint8Array(12),
        10, 5, 48, 0, 0, 0, 0, 0, 6, 255, 255, 255,
        11, 4, 58, 1,
        12, 3, 9, 0, 0, 0, 0, 0, 0,
        13, 1, 44, 1
    ];
    emitMessage([60, payload.length, 0, ...payload]);
    assert.equal(extension.battery(), 73);
    assert.equal(extension.orientation({AXIS: 'yaw'}), -1);
    assert.equal(extension.orientation({AXIS: 'pitch'}), 55);
    assert.equal(extension.motorPosition({PORT: 'F'}), -250);
    assert.equal(extension.force({PORT: 'E'}), 58);
    assert.equal(extension.pressed({PORT: 'E'}), true);
    assert.equal(extension.color({PORT: 'D'}), 'red');
    assert.equal(extension.distance({PORT: 'B'}), 300);
    assert.equal(extension.distance({PORT: 'C'}), -1);
    await extension.disconnect();
    assert.equal(extension.battery(), 0);
});

test('Prime tries standard BLE framing before retrying with priority framing', async context => {
    const {extension, connect, writePackets} = setup(context, 0, {needsPriority: true});
    await connect();
    assert.equal(extension.isConnected(), true);
    assert.deepEqual(writePackets.slice(0, 3), [[0, 0, 2], [0, 0, 2], [1, 0, 0, 2]]);
});

test('Prime sends BLE frames in the packet size advertised by the hub', async context => {
    const {extension, connect, outgoing, writePackets} = setup(context, 0, {packetSize: 8});
    await connect();
    await extension.startBridge({SLOT: 2});
    assert.equal(extension.bridgeReady(), true);
    assert.equal(outgoing.at(-1)[0], 50);
    assert.equal(writePackets.at(-2).length, 8);
    assert(writePackets.at(-1).length <= 8);
});

test('Prime can start the bridge, drive signed speeds, and stop all motors', async context => {
    const {extension, outgoing, runtime, connect} = setup(context);
    await connect();
    await extension.startBridge({SLOT: 7});
    assert(outgoing.some(message => message.join(',') === '30,0,7'));
    // An idle state probes the bridge. Advance one heartbeat without real time.
    await extension.sendMotorState(extension.session);
    assert.equal(extension.bridgeReady(), true);
    await extension.runMotor({PORT: 'F', SPEED: -125});
    assert.deepEqual(outgoing.at(-1), [50, 10, 0, 70, 83, 80, 49, 100, 100, 100, 100, 100, 0]);
    runtime.emit('PROJECT_STOP_ALL');
    await extension.session.sending;
    assert.deepEqual(outgoing.at(-1).slice(-6), [100, 100, 100, 100, 100, 100]);
});

test('Prime translates the displayed slot and waits for a console acknowledgement before moving', async context => {
    const {extension, outgoing, connect, emitMessage} = setup(context, 0, {acknowledgeMotor: false});
    await connect();
    let started = false;
    const start = extension.startBridgeInHubSlot({SLOT: 1}).then(() => { started = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert(outgoing.some(message => message.join(',') === '30,0,0'));
    assert.equal(started, false);
    assert.equal(extension.bridgeReady(), false);
    emitMessage([33, ...new TextEncoder().encode('@@FSP1:READY\r\n@@FSP1:LIGHTS\r\n@@FSP1:ACK\r\n')]);
    await start;
    assert.equal(extension.bridgeStatus(), 'Ready');
    await extension.runMotor({PORT: 'A', SPEED: -50});
    assert.equal(new TextDecoder().decode(Uint8Array.from(outgoing.at(-1).slice(3))), 'FSP1,-50,0,0,0,0,0');
    await extension.setHubPixel({X: 5, Y: 2, BRIGHTNESS: 140});
    await extension.fillHubMatrix({BRIGHTNESS: 40});
    await extension.clearHubMatrix();
    await extension.setHubPowerLight({COLOR: 'blue'});
    assert.deepEqual(outgoing.slice(-4).map(frame => {
        assert.equal(frame[0], 50);
        assert.equal(frame[1], frame.length - 3);
        return new TextDecoder().decode(Uint8Array.from(frame.slice(3)));
    }), ['FSP1,L,P,4,1,100', 'FSP1,L,F,40', 'FSP1,L,C', 'FSP1,L,B,3']);
    emitMessage([32, 0]);
    emitMessage([32, 1]);
    assert.equal(extension.bridgeReady(), false);
    assert.match(extension.bridgeStatus(), /stopped/);
});

test('Prime rejects a different LEGO product sharing the same BLE service', async context => {
    const {extension, runtime, connect, outgoing} = setup(context, 2);
    const error = new Promise(resolve => runtime.once('request-error', resolve));
    await connect();
    assert.match((await error).message, /SPIKE Prime hub/);
    assert.equal(extension.isConnected(), false);
    assert.deepEqual(outgoing, [[0]]);
});


test('USB retries startup, recovers a replaced input stream and stops motors on disconnect', async context => {
    const outgoing = [];
    const runtime = new Runtime();
    const extension = new Prime(runtime);
    const stream = new PrimeMessageStream();
    let input;
    let identificationAttempts = 0;
    let bridgeStarted = false;
    let closed = false;
    const deliver = (...messages) => {
        const bytes = Uint8Array.from(messages.flatMap(message => [...encodePrimeMessage(message)]));
        input.enqueue(bytes.slice(0, 2));
        input.enqueue(bytes.slice(2));
    };
    const port = {
        async open(options) {
            assert.deepEqual(options, {baudRate: 115200});
            this.readable = new ReadableStream({start(controller) { input = controller; }});
            this.writable = new WritableStream({
                write(packet) {
                    assert.notEqual(packet[0], 1);
                    stream.push(packet, bytes => {
                        outgoing.push([...bytes]);
                        if (bytes[0] === 0 && ++identificationAttempts === 2) {
                            deliver([1, 1, 0, 0, 0, 1, 6, 0, 0, 20, 0, 0, 2, 20, 0, 0, 0]);
                        } else if (bytes[0] === 40) {
                            deliver([41, 0], [60, 2, 0, 0, 91]);
                        } else if (bytes[0] === 30) {
                            bridgeStarted = true;
                            deliver([31, 0]);
                        } else if (bytes[0] === 50 && bridgeStarted) {
                            deliver([50, 5, 0, 70, 83, 80, 49, 1]);
                        }
                    });
                }
            });
        },
        async setSignals(signals) { assert.deepEqual(signals, {dataTerminalReady: true}); },
        async close() {
            assert.equal(this.readable.locked, false);
            assert.equal(this.writable.locked, false);
            closed = true;
        }
    };
    context.mock.getter(globalThis, 'navigator', () => ({
        serial: {async requestPort(options) {
            assert.deepEqual(options, {filters: [{usbVendorId: 0x0694, usbProductId: 0x0009}]});
            return port;
        }}
    }));
    context.after(() => extension.disconnect());

    const chosen = new Promise(resolve => runtime.once('PERIPHERAL_LIST_UPDATE', resolve));
    extension.scan({method: 'usb'});
    const list = await chosen;
    await extension.connect(Object.values(list)[0].peripheralId);
    assert.equal(extension.isConnected(), true);
    assert.equal(identificationAttempts, 2);
    await extension.sendMotorState(extension.session);
    assert.deepEqual(outgoing, [[0], [0], [40, 100, 0]]);
    assert.equal(extension.battery(), 91);
    input.enqueue(encodePrimeMessage([60, 2, 0, 0, 21]).slice(0, -1));
    await new Promise(resolve => setImmediate(resolve));
    const previousInput = input;
    const recovered = new Promise(resolve => {
        port.readable = new ReadableStream({start(controller) { input = controller; }, pull: resolve});
    });
    const lost = [];
    runtime.on('PERIPHERAL_CONNECTION_LOST_ERROR', error => lost.push(error));
    previousInput.error(new DOMException('Input buffer overrun', 'BufferOverrunError'));
    await recovered;
    deliver([60, 2, 0, 0, 84]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(extension.battery(), 84);
    assert.equal(extension.isConnected(), true);
    assert.deepEqual(lost, []);
    await extension.startBridge({SLOT: 7});
    await extension.sendMotorState(extension.session);
    assert.equal(extension.bridgeReady(), true);
    await extension.runMotor({PORT: 'A', SPEED: 25});
    assert.equal(outgoing.at(-1)[7], 125);
    await extension.disconnect();
    assert.deepEqual(outgoing.at(-1).slice(-6), Array(6).fill(100));
    assert.equal(extension.isConnected(), false);
    assert.equal(closed, true);
});

test('USB chooser cancellation leaves the extension ready to retry', async context => {
    const runtime = new Runtime();
    const extension = new Prime(runtime);
    context.mock.getter(globalThis, 'navigator', () => ({
        serial: {async requestPort() { throw new DOMException('Cancelled', 'NotFoundError'); }}
    }));
    for (let i = 0; i < 2; i++) {
        const cancelled = new Promise(resolve => runtime.once('PERIPHERAL_SCAN_TIMEOUT', resolve));
        extension.scan({method: 'usb'});
        await cancelled;
        assert.equal(extension.isConnected(), false);
    }
});

test('CodeBuilder USB mode starts an in-memory console program and uses existing sensor and motor blocks', async context => {
    const runtime = new Runtime();
    const extension = new Prime(runtime);
    const writes = [];
    let controller;
    let closed = false;
    const port = {
        async open(options) {
            assert.deepEqual(options, {baudRate: 115200});
            this.readable = new ReadableStream({start(input) { controller = input; }});
            this.writable = new WritableStream({write(bytes) {
                const text = new TextDecoder().decode(bytes);
                writes.push(text);
                const encoder = new TextEncoder();
                if (text === '\x01') {
                    controller.enqueue(encoder.encode('raw REPL; CTRL-B to exit\r\n'));
                    controller.enqueue(encoder.encode('>'));
                }
                if (text === '\x04') {
                    const firstPort = [360, 9, 320, 55, 1];
                    const otherPorts = Array.from({length: 5}, () => [0, -1, -1, 0, 0]).flat();
                    controller.enqueue(encoder.encode('OK@@FS'));
                    controller.enqueue(encoder.encode('P1:' + [78, 1.2, -3, 9, ...firstPort, ...otherPorts].join(',') + '\r\n'));
                }
            }});
        },
        async setSignals() { assert.fail('CodeBuilder opens its serial port without setting modem signals'); },
        async close() {
            assert.equal(this.readable.locked, false);
            assert.equal(this.writable.locked, false);
            closed = true;
        }
    };
    context.mock.getter(globalThis, 'navigator', () => ({
        serial: {async requestPort(options) {
            assert.deepEqual(options, {filters: [{usbVendorId: 0x0694}]});
            return port;
        }}
    }));
    context.after(() => extension.disconnect());
    const chosen = new Promise(resolve => runtime.once('PERIPHERAL_LIST_UPDATE', resolve));
    extension.scan({method: 'python-console'});
    await extension.connect(Object.values(await chosen)[0].peripheralId);
    assert.deepEqual(writes.slice(0, 3), ['\x03', '\x03', '\x01']);
    assert(writes.slice(3, -1).every(chunk => chunk.length <= 64));
    assert.match(writes.slice(3, -1).join(''), /select\.select/);
    assert.equal(writes.at(-1), '\x04');
    assert.equal(extension.bridgeReady(), true);
    assert.equal(extension.battery(), 78);
    assert.equal(extension.orientation({AXIS: 'pitch'}), -3);
    assert.equal(extension.motorPosition({PORT: 'A'}), 360);
    assert.equal(extension.color({PORT: 'A'}), 'red');
    assert.equal(extension.distance({PORT: 'A'}), 320);
    assert.equal(extension.force({PORT: 'A'}), 55);
    assert.equal(extension.pressed({PORT: 'A'}), true);
    const startupWrites = writes.length;
    await extension.startBridge({SLOT: 7});
    assert.equal(writes.length, startupWrites);
    await extension.runMotor({PORT: 'A', SPEED: -25});
    assert.equal(writes.at(-1), 'M,-25,0,0,0,0,0\n');
    await extension.setHubPowerLight({COLOR: 'red'});
    assert.equal(writes.at(-1), 'L,B,9\n');
    await extension.disconnect();
    assert.deepEqual(writes.slice(-2), ['M,0,0,0,0,0,0\n', '\x03\x02']);
    assert.equal(closed, true);
});

test('CodeBuilder USB reports the Python error returned by the hub', async () => {
    const encoder = new TextEncoder();
    const consoleLink = new SpikePrimePythonConsole(async bytes => {
        const text = new TextDecoder().decode(bytes);
        if (text === '\x01') consoleLink.receive(encoder.encode('raw REPL; CTRL-B to exit\r\n>'));
        if (text === '\x04') consoleLink.receive(encoder.encode('OK\x04Traceback (most recent call last):\r\nImportError: missing module\r\n\x04>'));
        return true;
    }, () => assert.fail('no readings should be delivered'));
    await assert.rejects(consoleLink.start(), /ImportError: missing module/);
});
