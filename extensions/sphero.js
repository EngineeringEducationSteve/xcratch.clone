import {SpheroRobot} from './sphero-robot.js';
import {createPatternField} from './neopixel-pattern-field.js';
import {decodePattern, encodePattern} from './neopixel-pattern.js';

const modelInfo = {
    spherobolt: {name: 'Sphero BOLT', color: '#246bb0', bolt: true,
        description: 'Roll, read sensors, and draw in color on the BOLT’s 8 × 8 matrix.'},
    spherorvr: {name: 'Sphero RVR / RVR+', color: '#4e6651',
        description: 'Drive, light up, and read the RVR or RVR+ over Bluetooth or USB serial.'}
};

const blank = () => Array(64).fill('0,0,0');
const axes = ['x', 'y', 'z'];
const xy = axes.slice(0, 2);
const number = defaultValue => ({type: 'number', defaultValue});
const menu = (name, defaultValue) => ({type: 'string', menu: name, defaultValue});
const color = {type: 'color', defaultValue: '#348bff'};
const block = (opcode, blockType, text, args) => ({opcode, blockType, text, arguments: args});

function clamp(value, low, high) {
    const number = Number(value);
    return Math.min(high, Math.max(low, Number.isFinite(number) ? number : low));
}

function rgb(value) {
    if (typeof value === 'string' && /^#[\da-f]{3}$/i.test(value)) {
        value = '#' + [...value.slice(1)].map(digit => digit.repeat(2)).join('');
    }
    const packed = typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ?
        Number.parseInt(value.slice(1), 16) : Number(value);
    return [(packed >>> 16) & 255, (packed >>> 8) & 255, packed & 255];
}

