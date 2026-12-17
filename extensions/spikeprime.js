import {LegoWebBluetooth} from './lego-web-bluetooth.js';
import {SpikePrimeWebSerial} from './spikeprime-web-serial.js';
import {SpikePrimePythonConsole} from './spikeprime-python-console.js';
import {decodePrimeTelemetry, encodePrimeMessage, PrimeMessageStream} from './spikeprime-protocol.js';

const extensionId = 'spikeprime';
const name = 'LEGO SPIKE Prime';
const service = '0000fd02-0000-1000-8000-00805f9b34fb';
const rx = '0000fd02-0001-1000-8000-00805f9b34fb';
const tx = '0000fd02-0002-1000-8000-00805f9b34fb';
const artwork = new URL('./artwork/spikeprime.png', import.meta.url).href;
const bridgeSignature = [70, 83, 80, 49]; // FSP1
const responseTimeouts = {
    1: 'The SPIKE Prime hub did not answer the identification request. Close any other app using the hub and try again.',
    41: 'The SPIKE Prime hub identified itself but did not acknowledge the sensor request.',
    31: 'The SPIKE Prime hub did not acknowledge the request to start the motor bridge.'
};
const heartbeatMs = 350;
const motorTimeoutMs = 1200;
const bridgeStartupMs = 5000;
const identificationRetryMs = 300;
const ports = [...'ABCDEF'];
const port = {type: 'string', menu: 'ports', defaultValue: 'A'};
const number = defaultValue => ({type: 'number', defaultValue});
const block = (opcode, blockType, text, args) => ({opcode, blockType, text, arguments: args});

export const entry = {
    name,
    extensionId,
    description: 'Connect with USB or Bluetooth to read SPIKE Prime sensors and control motors on ports A–F.',
    iconURL: artwork,
    insetIconURL: artwork,
    connectionIconURL: artwork,
    connectionTipIconURL: artwork,
    browserConnection: true,
    connectionMethods: [
        {id: 'python-console', label: 'Connect with USB (CodeBuilder)'},
        {id: 'usb', label: 'Connect with USB'},
        {id: 'bluetooth', label: 'Connect with Bluetooth'}
    ],
    launchPeripheralConnectionFlow: true,
    useAutoScan: true,
    featured: true,
    prescanMessage: 'Connect a USB data cable or press the hub’s Bluetooth button. USB (CodeBuilder) stops the current program and starts a temporary FabScratch program.',
    connectingMessage: 'Checking the SPIKE Prime hub…',
    helpLink: new URL('../editor/extensions.html#spike-prime', import.meta.url).href
};

export class blockClass {
    constructor(runtime) {
        this.runtime = runtime;
        this.closing = Promise.resolve();
        runtime.registerPeripheralExtension(extensionId, this);
        runtime.on('PROJECT_STOP_ALL', () => this.stopAllMotors());
    }

    getInfo() {
        return {
            id: extensionId,
            name,
            extensionURL: new URL('./spikeprime.js', import.meta.url).href,
            blockIconURI: artwork,
            showStatusButton: true,
            color1: '#a35392',
            blocks: [
                block('startBridge', 'command', 'start Prime motor bridge in slot [SLOT]', {SLOT: number(0)}),
                block('runMotor', 'command', 'run Prime motor [PORT] at [SPEED] % speed', {PORT: port, SPEED: number(50)}),
                block('stopMotor', 'command', 'stop Prime motor [PORT]', {PORT: port}),
                block('stopAllMotors', 'command', 'stop all Prime motors'),
                block('bridgeReady', 'Boolean', 'Prime motor bridge ready?'),
                '---',
                block('motorPosition', 'reporter', 'Prime motor [PORT] position (°)', {PORT: port}),
                block('color', 'reporter', 'Prime color on [PORT]', {PORT: port}),
                block('distance', 'reporter', 'Prime distance on [PORT] (mm)', {PORT: port}),
                block('force', 'reporter', 'Prime force on [PORT]', {PORT: port}),
                block('pressed', 'Boolean', 'Prime force sensor on [PORT] pressed?', {PORT: port}),
                block('orientation', 'reporter', 'Prime hub [AXIS] angle (°)', {
                    AXIS: {type: 'string', menu: 'axes', defaultValue: 'pitch'}
                }),
                block('battery', 'reporter', 'Prime hub battery (%)')
            ],
            menus: {ports: {items: ports}, axes: {items: ['yaw', 'pitch', 'roll']}}
        };
    }

