// USB report format and sensor calibration from research/wedo1_studio.html.
const extensionId = 'wedo1';
const name = 'LEGO Education WeDo 1.0';
const usbFilter = {vendorId: 0x0694, productId: 0x0003};
const portNames = ['A', 'B'];
const artwork = new URL('./artwork/wedo1.png', import.meta.url).href;
const ports = portNames.map(value => ({text: `port ${value}`, value}));
const tiltRanges = [
    [10, 45, 3], [60, 95, 2], [120, 145, 0], [165, 195, 1], [215, 245, 4]
];
const motorReport = (a, b) => Uint8Array.of(0x40, a, b, 0, 0, 0, 0, 0);
const number = defaultValue => ({type: 'number', defaultValue});
const menu = (name, defaultValue) => ({type: 'string', menu: name, defaultValue});
const motorPort = menu('motorPorts', 'A');
const sensorPort = menu('sensorPorts', 'auto');
const power = number(100);

function powerByte(power) {
    const rounded = Math.round(Math.max(-100, Math.min(100, power)));
    if (!rounded) return 0;
    const scaled = Math.round(30 + Math.abs(rounded) * 97 / 100);
    return (Math.sign(rounded) * scaled) & 0xff;
}

function decodeSensor(value, id) {
    if (id >= 35 && id <= 42) {
        const tilt = tiltRanges.find(([min, max]) => value >= min && value <= max);
        return {tilt: tilt?.[2] ?? 0};
    }
    if (id >= 170 && id <= 182) {
        return {distance: Math.round((Math.max(68, Math.min(212, value)) - 68) * 100 / 144)};
    }
    return {};
}

export const entry = {
    name,
    extensionId,
    iconURL: artwork,
    insetIconURL: artwork,
    description: 'Control motors and read sensors from the original WeDo USB hub.',
    featured: true,
    internetConnectionRequired: false,
    launchPeripheralConnectionFlow: true,
    useAutoScan: true,
    browserConnection: true,
    connectingMessage: 'Opening the WeDo 1.0 USB connection…',
    prescanMessage: 'Plug the WeDo 1.0 hub into USB, then select it in the browser’s device picker.',
    connectionIconURL: artwork,
    connectionSmallIconURL: artwork,
    connectionTipIconURL: artwork,
    helpLink: new URL('../editor/extensions.html#wedo1', import.meta.url).href
};

export class blockClass {
    constructor(runtime) {
        this.runtime = runtime;
        this.motors = Object.fromEntries(portNames.map(port => [port, {power: 0, direction: 1, run: null}]));
        this.sensors = {};
        this.closing = Promise.resolve();
        runtime.registerPeripheralExtension(extensionId, this);
        runtime.on('PROJECT_STOP_ALL', () => this.stopMotor({PORT: 'both'}));
    }

    getInfo() {
        return {
            id: extensionId,
            name: 'LEGO WeDo 1.0',
            extensionURL: new URL('./wedo1.js', import.meta.url).href,
            blockIconURI: artwork,
            showStatusButton: true,
            color1: '#4775a0',
            blocks: [
                {opcode: 'runMotor', blockType: 'command', text: 'run motor [PORT] at [POWER] % power',
                    arguments: {PORT: motorPort, POWER: power}},
                {opcode: 'runMotorFor', blockType: 'command', text: 'run motor [PORT] at [POWER] % power for [SECONDS] seconds',
                    arguments: {PORT: motorPort, POWER: power, SECONDS: number(1)}},
                {opcode: 'setDirection', blockType: 'command', text: 'set motor [PORT] direction to [DIRECTION]',
                    arguments: {PORT: motorPort, DIRECTION: menu('directions', '1')}},
                {opcode: 'stopMotor', blockType: 'command', text: 'stop motor [PORT]', arguments: {PORT: motorPort}},
                '---',
                {opcode: 'distance', blockType: 'reporter', text: 'distance (0–100) on [PORT]', arguments: {PORT: sensorPort}},
                {opcode: 'tiltCode', blockType: 'reporter', text: 'tilt number (0–4) on [PORT]', arguments: {PORT: sensorPort}},
                {opcode: 'isTilted', blockType: 'Boolean', text: 'tilt on [PORT] is [TILT]?',
                    arguments: {PORT: sensorPort, TILT: menu('tilts', 'any')}}
            ],
            menus: {
                motorPorts: {items: [...ports, {text: 'both ports', value: 'both'}]},
                sensorPorts: {items: [{text: 'automatic port', value: 'auto'}, ...ports]},
                directions: {items: [
                    {text: 'forward', value: '1'}, {text: 'reverse', value: '-1'}, {text: 'opposite direction', value: '0'}
                ]},
                tilts: {items: [
                    {text: 'any tilt', value: 'any'},
                    ...['flat', 'down', 'right', 'up', 'left'].map((text, index) => ({text, value: String(index)}))
                ]}
            }
        };
    }