export function createSpheroExtension(id) {
    const {name, color: color1, bolt, description} = modelInfo[id];
    const artwork = new URL(`./artwork/${id}.png`, import.meta.url).href;
    const entry = {
        name, extensionId: id, description, iconURL: artwork, insetIconURL: artwork,
        browserConnection: true, launchPeripheralConnectionFlow: true, useAutoScan: true, featured: true,
        connectionIconURL: artwork, connectionSmallIconURL: artwork, connectionTipIconURL: artwork,
        connectingMessage: `Checking the ${name}…`,
        prescanMessage: bolt ? 'Wake your BOLT and choose its SB- device.' :
            'Select your RV- device or connect a 3.3 V USB-to-UART adapter to the expansion port.',
        helpLink: new URL('../editor/extensions.html#sphero', import.meta.url).href
    };
    if (!bolt) entry.connectionMethods = [
        {id: 'bluetooth', label: 'Connect with Bluetooth'},
        {id: 'serial', label: 'Connect with USB-to-UART'}
    ];

    class blockClass {
        constructor(runtime) {
            this.runtime = runtime;
            this.matrix = blank();
            this.closing = Promise.resolve();
            runtime.registerPeripheralExtension(id, this);
            runtime.on('PROJECT_STOP_ALL', () => { void this.stop(); });
            runtime.on('RUNTIME_DISPOSED', () => { void this.disconnect(); });
        }

        getInfo() {
            const motion = bolt ? [
                block('roll', 'command', 'roll at heading [HEADING] ° and [SPEED] % speed for [SECONDS] seconds',
                    {HEADING: number(0), SPEED: number(20), SECONDS: number(0.5)}),
                block('aim', 'command', 'set current heading as forward')
            ] : [
                block('drive', 'command', 'drive [DIRECTION] at [SPEED] % for [SECONDS] seconds',
                    {DIRECTION: menu('directions', 'forward'), SPEED: number(20), SECONDS: number(0.5)}),
                block('turn', 'command', 'turn [SIDE] [DEGREES] ° at [SPEED] %',
                    {SIDE: menu('sides', 'left'), DEGREES: number(45), SPEED: number(20)})
            ];
            const matrix = bolt ? [
                '---',
                block('showPattern', 'command', 'show BOLT pattern [PATTERN]',
                    {PATTERN: {type: 'matrixpattern', defaultValue: encodePattern('8x8', new Uint8Array(192))}}),
                block('fillGrid', 'command', 'fill BOLT matrix with [COLOR]', {COLOR: color}),
                block('setPixel', 'command', 'set BOLT pixel column [COLUMN] row [ROW] to [COLOR]',
                    {COLUMN: number(1), ROW: number(1), COLOR: color}),
                block('clearGrid', 'command', 'clear BOLT matrix drawing'),
                block('showGrid', 'command', 'show BOLT matrix drawing')
            ] : [];
            const rvrSensors = bolt ? [] : [
                block('speed', 'reporter', 'speed (cm/s)'),
                block('encoder', 'reporter', '[SIDE] encoder ticks', {SIDE: menu('sides', 'left')}),
                block('floorColor', 'reporter', 'floor color [CHANNEL]', {CHANNEL: menu('channels', 'red')}),
                block('colorIndex', 'reporter', 'floor color index'),
                block('colorConfidence', 'reporter', 'floor color confidence (%)')
            ];
            const info = {
                id, name, color1, blockIconURI: artwork, showStatusButton: true,
                extensionURL: new URL(`./${id}.js`, import.meta.url).href,
                blocks: [
                    ...motion, block('stop', 'command', 'stop driving'), '---',
                    block('lights', 'command', 'set [GROUP] lights to [COLOR]',
                        {GROUP: menu('groups', bolt ? 'Front and back' : 'All RGB lights'), COLOR: color}),
                    block('lightsOff', 'command', 'turn off [GROUP] lights',
                        {GROUP: menu('groups', bolt ? 'Front and back' : 'All RGB lights')}),
                    ...matrix, '---',
                    block('sensorsReady', 'Boolean', 'receiving sensor data?'),
                    block('battery', 'reporter', bolt ? 'battery voltage (V)' : 'battery (%)'),
                    block('orientation', 'reporter', '[ANGLE] angle (°)', {ANGLE: menu('angles', 'yaw')}),
                    block('acceleration', 'reporter', '[AXIS] acceleration (g)', {AXIS: menu('axes', 'x')}),
                    block('gyroscope', 'reporter', '[AXIS] rotation rate (°/s)', {AXIS: menu('axes', 'z')}),
                    block('position', 'reporter', '[AXIS] position (cm)', {AXIS: menu('xy', 'x')}),
                    block('velocity', 'reporter', '[AXIS] velocity (cm/s)', {AXIS: menu('xy', 'x')}),
                    block('ambientLight', 'reporter', 'ambient light (lux)'),
                    ...rvrSensors
                ],
                menus: {
                    angles: {items: ['yaw', 'pitch', 'roll']}, axes: {items: axes}, xy: {items: xy},
                    directions: {items: ['forward', 'backward']}, sides: {items: ['left', 'right']},
                    channels: {items: ['red', 'green', 'blue']},
                    groups: {items: bolt ? ['Front and back', 'Front', 'Back'] :
                        ['All RGB lights', 'Headlights', 'Status lights', 'Battery door', 'Power button', 'Brake lights']}
                }
            };
            if (bolt) info.customFieldTypes = {matrixpattern: {output: 'String', outputShape: 2,
                implementation: Blockly => createPatternField(Blockly, {fixedSize: '8x8', title: 'BOLT matrix pattern'})}};
            return info;
        }

        async scan({method = 'bluetooth'} = {}) {
            void this.disconnect();
            const mode = bolt ? 'bolt' : method === 'serial' ? 'rvr-serial' : 'rvr-ble';
            const robot = new SpheroRobot(mode, {
                onLoss: () => this.failed(robot, new Error(`${name} disconnected.`)),
                onError: message => console.warn(`${name}: ${message}`)
            });
            this.robot = robot;
            try {
                const deviceName = await robot.choose();
                if (this.robot !== robot) return;
                this.runtime.emit('PERIPHERAL_LIST_UPDATE', {[id]: {peripheralId: id, name: deviceName}});
            } catch (error) {
                if (this.robot !== robot) return;
                if (error.name === 'NotFoundError') {
                    void this.disconnect();
                    this.runtime.emit('PERIPHERAL_SCAN_TIMEOUT');
                } else this.failed(robot, error);
            }
        }

        async connect(peripheral) {
            const robot = this.robot;
            if (peripheral !== id || !robot || robot.opening) return;
            robot.opening = this.closing.then(async () => {
                if (this.robot !== robot) return;
                await robot.open();
                if (this.robot !== robot) return;
                robot.ready = true;
                this.runtime.emit('PERIPHERAL_CONNECTED');
                robot.sensorPoll = setInterval(() => robot.pollTelemetry(), 2500);
                void robot.startTelemetry().catch(error => {
                    if (this.robot === robot) robot.onError(error.message);
                });
            });
            try { await robot.opening; } catch (error) { this.failed(robot, error); }
        }

        isConnected() { return Boolean(this.robot?.ready); }

        disconnect() {
            const robot = this.robot;
            this.robot = null;
            if (!robot) return this.closing;
            if (robot.ready) this.runtime.emit('PERIPHERAL_DISCONNECTED');
            this.closing = this.closing.then(async () => {
                await robot.opening?.catch(() => {});
                if (robot.ready) {
                    let timeout;
                    const deadline = new Promise(resolve => { timeout = setTimeout(resolve, 650); });
                    try {
                        await Promise.race([robot.stop().then(() => robot.stopTelemetry()), deadline]);
                    } catch {
                        // The device may already be out of range.
                    } finally {
                        clearTimeout(timeout);
                    }
                }
                await robot.close();
            });
            return this.closing;
        }

        failed(robot, error) {
            if (this.robot !== robot) return;
            void this.disconnect();
            this.runtime.emit('PERIPHERAL_REQUEST_ERROR', {extensionId: id, message: error.message});
        }

        async run(action) {
            const robot = this.robot;
            if (!robot?.ready) return;
            try { await action(robot); } catch (error) {
                if (this.robot === robot) robot.onError(error.message);
            }
        }

        roll({HEADING, SPEED, SECONDS}) {
            const heading = ((Math.round(Number(HEADING) || 0) % 360) + 360) % 360;
            return this.run(robot => robot.roll(heading || 0, clamp(SPEED, 0, 100), clamp(SECONDS, 0.1, 5)));
        }

        drive({DIRECTION, SPEED, SECONDS}) {
            return this.run(robot => robot.drive(DIRECTION, clamp(SPEED, 0, 100), clamp(SECONDS, 0.1, 5)));
        }

        turn({SIDE, DEGREES, SPEED}) {
            return this.run(robot => robot.turn(SIDE, clamp(DEGREES, 0, 180), clamp(SPEED, 0, 100)));
        }

        aim() {
            return this.run(async robot => {
                await robot.stop();
                await robot.send(0x16, 0x06, 2, [], true);
                robot.heading = 0;
            });
        }

        stop() { return this.run(robot => robot.stop()); }
        lights({GROUP, COLOR}) { return this.run(robot => robot.setLights(GROUP, rgb(COLOR))); }
        lightsOff({GROUP}) { return this.lights({GROUP, COLOR: '#000000'}); }

        fillGrid({COLOR}) {
            this.matrix.fill(rgb(COLOR).join(','));
            return this.showGrid();
        }
        clearGrid() { this.matrix = blank(); }

        setPixel({COLUMN, ROW, COLOR}) {
            const x = Math.trunc(Number(COLUMN)) - 1;
            const y = Math.trunc(Number(ROW)) - 1;
            if (x >= 0 && x < 8 && y >= 0 && y < 8) this.matrix[y * 8 + x] = rgb(COLOR).join(',');
        }

        showGrid() {
            const snapshot = this.matrix.slice();
            return this.run(robot => robot.queueMatrix(snapshot));
        }

        showPattern({PATTERN}) {
            const pattern = decodePattern(PATTERN);
            if (pattern?.size !== '8x8') return;
            this.matrix = Array.from({length: 64}, (_, i) => pattern.pixels.slice(i * 3, i * 3 + 3).join(','));
            return this.showGrid();
        }

        sensorsReady() { return this.isConnected() && performance.now() - this.robot.lastStream < 1500; }
        get readings() { return this.isConnected() ? this.robot.telemetry : {}; }
        battery() { return this.readings[bolt ? 'batteryVolts' : 'batteryPercent'] ?? 0; }
        orientation({ANGLE}) { return ['yaw', 'pitch', 'roll'].includes(ANGLE) ? this.readings[ANGLE] ?? 0 : 0; }
        acceleration({AXIS}) { return this.readings.acceleration?.[axes.indexOf(AXIS)] ?? 0; }
        gyroscope({AXIS}) { return this.readings.gyroscope?.[axes.indexOf(AXIS)] ?? 0; }
        position({AXIS}) { return this.readings.position?.[xy.indexOf(AXIS)] ?? 0; }
        velocity({AXIS}) { return this.readings.velocity?.[xy.indexOf(AXIS)] ?? 0; }
        ambientLight() { return this.readings.ambientLight ?? 0; }
        speed() { return this.readings.speed ?? 0; }
        encoder({SIDE}) { return this.readings.encoderTicks?.[SIDE === 'right' ? 1 : 0] ?? 0; }
        floorColor({CHANNEL}) { return this.readings.floorColor?.[['red', 'green', 'blue'].indexOf(CHANNEL)] ?? 0; }
        colorIndex() { return this.readings.colorIndex ?? 0; }
        colorConfidence() { return this.readings.colorConfidence ?? 0; }
    }

    return {entry, blockClass};
}
