import {LegoWebBluetooth} from './lego-web-bluetooth.js';

// UUIDs, command bytes, and telemetry layout from the FabMotor firmware handoff.
const FABMOTOR_SERVICE = '5a430001-8b2f-4e6d-9c12-fab1ab000001';
const CHAR_MOTOR_CMD   = '5a430002-8b2f-4e6d-9c12-fab1ab000001';
const CHAR_LED_CMD     = '5a430003-8b2f-4e6d-9c12-fab1ab000001';
const CHAR_IMU_NOTIFY  = '5a430004-8b2f-4e6d-9c12-fab1ab000001';
const CHAR_INFO        = '5a430005-8b2f-4e6d-9c12-fab1ab000001';
const CHAR_KINEMATICS  = '5a430007-8b2f-4e6d-9c12-fab1ab000001';

const silverAId = 'sjcoeFabMotorSilverA';
const pairedDevices = new WeakMap();
const artwork = new URL('./artwork/fabmotor.png', import.meta.url).href;
const maxRunMs = 65535;
const bounded = (value, low, high) => Math.max(low, Math.min(high, Number(value) || 0));
const frameView = message => new DataView(Uint8Array.from(atob(message), byte => byte.charCodeAt(0)).buffer);

export function createFabMotor(extensionId, slot, type) {
    const silver = type === 'silver_180';
    const name = 'FabMotor ' + slot;
    const entry = {
        name,
        extensionId,
        description: silver ? `Control the ${slot} 180° servo, read motion, and set its NeoPixel color.` :
            'Drive with the Gold 360° servo and read its displacement, velocity, and motion.',
        iconURL: artwork,
        insetIconURL: artwork,
        connectionIconURL: artwork,
        connectionTipIconURL: artwork,
        bluetoothRequired: true,
        browserConnection: true,
        launchPeripheralConnectionFlow: true,
        useAutoScan: true,
        featured: true,
        prescanMessage: `Turn on the motor you want to use as ${slot}, then select it in the Bluetooth picker.`,
        helpLink: new URL('../editor/extensions.html#fabmotor', import.meta.url).href
    };

    class blockClass {
        constructor(runtime) {
            this.runtime = runtime;
            if (!pairedDevices.has(runtime)) pairedDevices.set(runtime, new Map());
            this.pairedDevices = pairedDevices.get(runtime);
            this.reset();
            runtime.registerPeripheralExtension(extensionId, this);
            runtime.on('PROJECT_STOP_ALL', () => this.stopMotor());
            runtime.on('RUNTIME_DISPOSED', () => this.disconnect());
        }

        reset() {
            this.finishMotion();
            this.ready = false;
            this.type = 'unknown';
            this.message = 'Connect FabMotor ' + slot;
            this.calibration = null;
            this.imu = {ax: 0, ay: 0, az: 0, gx: 0, gy: 0, gz: 0, pitch: 0, roll: 0};
            this.kin = {
                state: 0, zupt: false, elapsedS: 0, dxCm: 0, dyCm: 0, dzCm: 0,
                dispTotalCm: 0, pathCm: 0, velCms: 0, avgVelCms: 0, linAccelMs2: 0
            };
        }

        getInfo() {
            return {
                id: extensionId,
                extensionURL: new URL('./' + extensionId + '.js', import.meta.url).href,
                blockIconURI: artwork,
                showStatusButton: true,
                name,
                color1: silver ? (slot === 'Silver A' ? '#33679B' : '#67548E') : '#88610B',
                blocks: [
                    { opcode: 'connected', blockType: 'Boolean', text: 'FabMotor connected?' },
                    { opcode: 'motorKind', blockType: 'reporter', text: 'connected motor type' },
                    '---',
                    {
                        opcode: 'setAngle',
                        blockType: 'command',
                        text: `set ${silver ? slot : 'Silver A'} angle to [DEG] °`,
                        hideFromPalette: !silver,
                        arguments: { DEG: { type: 'number', defaultValue: 90 } },
                    },
                    {
                        opcode: 'setSpeed',
                        hideFromPalette: silver,
                        blockType: 'command',
                        text: 'set Gold 360° power to [SPEED] %',
                        arguments: { SPEED: { type: 'number', defaultValue: 50 } },
                    },
                    {
                        opcode: 'runFor',
                        hideFromPalette: silver,
                        blockType: 'command',
                        text: 'spin Gold 360° at [SPEED] % power for [SEC] s',
                        arguments: {
                            SPEED: { type: 'number', defaultValue: 60 },
                            SEC: { type: 'number', defaultValue: 1.5 },
                        },
                    },
                    {
                        opcode: 'setDriveCalibration',
                        hideFromPalette: true,
                        blockType: 'command',
                        text: 'calibrate Gold drive: [POWER] % power moves at [RATE] cm/s',
                        arguments: {
                            POWER: { type: 'number', defaultValue: 25 },
                            RATE: { type: 'number', defaultValue: 2 },
                        },
                    },
                    {
                        opcode: 'driveDistance',
                        hideFromPalette: true,
                        blockType: 'command',
                        text: 'drive Gold [DISTANCE] cm at [RATE] cm/s (calibrated)',
                        arguments: {
                            DISTANCE: { type: 'number', defaultValue: 20 },
                            RATE: { type: 'number', defaultValue: 2 },
                        },
                    },
                    { opcode: 'status', blockType: 'reporter', text: 'FabMotor status' },
                    { opcode: 'stopMotor', blockType: 'command', text: 'stop motor' },
                    '---',
                    {
                        opcode: 'setLedColor',
                        blockType: 'command',
                        text: 'set LED to [COLOR] at [BRIGHT] %',
                        arguments: {
                            COLOR: { type: 'color', defaultValue: '#38bdf8' },
                            BRIGHT: { type: 'number', defaultValue: 60 },
                        },
                    },
                    '---',
                    { opcode: 'startTimer', blockType: 'command', text: 'start timer' },
                    { opcode: 'pauseTimer', blockType: 'command', text: 'pause timer' },
                    { opcode: 'resetTimer', blockType: 'command', text: 'reset timer' },
                    { opcode: 'timerState', blockType: 'reporter', text: 'timer state' },
                    { opcode: 'stationary', blockType: 'Boolean', text: 'stationary lock?' },
                    { opcode: 'getTimer', blockType: 'reporter', text: 'timer (s)' },
                    {
                        opcode: 'getDisplacement',
                        blockType: 'reporter',
                        text: 'displacement [DISP] (cm)',
                        arguments: { DISP: { type: 'string', menu: 'dispAxes', defaultValue: 'total' } },
                    },
                    { opcode: 'getVelocity', blockType: 'reporter', text: 'velocity (cm/s)' },
                    { opcode: 'getAvgVelocity', blockType: 'reporter', text: 'average velocity (cm/s)' },
                    { opcode: 'getLinearAccel', blockType: 'reporter', text: 'linear accel (m/s²)' },
                    '---',
                    {
                        opcode: 'getAccel',
                        blockType: 'reporter',
                        text: 'accel [AXIS] (g)',
                        arguments: { AXIS: { type: 'string', menu: 'axes', defaultValue: 'x' } },
                    },
                    {
                        opcode: 'getGyro',
                        blockType: 'reporter',
                        text: 'gyro [AXIS] (°/s)',
                        arguments: { AXIS: { type: 'string', menu: 'axes', defaultValue: 'z' } },
                    },
                    { opcode: 'getPitch', blockType: 'reporter', text: 'tilt pitch (°)' },
                    { opcode: 'getRoll', blockType: 'reporter', text: 'tilt roll (°)' },
                    { opcode: 'calibrateImu', blockType: 'command', text: 'calibrate motion sensor', hideFromPalette: true },
                ].map(block => typeof block === 'string' || ['setAngle', 'setSpeed', 'runFor'].includes(block.opcode) ?
                    block : {...block, text: slot + ' ' + block.text}),
                menus: {
                    axes: { acceptReporters: false, items: ['x', 'y', 'z'] },
                    dispAxes: { acceptReporters: false, items: ['total', 'x', 'y', 'z', 'path'] },
                },
            };
        }

        scan() {
            if (!LegoWebBluetooth.isSupported()) {
                this.runtime.emit(this.runtime.constructor.PERIPHERAL_REQUEST_ERROR, {
                    extensionId, message: 'Open FabScratch over HTTPS in desktop Chrome or Edge to connect.'
                });
                return;
            }
            void this.disconnect();
            const transport = new LegoWebBluetooth(this.runtime, extensionId, {
                filters: [{services: [FABMOTOR_SERVICE]}]
            }, () => this.initialize(transport), () => {
                this.releaseDevice(transport);
                if (this.ble === transport) this.reset();
            });
            this.ble = transport;
        }

        async connect(id) {
            const transport = this.ble;
            if (!transport?.active || transport.device?.id !== id) return;
            const existing = this.pairedDevices.get(id);
            if (existing && existing.transport !== transport) {
                transport.disconnect();
                this.message = `This motor is assigned to ${existing.slot}`;
                this.runtime.emit(this.runtime.constructor.PERIPHERAL_REQUEST_ERROR, {
                    extensionId, message: this.message
                });
                return;
            }
            this.pairedDevices.set(id, {transport, slot});
            await transport.connectPeripheral(id);
            if (!transport.active) this.releaseDevice(transport);
        }

        releaseDevice(transport) {
            for (const [id, current] of this.pairedDevices) {
                if (current.transport === transport) this.pairedDevices.delete(id);
            }
        }

        async disconnect() {
            const transport = this.ble;
            const wasConnected = this.isConnected();
            this.ble = null;
            this.reset();
            if (wasConnected) await transport.write(FABMOTOR_SERVICE, CHAR_MOTOR_CMD, Uint8Array.of(3));
            transport?.disconnect();
            this.releaseDevice(transport);
        }

        isConnected() { return this.ready && Boolean(this.ble?.isConnected()); }
        connected() { return this.isConnected(); }

        async initialize(transport) {
            const response = await transport.read(FABMOTOR_SERVICE, CHAR_INFO);
            if (!transport.isConnected() || this.ble !== transport) return;
            const info = frameView(response.message);
            const id = info.byteLength ? info.getUint8(0) : 0;
            if (id !== 1 && id !== 2) throw new Error('Unrecognized FabMotor type. Check the FabMotor firmware.');
            const detected = id === 1 ? 'silver_180' : 'gold_360';
            if (detected !== type) throw new Error(`Select a ${silver ? 'Silver 180°' : 'Gold 360°'} motor for ${slot}.`);
            this.type = detected;
            await transport.startNotifications(FABMOTOR_SERVICE, CHAR_IMU_NOTIFY, data => {
                if (this.ble === transport) this.readIMU(frameView(data));
            });
            await transport.startNotifications(FABMOTOR_SERVICE, CHAR_KINEMATICS, data => {
                if (this.ble === transport) this.readKinematics(frameView(data));
            });
            this.ready = this.ble === transport && transport.isConnected();
            if (this.ready) this.message = 'Ready';
        }

        readIMU(frame) {
            if (frame.byteLength < 20) return;
            const fields = ['ax', 'ay', 'az', 'gx', 'gy', 'gz', 'pitch', 'roll'];
            for (const [index, field] of fields.entries()) {
                this.imu[field] = frame.getInt16(2 + 2 * index, true) / (index < 3 ? 1000 : 10);
            }
        }

        readKinematics(frame) {
            if (frame.byteLength < 20) return;
            const x = frame.getInt16(6, true);
            const y = frame.getInt16(8, true);
            const z = frame.getInt16(10, true);
            this.kin = {
                state: frame.getUint8(0), zupt: Boolean(frame.getUint8(1) & 1),
                elapsedS: frame.getUint32(2, true) / 1000,
                dxCm: x / 10, dyCm: y / 10, dzCm: z / 10, dispTotalCm: Math.hypot(x, y, z) / 10,
                velCms: frame.getInt16(12, true) / 10, avgVelCms: frame.getInt16(14, true) / 10,
                pathCm: frame.getUint16(16, true) / 10, linAccelMs2: frame.getInt16(18, true) * 9.80665 / 1000
            };
        }

        motorKind() { return {silver_180: 'Silver 180°', gold_360: 'Gold 360°'}[this.type] || 'unknown'; }
        status() { return this.message; }
        timerState() { return ['stopped', 'running', 'paused'][this.kin.state] || 'unknown'; }
        stationary() { return this.kin.zupt; }

        write(characteristic, bytes) {
            if (!this.isConnected()) return Promise.resolve(false);
            return this.ble.write(FABMOTOR_SERVICE, characteristic, bytes);
        }

        requireMotor(type) {
            if (!this.isConnected()) return false;
            if (this.type === type) return true;
            this.message = type === 'gold_360' ? 'This block needs the Gold 360° motor' : 'This block needs the Silver 180° motor';
            return false;
        }

        motorCommand(opcode, value, duration = 0) {
            const frame = new DataView(new ArrayBuffer(5));
            frame.setUint8(0, opcode);
            frame.setInt16(1, value, true);
            frame.setUint16(3, duration, true);
            return this.write(CHAR_MOTOR_CMD, new Uint8Array(frame.buffer));
        }

        setAngle({DEG}) {
            // The original extension ID stays with Gold. Existing angle scripts use Silver A.
            if (!silver) return this.runtime.peripheralExtensions?.[silverAId]?.setAngle({DEG});
            if (!this.requireMotor('silver_180')) return;
            return this.motorCommand(1, Math.round(bounded(DEG, 0, 180) * 10));
        }

        setSpeed({SPEED}) {
            if (!this.requireMotor('gold_360')) return;
            const power = Math.round(bounded(SPEED, -100, 100));
            if (!power) return this.stopMotor();
            this.finishMotion();
            this.message = 'Running';
            return this.motorCommand(2, power);
        }

        runFor({SPEED, SEC}) {
            if (!this.requireMotor('gold_360')) return;
            const duration = Math.round(bounded(Number(SEC) * 1000, 0, maxRunMs));
            if (!duration) return this.stopMotor();
            return this.runTimed(Math.round(bounded(SPEED, -100, 100)), duration);
        }

        setDriveCalibration({POWER, RATE}) {
            if (!this.requireMotor('gold_360')) return;
            const power = Math.round(Number(POWER));
            const rate = Number(RATE);
            if (!(Math.abs(power) >= 1 && Math.abs(power) <= 100 && Number.isFinite(rate) && rate > 0)) {
                this.calibration = null;
                this.message = 'Enter the signed power and a positive measured speed in cm/s';
                return;
            }
            this.calibration = {power, rate};
            this.message = 'Drive calibrated';
        }

        driveDistance({DISTANCE, RATE}) {
            if (!this.requireMotor('gold_360')) return;
            if (!this.calibration) {
                this.message = 'Calibrate the Gold drive first';
                return;
            }
            const distance = Number(DISTANCE);
            const rate = Number(RATE);
            if (!Number.isFinite(distance) || !Number.isFinite(rate) || rate <= 0) {
                this.message = 'Enter a distance and a positive speed';
                return;
            }
            if (distance === 0) return this.stopMotor();
            const duration = Math.round(Math.abs(distance) / rate * 1000);
            const power = Math.round(Math.abs(this.calibration.power) * rate / this.calibration.rate);
            if (power < 1 || power > 100 || duration < 1 || duration > maxRunMs) {
                this.message = 'Choose a speed and distance within the calibrated power and 65.535 s limits';
                return;
            }
            return this.runTimed(power * Math.sign(this.calibration.power * distance), duration);
        }

        async runTimed(power, duration) {
            this.finishMotion();
            const motion = {};
            const done = new Promise(resolve => { motion.finish = resolve; });
            this.motion = motion;
            this.message = 'Running';
            const written = await this.motorCommand(2, power, duration);
            if (this.motion !== motion) return;
            if (!written) {
                this.finishMotion();
                return;
            }
            // The firmware duration stops the motor even if the browser loses its connection.
            motion.timer = setTimeout(() => {
                this.finishMotion();
                this.message = 'Timed move finished';
            }, duration);
            await done;
        }

        finishMotion() {
            if (!this.motion) return;
            clearTimeout(this.motion.timer);
            this.motion.finish();
            this.motion = null;
        }

        stopMotor() {
            this.finishMotion();
            if (this.isConnected()) this.message = 'Stopped';
            return this.write(CHAR_MOTOR_CMD, Uint8Array.of(3));
        }

        setLedColor({COLOR, BRIGHT}) {
            const hex = /^#[\da-f]{6}$/i.test(COLOR) ? Number.parseInt(COLOR.slice(1), 16) : Number(COLOR);
            return this.write(CHAR_LED_CMD, Uint8Array.of(hex >>> 16, hex >>> 8, hex, Math.round(bounded(BRIGHT, 0, 100))));
        }

        startTimer() { return this.write(CHAR_MOTOR_CMD, Uint8Array.of(6)); }
        resetTimer() { return this.write(CHAR_MOTOR_CMD, Uint8Array.of(7)); }
        pauseTimer() { return this.write(CHAR_MOTOR_CMD, Uint8Array.of(8)); }
        calibrateImu() { return this.write(CHAR_MOTOR_CMD, Uint8Array.of(5)); }

        getTimer() { return Number(this.kin.elapsedS.toFixed(2)); }
        getDisplacement({ DISP }) {
            if (DISP === 'x') return Number(this.kin.dxCm.toFixed(1));
            if (DISP === 'y') return Number(this.kin.dyCm.toFixed(1));
            if (DISP === 'z') return Number(this.kin.dzCm.toFixed(1));
            if (DISP === 'path') return Number(this.kin.pathCm.toFixed(1));
            return Number(this.kin.dispTotalCm.toFixed(1));
        }
        getVelocity() { return Number(this.kin.velCms.toFixed(1)); }
        getAvgVelocity() { return Number(this.kin.avgVelCms.toFixed(1)); }
        getLinearAccel() { return Number(this.kin.linAccelMs2.toFixed(2)); }

        // Raw IMU blocks
        getAccel({ AXIS }) {
            return Number((this.imu['a' + AXIS] ?? 0).toFixed(3));
        }
        getGyro({ AXIS }) {
            return Number((this.imu['g' + AXIS] ?? 0).toFixed(1));
        }
        getPitch() { return Number(this.imu.pitch.toFixed(1)); }
        getRoll()  { return Number(this.imu.roll.toFixed(1)); }
    }

    return {entry, blockClass};
}