    async scan() {
        this.disconnect();
        const hid = globalThis.navigator?.hid;
        if (!hid?.requestDevice) {
            this.runtime.emit('PERIPHERAL_REQUEST_ERROR', {
                extensionId, message: 'Open FabScratch over HTTPS in desktop Chrome or Edge to connect over USB.'
            });
            return;
        }

        const session = {hid, writes: Promise.resolve()};
        this.session = session;
        try {
            const devices = await hid.requestDevice({filters: [usbFilter]});
            if (this.session !== session) return;
            session.device = devices.find(device =>
                device.vendorId === usbFilter.vendorId && device.productId === usbFilter.productId);
            if (!session.device) {
                this.session = null;
                this.runtime.emit('PERIPHERAL_SCAN_TIMEOUT');
                return;
            }
            this.runtime.emit('PERIPHERAL_LIST_UPDATE', {
                [extensionId]: {peripheralId: extensionId, name: session.device.productName || name}
            });
        } catch (error) {
            if (error.name === 'NotFoundError' && this.session === session) {
                this.session = null;
                this.runtime.emit('PERIPHERAL_SCAN_TIMEOUT');
                return;
            }
            this.fail(session, error);
        }
    }

    async connect(id) {
        const session = this.session;
        if (id !== extensionId || !session?.device || session.opening) return;
        session.opening = this.open(session);
        try {
            await session.opening;
        } catch (error) {
            this.fail(session, error);
        }
    }

    async open(session) {
        await this.closing;
        if (this.session !== session) return;
        const {device, hid} = session;
        session.ownsDevice = true;
        if (!device.opened) await device.open();
        if (this.session !== session) return;

        session.onInput = ({data}) => this.receive(data);
        session.onDisconnect = event => {
            if (event.device === device) this.fail(session, new Error('The WeDo 1.0 USB hub was unplugged.'));
        };
        device.addEventListener('inputreport', session.onInput);
        hid.addEventListener('disconnect', session.onDisconnect);
        await device.sendReport(0, motorReport(0, 0));
        if (this.session !== session) return;

        session.lastPower = [0, 0];
        session.ready = true;
        this.runtime.emit('PERIPHERAL_CONNECTED');
    }

    disconnect() {
        const session = this.session;
        if (!session) return this.closing;
        this.session = null;
        for (const motor of Object.values(this.motors)) {
            this.setPower(motor, 0);
            motor.direction = 1;
        }
        this.sensors = {};
        if (session.onInput) {
            session.device.removeEventListener('inputreport', session.onInput);
            session.hid.removeEventListener('disconnect', session.onDisconnect);
        }
        this.closing = this.closing.then(async () => {
            await Promise.allSettled([session.opening, session.writes]);
            if (!session.ownsDevice || !session.device.opened) return;
            // Stop both outputs before closing, even when there was an earlier write error.
            await session.device.sendReport(0, motorReport(0, 0)).catch(() => {});
            await session.device.close().catch(() => {});
        });
        if (session.ready) this.runtime.emit('PERIPHERAL_DISCONNECTED');
        return this.closing;
    }

