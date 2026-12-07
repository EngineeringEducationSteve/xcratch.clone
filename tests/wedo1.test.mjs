import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {blockClass as WeDo1} from '../extensions/wedo1.js';

const report = (a, b) => [0, 0x40, a, b, 0, 0, 0, 0, 0];

class Hub extends EventTarget {
    vendorId = 0x0694;
    productId = 0x0003;
    productName = 'LEGO USB Hub';
    opened = false;
    writes = [];

    async open() { this.opened = true; }
    async close() { this.opened = false; }

    async sendReport(id, bytes) {
        assert.equal(this.opened, true);
        this.writes.push([id, ...bytes]);
    }

    input(bytes) {
        // WebHID supplies a DataView, which may start inside a larger buffer.
        const buffer = Uint8Array.of(0xff, ...bytes);
        this.dispatchEvent(Object.assign(new Event('inputreport'), {
            data: new DataView(buffer.buffer, 1)
        }));
    }
}

function setup(context) {
    const hub = new Hub();
    const hid = new EventTarget();
    hid.requestDevice = async ({filters}) => {
        assert.deepEqual(filters, [{vendorId: 0x0694, productId: 0x0003}]);
        return [hub];
    };
    context.mock.getter(globalThis, 'navigator', () => ({hid}));

    const runtime = new EventEmitter();
    const events = [];
    runtime.registerPeripheralExtension = (id, extension) => {
        assert.equal(id, 'wedo1');
        assert(extension instanceof WeDo1);
    };
    for (const name of [
        'PERIPHERAL_LIST_UPDATE', 'PERIPHERAL_SCAN_TIMEOUT', 'PERIPHERAL_REQUEST_ERROR',
        'PERIPHERAL_CONNECTED', 'PERIPHERAL_DISCONNECTED', 'PERIPHERAL_CONNECTION_LOST_ERROR'
    ]) runtime.on(name, data => events.push([name, data]));
    const extension = new WeDo1(runtime);
    const connect = async () => {
        await extension.scan();
        await extension.connect('wedo1');
    };
    context.after(() => extension.disconnect());
    return {extension, hub, hid, runtime, events, connect};
}

test('opens the USB hub and sends signed motor reports on both ports', async context => {
    const {extension, hub, runtime, events, connect} = setup(context);
    await connect();
    assert.deepEqual(events.map(([name]) => name), ['PERIPHERAL_LIST_UPDATE', 'PERIPHERAL_CONNECTED']);
    await extension.runMotor({PORT: 'A', POWER: 100});
    await extension.setDirection({PORT: 'B', DIRECTION: '-1'});
    await extension.runMotor({PORT: 'B', POWER: 50});
    await extension.runMotor({PORT: 'B', POWER: 50});
    await extension.setDirection({PORT: 'A', DIRECTION: '0'});
    runtime.emit('PROJECT_STOP_ALL');
    await extension.runMotor({PORT: 'both', POWER: 0});
    assert.deepEqual(hub.writes, [
        report(0, 0), report(127, 0), report(127, 177), report(129, 177), report(0, 0)
    ]);
    await extension.disconnect();
    assert.deepEqual(hub.writes.at(-1), report(0, 0));
    assert.equal(hub.opened, false);
    assert.equal(extension.isConnected(), false);
});

test('decodes per-port distance and tilt and clears removed sensors', async context => {
    const {extension, hub, connect} = setup(context);
    await connect();
    hub.input([0, 0, 140, 175, 28, 39]);
    assert.equal(extension.distance({PORT: 'A'}), 50);
    assert.equal(extension.distance({PORT: 'auto'}), 50);
    assert.equal(extension.tiltCode({PORT: 'B'}), 3);
    assert.equal(extension.isTilted({PORT: 'auto', TILT: 'any'}), true);
    assert.equal(extension.isTilted({PORT: 'B', TILT: '3'}), true);
    hub.input([0, 0, 212, 175, 2]);
    assert.equal(extension.distance({PORT: 'A'}), 50);
    hub.input([0, 0, 0, 239, 68, 175]);
    assert.equal(extension.distance({PORT: 'auto'}), 0);
    assert.equal(extension.distance({PORT: 'A'}), 100);
    assert.equal(extension.isTilted({PORT: 'auto', TILT: '0'}), false);
});

test('a timed command can expire on one port without overriding a newer command on the other', async context => {
    context.mock.timers.enable({apis: ['setTimeout']});
    const {extension, hub, connect} = setup(context);
    await connect();
    const timed = extension.runMotorFor({PORT: 'both', POWER: 100, SECONDS: 1});
    await extension.runMotor({PORT: 'A', POWER: 50});
    context.mock.timers.tick(1000);
    await timed;
    assert.deepEqual(hub.writes.at(-1), report(79, 0));
});

test('handles chooser cancellation, unplugging, and reconnecting', async context => {
    const {extension, hub, hid, events, connect} = setup(context);
    const chooseHub = hid.requestDevice;
    hid.requestDevice = async () => [];
    await extension.scan();
    assert.equal(events.at(-1)[0], 'PERIPHERAL_SCAN_TIMEOUT');
    hid.requestDevice = chooseHub;
    await connect();
    hub.opened = false;
    hid.dispatchEvent(Object.assign(new Event('disconnect'), {device: hub}));
    assert.equal(extension.isConnected(), false);
    assert.equal(events.at(-1)[0], 'PERIPHERAL_CONNECTION_LOST_ERROR');
    await connect();
    assert.equal(extension.isConnected(), true);
});

test('closing while USB is opening prevents a stale connection and closes the hub', async context => {
    const {extension, hub, events, connect} = setup(context);
    let beginOpen;
    const opening = new Promise(resolve => { beginOpen = resolve; });
    let finishOpen;
    hub.open = () => {
        beginOpen();
        return new Promise(resolve => {
            finishOpen = () => {
                hub.opened = true;
                resolve();
            };
        });
    };
    const connecting = connect();
    await opening;
    const closing = extension.disconnect();
    finishOpen();
    await Promise.all([closing, connecting]);
    assert.deepEqual(events.map(([name]) => name), ['PERIPHERAL_LIST_UPDATE']);
    assert.deepEqual(hub.writes, [report(0, 0)]);
    assert.equal(hub.opened, false);
});