    scan({method = 'bluetooth'} = {}) {
        if (this.session) void this.disconnect();
        const pythonConsole = method === 'python-console';
        const usb = method === 'usb' || pythonConsole;
        const supported = usb ? typeof globalThis.navigator?.serial?.requestPort === 'function' :
            LegoWebBluetooth.isSupported();
        if (!supported) {
            const connection = usb ? 'USB' : 'Bluetooth';
            this.runtime.emit('PERIPHERAL_REQUEST_ERROR', {
                extensionId, message: `Open FabScratch over HTTPS in desktop Chrome or Edge to connect over ${connection}.`
            });
            return;
        }

        const session = {usb, stream: new PrimeMessageStream(), motors: new Int8Array(6), readings: {}};
        this.session = session;
        if (pythonConsole) {
            session.console = new SpikePrimePythonConsole(bytes => session.transport.write(bytes), readings => {
                session.readings = readings;
                session.bridgeSeen = Date.now();
            });
        }
        const onConnect = () => this.initialize(session);
        const reset = () => this.reset(session);
        session.transport = usb ?
            new SpikePrimeWebSerial(this.runtime, extensionId, this.closing, onConnect,
                bytes => this.receiveBytes(session, bytes), reset, () => {
                    if (session.console) session.console.resetInput();
                    else session.stream = new PrimeMessageStream();
                }, pythonConsole) :
            new LegoWebBluetooth(this.runtime, extensionId, {
                filters: [{services: [service]}],
                onError: error => console.warn('SPIKE Prime Bluetooth:', error.message || error.type)
            }, onConnect, reset);
    }

    connect(id) { return this.session?.transport.connectPeripheral(id); }

    receiveBytes(session, bytes) {
        if (this.session !== session) return;
        if (session.console) session.console.receive(bytes);
        else session.stream.push(bytes, data => this.receive(session, data));
    }

    async initialize(session) {
        if (session.console) {
            await session.console.start();
            if (this.session !== session || !session.transport.isConnected()) return;
            session.ready = true;
            session.heartbeat = setInterval(() => {
                if (!session.sending && session.motors.some(Boolean)) void this.sendMotorState(session);
            }, heartbeatMs);
            return;
        }
        if (!session.usb) {
            await session.transport.startNotifications(service, tx, message => {
                const bytes = Uint8Array.from(atob(message), character => character.charCodeAt(0));
                this.receiveBytes(session, bytes);
            });
        }
        const info = await this.request(session, [0], 1);
        if (info.length < 17) throw new Error(`SPIKE Prime sent an incomplete identification reply (${info.length} bytes).`);
        const details = new DataView(info.buffer, info.byteOffset, info.byteLength);
        const product = details.getUint16(15, true);
        if (product !== 0) throw new Error(`Select a SPIKE Prime hub. The selected hub reported LEGO product ${product}.`);
        const maxPacket = details.getUint16(9, true);
        session.packetSize = session.usb ? maxPacket : Math.min(20, maxPacket || 20);
        try {
            const response = await this.request(session, [40, 100, 0], 41);
            if (response[1] !== 0) throw new Error('The SPIKE Prime hub declined sensor updates.');
        } catch (error) {
            if (this.session !== session || !session.transport.isConnected()) throw error;
            console.warn('SPIKE Prime sensor setup:', error.message);
        }
        if (this.session !== session || !session.transport.isConnected()) return;
        session.ready = true;
    }

    request(session, bytes, expected) {
        if (this.session !== session || !session.transport.isConnected()) {
            return Promise.reject(new Error('SPIKE Prime disconnected.'));
        }
        return new Promise((resolve, reject) => {
            const finish = response => {
                clearTimeout(timeout);
                clearInterval(retry);
                session.pending = null;
                if (response) resolve(response);
                else reject(new Error(responseTimeouts[expected]));
            };
            const timeout = setTimeout(finish, 4000);
            session.pending = {expected, finish};
            let writing = false;
            let attempts = 0;
            const send = async () => {
                if (writing || session.pending?.finish !== finish) return;
                writing = true;
                // Start with the standard frame. Retry using the priority marker on BLE if needed.
                if (!session.usb && expected === 1) session.priority = attempts >= 2;
                attempts++;
                try {
                    const written = await this.write(session, bytes);
                    if (!written && session.pending?.finish === finish) finish();
                } finally {
                    writing = false;
                }
            };
            const retry = expected === 1 ? setInterval(send, identificationRetryMs) : null;
            void send();
        });
    }

    write(session, bytes) {
        const frame = encodePrimeMessage(bytes, {priority: session.priority});
        const packetSize = session.packetSize || frame.length;
        const transmit = async () => {
            for (let offset = 0; offset < frame.length; offset += packetSize) {
                const packet = frame.subarray(offset, offset + packetSize);
                if (offset > 0) await new Promise(resolve => setTimeout(resolve, session.usb ? 25 : 5));
                const written = session.usb ? await session.transport.write(packet) :
                    await session.transport.write(service, rx, packet);
                if (!written) return false;
            }
            return true;
        };
        // Send each complete frame before starting another, including fragmented frames.
        const writing = (session.writes ?? Promise.resolve()).then(transmit);
        session.writes = writing.catch(() => false);
        return session.writes;
    }

