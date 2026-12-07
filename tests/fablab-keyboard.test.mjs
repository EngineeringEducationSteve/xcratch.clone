import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {blockClass as FabBeats} from '../extensions/fabbeats.js';
import {blockClass as FabKey} from '../extensions/fabkey.js';
import {blockClass as CodeBuilder} from '../extensions/codebuilderfablab.js';
import {blockClass as GardenSensor} from '../extensions/fabgardensensor.js';
import {blockClass as FabASketch} from '../extensions/fabasketch.js';

function setup(Extension) {
    const runtime = new EventEmitter();
    const events = [];
    runtime.startHats = (opcode, fields) => events.push([opcode, fields?.KEY]);
    const extension = new Extension(runtime);
    const press = (...keys) => keys.forEach(key => runtime.emit('KEY_PRESSED', key));
    return {runtime, extension, press, events};
}

test('FabBeats accepts 0–9 and A–F, and FabKey accepts A–F', () => {
    const cases = [
        [FabBeats, 'fabbeats_whenPad', '0123456789abcdef'],
        [FabKey, 'fabkey_whenTag', 'abcdef']
    ];
    for (const [Extension, opcode, keys] of cases) {
        const {press, events} = setup(Extension);
        press(...keys, 'G', 'enter', 'left arrow');
        assert.deepEqual(events, [...keys.toUpperCase()].map(key => [opcode, key]));
    }
    const {press, events} = setup(FabKey);
    press('1');
    assert.deepEqual(events, []);
});

test('CodeBuilder exposes the screenshot ranges and both direction hats', () => {
    const {extension, press, events} = setup(CodeBuilder);
    assert.deepEqual(extension.getInfo().menus.whenTemperature.items.map(({text}) => text), [
        '30–44 (key A)', '45–59 (key B)', '60–74 (key C)', '75–89 (key D)',
        '90–100 (key E)', '100–120 (key F)'
    ]);
    press('w', 'f');
    assert.deepEqual(events, [
        ['codebuilderfablab_whenTilt', 'W'], ['codebuilderfablab_whenGesture', 'W'],
        ['codebuilderfablab_whenTemperature', 'F']
    ]);
});

test('Fab-A-Sketch preserves screen directions and the shared Left/Black key', () => {
    const {extension, press, events} = setup(FabASketch);
    const directions = extension.getInfo().menus.whenMove.items;
    assert.equal(directions.find(({value}) => value === 'S').text, 'Up (key S)');
    assert.equal(directions.find(({value}) => value === 'W').text, 'Down (key W)');
    press('d', 'a', 's', 'x', 'z');
    assert.deepEqual(events, [
        ['fabasketch_whenMove', 'D'],
        ['fabasketch_whenMove', 'A'], ['fabasketch_whenColor', 'A'],
        ['fabasketch_whenMove', 'S'], ['fabasketch_whenColor', 'X'],
        ['fabasketch_whenPenToggle', undefined]
    ]);
});

test('Garden Sensor commits all three firmware ranges on the final Enter', context => {
    context.mock.timers.enable({apis: ['Date']});
    const {extension, runtime, press, events} = setup(GardenSensor);
    press('a', 'enter', 'k', 'enter', '0', 'enter', 'l', 'enter', 'b');
    assert.deepEqual(events, []);
    assert.equal(extension.lastRange({MEASUREMENT: 'temperature'}), '');

    press('Enter');
    const completeReport = [
        ['fabgardensensor_whenTemperature', '0'], ['fabgardensensor_whenPressure', 'L'],
        ['fabgardensensor_whenHumidity', 'B'], ['fabgardensensor_whenReport', undefined]
    ];
    assert.deepEqual(events, completeReport);
    assert.equal(extension.lastRange({MEASUREMENT: 'temperature'}), '< 10 °C');
    assert.equal(extension.lastRange({MEASUREMENT: 'pressure'}), '1015 to < 1016 hPa');
    assert.equal(extension.lastRange({MEASUREMENT: 'humidity'}), '35 to < 37 %');

    context.mock.timers.tick(2000);
    press('0', 'enter', 'l', 'enter', 'b', 'enter');
    assert.deepEqual(events, [...completeReport, ...completeReport]);
    runtime.emit('RUNTIME_DISPOSED');
    assert.equal(extension.lastRange({MEASUREMENT: 'temperature'}), '');
});

test('Garden Sensor discards interrupted reports and resynchronizes on a temperature key', context => {
    context.mock.timers.enable({apis: ['Date']});
    const {extension, press, events} = setup(GardenSensor);
    press('1', 'enter');
    context.mock.timers.tick(1500);
    press('l', 'enter', 'a', 'enter');
    press('5', 'enter', 'i', 'enter', 'd', 'enter');
    assert.deepEqual(events, []);
    press('1', 'enter', 'k', 'enter', '9', 'enter', 't', 'enter', 'j', 'enter');
    assert.equal(events.length, 4);
    assert.equal(extension.lastRange({MEASUREMENT: 'temperature'}), '≥ 33 °C');
    assert.equal(extension.lastRange({MEASUREMENT: 'pressure'}), '≥ 1023 hPa');
    assert.equal(extension.lastRange({MEASUREMENT: 'humidity'}), '≥ 51 %');
});