    fail(session, error) {
        if (this.session !== session) return;
        const event = session.ready ? 'PERIPHERAL_CONNECTION_LOST_ERROR' : 'PERIPHERAL_REQUEST_ERROR';
        this.disconnect();
        this.runtime.emit(event, {extensionId, message: error.message});
    }

    isConnected() {
        return Boolean(this.session?.ready && this.session.device.opened);
    }

    receive(data) {
        if (data.byteLength < 6) return;
        this.sensors = {
            A: decodeSensor(data.getUint8(2), data.getUint8(3)),
            B: decodeSensor(data.getUint8(4), data.getUint8(5))
        };
    }

    sensor(port, metric) {
        if (!this.isConnected()) return undefined;
        if (port === 'auto') return this.sensors.A?.[metric] ?? this.sensors.B?.[metric];
        return this.sensors[port]?.[metric];
    }

    distance({PORT}) { return this.sensor(PORT, 'distance') ?? 100; }
    tiltCode({PORT}) { return this.sensor(PORT, 'tilt') ?? 0; }
    isTilted({PORT, TILT}) {
        const tilt = this.sensor(PORT, 'tilt');
        return tilt !== undefined && (TILT === 'any' ? tilt !== 0 : tilt === Number(TILT));
    }

    selectedMotors(port) {
        return portNames.filter(name => port === 'both' || port === name).map(name => this.motors[name]);
    }

    writeMotors(session) {
        session.writes = session.writes.then(async () => {
            if (this.session !== session || !this.isConnected()) return;
            const [a, b] = portNames.map(port => {
                const motor = this.motors[port];
                return powerByte(motor.power * motor.direction);
            });
            if (a === session.lastPower[0] && b === session.lastPower[1]) return;
            await session.device.sendReport(0, motorReport(a, b));
            session.lastPower = [a, b];
        }).catch(error => this.fail(session, error));
        return session.writes;
    }

    setPower(motor, power) {
        const run = motor.run;
        if (run) {
            motor.run = null;
            run.motors.delete(motor);
            if (!run.motors.size) {
                clearTimeout(run.timer);
                run.finish();
            }
        }
        motor.power = power;
    }

    runMotor({PORT, POWER}) {
        if (!this.isConnected()) return;
        for (const motor of this.selectedMotors(PORT)) this.setPower(motor, Number(POWER) || 0);
        return this.writeMotors(this.session);
    }

    async runMotorFor({PORT, POWER, SECONDS}) {
        if (!this.isConnected()) return;
        const duration = Math.max(0, Math.min(2147483647, Number(SECONDS) * 1000 || 0));
        if (!duration) return this.stopMotor({PORT});

        const session = this.session;
        const run = {motors: new Set(this.selectedMotors(PORT))};
        if (!run.motors.size) return;
        const finished = new Promise(resolve => { run.finish = resolve; });
        for (const motor of run.motors) {
            this.setPower(motor, Number(POWER) || 0);
            motor.run = run;
        }
        await this.writeMotors(session);
        if (run.motors.size) {
            run.timer = setTimeout(() => {
                for (const motor of run.motors) {
                    motor.run = null;
                    motor.power = 0;
                }
                run.motors.clear();
                this.writeMotors(session).then(run.finish);
            }, duration);
        }
        return finished;
    }

    setDirection({PORT, DIRECTION}) {
        if (!this.isConnected()) return;
        const direction = Number(DIRECTION);
        if (![1, -1, 0].includes(direction)) return;
        for (const motor of this.selectedMotors(PORT)) motor.direction = direction || -motor.direction;
        return this.writeMotors(this.session);
    }

    stopMotor({PORT}) {
        return this.runMotor({PORT, POWER: 0});
    }
}
