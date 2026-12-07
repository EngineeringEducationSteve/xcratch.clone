import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {blockClass as NeoPixelGrids} from '../extensions/neopixelgrids.js';

function setup(context, writeFrame) {
    const frames = [];
    const port = Object.assign(new EventTarget(), {
        writable: null,
        async open(options) {
            assert.deepEqual(options, {baudRate: 115200});
            assert.equal(this.writable, null);
            this.writable = new WritableStream({
                write(bytes) {
                    const frame = new TextDecoder().decode(bytes);
                    frames.push(frame);
                    return writeFrame?.(frame);
                }
            });
        },
        async close() {
            assert.equal(this.writable.locked, false);
            this.writable = null;
        }
    });
    const serial = {
        async requestPort(...options) {
            assert.deepEqual(options, []);
            return port;
        }
    };
    context.mock.getter(globalThis, 'navigator', () => ({serial}));

    const runtime = new EventEmitter();
    runtime.registerPeripheralExtension = (id, extension) => {
        assert.equal(id, 'neopixelgrids');
        assert(extension instanceof NeoPixelGrids);
    };
    const extension = new NeoPixelGrids(runtime);
    const connect = async () => {
        const selected = new Promise(resolve => runtime.once('PERIPHERAL_LIST_UPDATE', resolve));
        await extension.scan();
        const list = await selected;
        await extension.connect(list.neopixelgrids.peripheralId);
    };
    context.after(() => extension.disconnect());
    return {extension, frames, port, serial, runtime, connect};
}

test('sends one black or filled Spotlight frame of the correct size for each grid', async context => {
    const {extension, frames, connect} = setup(context);
    assert.equal(extension.showGrid(), undefined);
    await connect();
    assert.equal(extension.isConnected(), true);
    assert.deepEqual(frames, []);

    for (const [size, count] of [['5x5', 25], ['8x4', 32], ['8x8', 64], ['13x9', 117]]) {
        extension.setSize({SIZE: size});
        await extension.showGrid();
        assert.equal(frames.at(-1), '000000000'.repeat(count) + '\n');
        extension.fill({COLOR: '#ff000a'});
        await extension.showGrid();
        assert.equal(frames.at(-1), '255000010'.repeat(count) + '\n');
    }
});

test('interpolates each RGB channel along the selected axis and addresses pixels in row-major order', async context => {
    const {extension, frames, connect} = setup(context);
    await connect();
    extension.setSize({SIZE: '8x4'});
    extension.gradient({DIRECTION: 'horizontal', START: '#000', END: '#ff7046'});
    await extension.showGrid();
    const horizontal = '000000000036016010073032020109048030146064040182080050219096060255112070';
    assert.equal(frames.at(-1), horizontal.repeat(4) + '\n');

    extension.gradient({DIRECTION: 'vertical', START: '#3006ff', END: '#000'});
    extension.setPixel({COLUMN: 2, ROW: 3, COLOR: 0x1a2030});
    extension.setPixel({COLUMN: 9, ROW: 1, COLOR: '#fff'});
    extension.setPixel({COLUMN: 2, ROW: 0, COLOR: '#fff'});
    extension.setPixel({COLUMN: 1.5, ROW: 1, COLOR: '#fff'});
    await extension.showGrid();
    const rows = [
        '048006255'.repeat(8), '032004170'.repeat(8),
        '016002085' + '026032048' + '016002085'.repeat(6), '000000000'.repeat(8)
    ];
    assert.equal(frames.at(-1), rows.join('') + '\n');
});

test('queues snapshots of frames even when later drawing changes the buffer', async context => {
    let releaseWrite;
    const gate = new Promise(resolve => { releaseWrite = resolve; });
    let firstWrite;
    const started = new Promise(resolve => { firstWrite = resolve; });
    const {extension, frames, connect} = setup(context, frame => {
        if (frame.startsWith('255000000')) {
            firstWrite();
            return gate;
        }
    });
    await connect();
    extension.fill({COLOR: '#f00'});
    const red = extension.showGrid();
    await started;
    extension.fill({COLOR: '#0f0'});
    const green = extension.showGrid();
    extension.fill({COLOR: '#00f'});
    assert.deepEqual(frames, ['255000000'.repeat(25) + '\n']);
    releaseWrite();
    await Promise.all([red, green]);
    assert.deepEqual(frames, ['255000000'.repeat(25) + '\n', '000255000'.repeat(25) + '\n']);
});

test('can retry after cancelling and resets the drawing when the grid reconnects', async context => {
    const {extension, port, serial, runtime, frames, connect} = setup(context);
    const requestPort = serial.requestPort;
    serial.requestPort = async () => { throw new DOMException('No port selected', 'NotFoundError'); };
    const cancelled = new Promise(resolve => runtime.once('PERIPHERAL_SCAN_TIMEOUT', resolve));
    await extension.scan();
    await cancelled;

    serial.requestPort = requestPort;
    await connect();
    extension.setSize({SIZE: '13x9'});
    extension.fill({COLOR: '#f00'});
    const lost = new Promise(resolve => runtime.once('PERIPHERAL_CONNECTION_LOST_ERROR', resolve));
    port.dispatchEvent(new Event('disconnect'));
    assert.match((await lost).message, /unplugged/);
    assert.equal(extension.isConnected(), false);
    assert.equal(extension.showGrid(), undefined);

    await connect();
    await extension.showGrid();
    assert.deepEqual(frames, ['000000000'.repeat(117) + '\n']);
});
