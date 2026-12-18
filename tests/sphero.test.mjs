import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {SpheroRobot} from '../extensions/sphero-robot.js';
import {blockClass as Bolt} from '../extensions/spherobolt.js';
import {blockClass as Rvr} from '../extensions/spherorvr.js';
import {encodePattern} from '../extensions/neopixel-pattern.js';

const errors = {onError: assert.fail, onLoss: assert.fail};

function wire(body) {
    const escapes = new Map([[0x8d, 0x05], [0xd8, 0x50], [0xab, 0x23]]);
    const checksum = 255 - (body.reduce((sum, byte) => sum + byte, 0) & 255);
    return [0x8d, ...[...body, checksum].flatMap(byte => escapes.has(byte) ? [0xab, escapes.get(byte)] : [byte]), 0xd8];
}

function sendNotification(robot, command, payload) {
    const frame = wire([0x20, 0x12, 0x18, command, 255, ...payload]);
    robot.receive(frame.slice(0, 7));
    robot.receive(frame.slice(7));
}

test('RVR yaw streams stop an in-place turn within tolerance, across the heading wrap', async () => {
    const robot = new SpheroRobot('rvr-serial', errors);
    const writes = [];
    robot.write = async bytes => writes.push([...bytes]);
    const imu = yaw => {
        const data = Buffer.alloc(36);
        data.writeUInt32BE(Math.round((yaw + 180) * 0xffffffff / 360), 8);
        sendNotification(robot, 0x3d, [1, ...data]);
    };
    try {
        assert.equal(robot.turn('left', 45, 20), false);
        imu(170);
        const finished = robot.turn('left', 45, 20);
        await delay(0);
        assert.deepEqual(writes[0], wire([0x18, 2, 0x16, 0x35, 0, 25, 0, 1]));
        imu(-156);
        assert.equal(writes.length, 1);
        imu(-151);
        await finished;
        assert.deepEqual(writes[1], wire([0x18, 2, 0x16, 0x42, 1]));
    } finally {
        await robot.close();
    }
});

test('BOLT decodes motion telemetry and turns a saved matrix drawing into fill and pixel commands', async () => {
    const robot = new SpheroRobot('bolt', errors);
    try {
        const frame = Buffer.alloc(52);
        for (let index = 0; index < 13; index++) frame.writeFloatBE(index, index * 4);
        sendNotification(robot, 2, frame);
        assert.equal(robot.telemetry.yaw, 2);
        assert.deepEqual(robot.telemetry.position, [600, 700]);

        const writes = [];
        robot.send = async (...args) => writes.push(args);
        const runtime = new EventEmitter();
        runtime.registerPeripheralExtension = () => {};
        const bolt = new Bolt(runtime);
        const rvr = new Rvr(runtime);
        bolt.robot = robot;
        robot.ready = true;
        assert.equal(bolt.orientation({ANGLE: 'yaw'}), 2);
        assert.equal(rvr.orientation({ANGLE: 'yaw'}), 0);
        await bolt.fillGrid({COLOR: '#22aacc'});
        assert.deepEqual(writes.pop(), [0x1a, 0x2f, 2, [34, 170, 204], true]);
        const pixels = new Uint8Array(192);
        pixels.set([255, 128, 0], 189);
        await bolt.showPattern({PATTERN: encodePattern('8x8', pixels)});
        assert.deepEqual(writes, [
            [0x1a, 0x2f, 2, [0, 0, 0], true],
            [0x1a, 0x2d, 2, [7, 7, 255, 128, 0], true]
        ]);
        runtime.emit('PROJECT_STOP_ALL');
        assert.deepEqual(writes.at(-1), [0x16, 7, 2, [0, 0, 0, 0]]);
    } finally {
        await robot.close();
    }
});