    receive(session, bytes) {
        const pending = session.pending;
        if (bytes[0] === pending?.expected) pending.finish(bytes);
        if (bytes[0] === 60) {
            const readings = decodePrimeTelemetry(bytes);
            if (readings) session.readings = {...session.readings, ...readings};
        }
        if (session.heartbeat && bytes[0] === 50 && bytes.length === 8 && bytes[1] === 5 && bytes[2] === 0 &&
            bridgeSignature.every((byte, i) => bytes[3 + i] === byte) && bytes[7] === 1) {
            session.bridgeSeen = Date.now();
        }
    }

    reset(session) {
        this.endBridge(session);
        session.console?.cancel();
        if (session.usb && session.transport.closing) this.closing = session.transport.closing;
        session.ready = false;
        session.pending?.finish();
        if (this.session === session) this.session = null;
    }

    disconnect() {
        const session = this.session;
        if (!session) return this.closing;
        const stop = this.stopAllMotors();
        this.reset(session);
        this.closing = Promise.resolve(stop)
            .then(() => session.console?.stop())
            .finally(() => session.transport.disconnect());
        return this.closing;
    }

    isConnected() { return Boolean(this.session?.ready && this.session.transport.isConnected()); }

    async startBridge({SLOT}) {
        const slot = Number(SLOT);
        const session = this.session;
        if (!this.isConnected() || session.console || session.pending || !Number.isInteger(slot) || slot < 0 || slot > 19) return;
        const stopped = this.stopAllMotors();
        if (stopped) await stopped;
        if (this.session !== session || session.pending) return;
        this.endBridge(session);
        try {
            const response = await this.request(session, [30, 0, slot], 31);
            if (response[1] !== 0 || this.session !== session || !this.isConnected()) return;
            session.bridgeStarted = Date.now();
            session.heartbeat = setInterval(() => {
                if (!session.sending) void this.sendMotorState(session);
            }, heartbeatMs);
            await this.sendMotorState(session);
        } catch {
            // The readiness reporter stays false if the hub does not start the bridge.
        }
    }

    endBridge(session) {
        clearInterval(session.heartbeat);
        session.heartbeat = null;
        session.bridgeSeen = undefined;
        session.motors.fill(0);
    }

    bridgeReady() {
        return this.isConnected() && Date.now() - (this.session.bridgeSeen ?? -Infinity) < motorTimeoutMs;
    }

    sendMotorState(session) {
        if (!session.ready || !session.heartbeat || !session.transport.isConnected()) return;
        const now = Date.now();
        const expired = session.bridgeSeen === undefined ?
            now - session.bridgeStarted >= bridgeStartupMs : now - session.bridgeSeen >= motorTimeoutMs;
        if (expired) {
            if (session.console) session.motors.fill(0);
            else this.endBridge(session);
            return;
        }
        // FSP1 plus six signed percentages shifted into the range 0–200.
        const message = [50, 10, 0, ...bridgeSignature, ...Array.from(session.motors, speed => speed + 100)];
        const writing = session.console ? session.console.sendMotors(session.motors) : this.write(session, message);
        const sending = writing.finally(() => {
            if (session.sending === sending) session.sending = null;
        });
        session.sending = sending;
        return sending;
    }

    runMotor({PORT, SPEED}) {
        const index = ports.indexOf(PORT);
        if (!this.bridgeReady() || index < 0) return;
        const session = this.session;
        session.motors[index] = Math.round(Math.max(-100, Math.min(100, Number(SPEED) || 0)));
        return this.sendMotorState(session);
    }

    stopMotor({PORT}) { return this.runMotor({PORT, SPEED: 0}); }

    stopAllMotors() {
        const session = this.session;
        if (!session?.motors.some(Boolean)) return;
        session.motors.fill(0);
        return this.sendMotorState(session);
    }

    motorPosition({PORT}) { return this.session?.readings.motors?.[ports.indexOf(PORT)] ?? 0; }
    color({PORT}) { return this.session?.readings.colors?.[ports.indexOf(PORT)] ?? 'none'; }
    distance({PORT}) { return this.session?.readings.distances?.[ports.indexOf(PORT)] ?? -1; }
    force({PORT}) { return this.session?.readings.forces?.[ports.indexOf(PORT)]?.value ?? 0; }
    pressed({PORT}) { return this.session?.readings.forces?.[ports.indexOf(PORT)]?.pressed ?? false; }
    orientation({AXIS}) { return this.session?.readings.angles?.[AXIS] ?? 0; }
    battery() { return this.session?.readings.battery ?? 0; }
}
