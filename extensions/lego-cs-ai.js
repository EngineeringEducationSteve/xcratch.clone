import {LegoWebBluetooth} from './lego-web-bluetooth.js';

// BLE RPC 2.3 used by the LEGO Education Computer Science & AI hardware.
// Protocol reference: https://pypi.org/project/legoeducation/1.2.0/
const service = '0000fd02-0000-1000-8000-00805f9b34fb';
const command = '0000fd02-0001-1000-8000-00805f9b34fb';
const notifications = '0000fd02-0002-1000-8000-00805f9b34fb';
const companyId = 0x0397;
const singleMotorConnections = new WeakMap();
// Connection-card colors use firmware IDs in byte 2 of LEGO manufacturer data.
const connectionCardColors = new Map([
    ['Red', 9], ['Yellow', 7], ['Blue', 3], ['Green', 6],
    ['Purple', 2], ['Magenta', 1], ['Azure', 4], ['Orange', 8]
]);
const responseTimeout = 5000;
const colors = ['black', 'magenta', 'purple', 'blue', 'azure', 'teal', 'green', 'yellow', 'orange', 'red', 'white'];
const notificationLengths = new Map([[0, 2], [1, 20], [3, 3], [4, 1], [10, 12], [12, 13], [15, 6], [16, 1]]);

const number = defaultValue => ({type: 'number', defaultValue});
const menu = (name, defaultValue) => ({type: 'string', menu: name, defaultValue});
const block = (opcode, text, blockType, args = {}) => ({opcode, text, blockType, arguments: args});
const side = menu('side', '1');
const power = number(50);
function singleMotor(slot, id) {
    return {
        id, kind: 0, name: `Single Motor ${slot}`,
        artwork: 'legocsaisingle',
        description: `Connect and control single motor ${slot}.`,
        blocks: [
            block('singleMotorPower', `run single motor ${slot} at [POWER] % power`, 'command', {POWER: power}),
            block('singleMotorStop', `stop single motor ${slot}`, 'command'),
            block('singleMotorPosition', `single motor ${slot} position`, 'reporter')
        ]
    };
}
const doubleBlocks = [
    block('setMotorPower', 'run [MOTOR] at [POWER] % power', 'command', {MOTOR: menu('motors', '3'), POWER: power}),
    block('stopMotor', 'stop [MOTOR]', 'command', {MOTOR: menu('motors', '3')}),
    block('motorPosition', '[SIDE] motor position', 'reporter', {SIDE: side}),
    block('orientation', '[AXIS] angle', 'reporter', {AXIS: menu('axis', 'yaw')})
];
const colorBlocks = [
    block('detectedColor', 'detected color', 'reporter'),
    block('reflection', 'reflected light %', 'reporter')
];
const controllerBlocks = [
    block('lever', '[SIDE] lever %', 'reporter', {SIDE: side}),
    block('leverAngle', '[SIDE] lever angle', 'reporter', {SIDE: side})
];

const devices = [
    // Keep the original extension ID so saved single-motor projects use slot A.
    singleMotor('A', 'legocsaisingle'),
    singleMotor('B', 'legocsaisingleb'),
    singleMotor('C', 'legocsaisinglec'),
    {id: 'legocsaidouble', name: 'Double Motor', kind: 1, blocks: doubleBlocks, description: 'Run two motors and read position and tilt.'},
    {id: 'legocsaicolor', name: 'Color Sensor', kind: 2, blocks: colorBlocks, description: 'Read colors and reflected light.'},
    {id: 'legocsaicontroller', name: 'Controller', kind: 3, blocks: controllerBlocks, description: 'Read both levers to control a project.'}
];

class LegoCsAiBlocks {
    constructor(runtime, device) {
        this.runtime = runtime;
        this.device = device;
        if (device.kind === 0 && !singleMotorConnections.has(runtime)) {
            singleMotorConnections.set(runtime, new Map());
        }
        this.reset();
        runtime.registerPeripheralExtension(device.id, this);
        if (device.kind < 2) {
            runtime.on('PROJECT_STOP_ALL', () => this.stopMotor({MOTOR: device.kind === 0 ? '1' : '3'}));
        }
    }

    getInfo() {
        return {
            id: this.device.id,
            name: `LEGO ${this.device.name}`,
            extensionURL: this.constructor.extensionURL,
            blockIconURI: this.constructor.artwork,
            showStatusButton: true,
            blocks: this.device.blocks,
            menus: {
                side: {items: [{text: 'left', value: '1'}, {text: 'right', value: '2'}]},
                motors: {items: [{text: 'left motor', value: '1'}, {text: 'right motor', value: '2'}, {text: 'both motors', value: '3'}]},
                axis: {items: ['yaw', 'pitch', 'roll']}
            }
        };
    }

    scan({cardColor} = {}) {
        if (!LegoWebBluetooth.isSupported()) {
            this.runtime.emit(this.runtime.constructor.PERIPHERAL_REQUEST_ERROR, {
                extensionId: this.device.id, message: 'Open FabScratch over HTTPS in Chrome or Edge to connect.'
            });
            return;
        }
        this.disconnect();
        this.reset();
        const dataPrefix = [2, this.device.kind];
        if (connectionCardColors.has(cardColor)) dataPrefix.push(connectionCardColors.get(cardColor));
        const transport = new LegoWebBluetooth(this.runtime, this.device.id, {
            filters: [{
                services: [service],
                manufacturerData: {[companyId]: {dataPrefix}}
            }]
        }, () => this.initialize(transport), () => {
            this.releaseMotor(transport);
            if (this.ble === transport) this.reset();
        });
        this.ble = transport;
    }

    async connect(id) {
        const transport = this.ble;
        if (!transport?.active || transport.device?.id !== id) return;
        if (this.device.kind === 0) {
            const slots = singleMotorConnections.get(this.runtime);
            const existing = slots.get(id);
            if (existing?.transport.active && existing.transport !== transport) {
                transport.disconnect();
                this.runtime.emit(this.runtime.constructor.PERIPHERAL_REQUEST_ERROR, {
                    extensionId: this.device.id,
                    message: `That motor is already connected as ${existing.name}.`
                });
                return;
            }
            slots.set(id, {transport, name: this.device.name});
        }
        await transport.connectPeripheral(id);
        if (!transport.active) this.releaseMotor(transport);
    }

    releaseMotor(transport) {
        if (this.device.kind !== 0 || !transport) return;
        const slots = singleMotorConnections.get(this.runtime);
        for (const [id, current] of slots) {
            if (current.transport === transport) slots.delete(id);
        }
    }

    async disconnect() {
        const transport = this.ble;
        const stop = this.isConnected() && this.device.kind < 2;
        this.initialized = false;
        if (stop) await transport.write(service, command, Uint8Array.of(138, this.device.kind === 0 ? 1 : 3));
        transport?.disconnect();
        this.releaseMotor(transport);
        if (this.ble === transport) this.reset();
    }

    isConnected() {
        return this.initialized && Boolean(this.ble?.isConnected());
    }

    reset() {
        this.pending?.complete();
        this.initialized = false;
        this.position = {};
        this.angles = {};
        this.levers = {};
        this.leverAngles = {};
        this.color = 'none';
        this.light = 0;
    }

    async initialize(transport) {
        await transport.startNotifications(service, notifications, data => this.receive(data));
        if (this.ble !== transport || !transport.isConnected()) return;
        const info = await this.request(Uint8Array.of(0), 1);
        if (info.byteLength < 17 || info.getUint8(1) !== 2 || info.getUint8(2) !== 3 ||
            info.getUint16(15, true) !== 0x0200 + this.device.kind) {
            throw new Error('Expected a matching LEGO CS & AI device with RPC 2.3 firmware.');
        }
        if (this.ble !== transport || !transport.isConnected()) return;
        const response = await this.request(Uint8Array.of(40, 100, 0), 41);
        if (response.byteLength < 2 || response.getUint8(1) !== 0) {
            throw new Error('The LEGO device refused to start sending sensor data.');
        }
        if (this.ble === transport && transport.isConnected()) this.initialized = true;
    }

    request(bytes, responseId) {
        if (!this.ble?.isConnected()) return Promise.reject(new Error('LEGO device disconnected.'));
        return new Promise((resolve, reject) => {
            const complete = data => {
                clearTimeout(timeout);
                this.pending = null;
                if (data) resolve(data);
                else reject(new Error('No response from the LEGO device.'));
            };
            const timeout = setTimeout(complete, responseTimeout);
            this.pending = {responseId, complete};
            this.ble.write(service, command, bytes).then(written => {
                if (!written && this.pending?.complete === complete) complete();
            });
        });
    }

    receive(message) {
        const bytes = Uint8Array.from(atob(message), character => character.charCodeAt(0));
        const data = new DataView(bytes.buffer);
        if (this.pending && bytes[0] === this.pending.responseId) {
            this.pending.complete(data);
            return;
        }
        if (bytes[0] !== 60 || bytes.length < 3) return;
        const end = 3 + data.getUint16(1, true);
        if (end > bytes.length) return;
        for (let offset = 3; offset < end;) {
            const type = bytes[offset++];
            const length = notificationLengths.get(type);
            if (!length || offset + length > end) break;
            if (type === 1) {
                this.angles.yaw = data.getInt16(offset + 2, true);
                this.angles.pitch = data.getInt16(offset + 4, true);
                this.angles.roll = data.getInt16(offset + 6, true);
            } else if (type === 10) {
                this.position[bytes[offset]] = data.getInt32(offset + 7, true);
            } else if (type === 12) {
                this.color = colors[data.getInt8(offset)] ?? 'none';
                this.light = bytes[offset + 1];
            } else if (type === 15) {
                this.levers[1] = data.getInt8(offset);
                this.levers[2] = data.getInt8(offset + 1);
                this.leverAngles[1] = data.getInt16(offset + 2, true);
                this.leverAngles[2] = data.getInt16(offset + 4, true);
            }
            offset += length;
        }
    }

    setMotorPower({MOTOR, POWER}) {
        if (!this.isConnected()) return;
        const bytes = Uint8Array.of(132, Number(MOTOR), 0, 0);
        const duty = Math.round(Math.max(-100, Math.min(100, Number(POWER) || 0)) * 100);
        new DataView(bytes.buffer).setInt16(2, duty, true);
        return this.ble.write(service, command, bytes);
    }

    stopMotor({MOTOR}) {
        if (this.isConnected()) return this.ble.write(service, command, Uint8Array.of(138, Number(MOTOR)));
    }

    singleMotorPower({POWER}) { return this.setMotorPower({MOTOR: '1', POWER}); }
    singleMotorStop() { return this.stopMotor({MOTOR: '1'}); }
    singleMotorPosition() { return this.motorPosition({SIDE: '1'}); }
    motorPosition({SIDE}) { return this.position[SIDE] ?? 0; }
    orientation({AXIS}) { return this.angles[AXIS] ?? 0; }
    detectedColor() { return this.color; }
    reflection() { return this.light; }
    lever({SIDE}) { return this.levers[SIDE] ?? 0; }
    leverAngle({SIDE}) { return this.leverAngles[SIDE] ?? 0; }
}

export function createCsAiExtension(id) {
    const device = devices.find(candidate => candidate.id === id);
    const artwork = new URL(`./artwork/${device.artwork ?? id}.png`, import.meta.url).href;
    return {
        entry: {
            name: `LEGO CS & AI: ${device.name}`,
            extensionId: id,
            iconURL: artwork,
            insetIconURL: artwork,
            description: device.description,
            featured: true,
            bluetoothRequired: true,
            webBluetoothOnly: true,
            internetConnectionRequired: false,
            launchPeripheralConnectionFlow: true,
            useAutoScan: true,
            connectionCardColors: [...connectionCardColors.keys()],
            connectionIconURL: artwork,
            connectionSmallIconURL: artwork,
            connectionTipIconURL: artwork,
            helpLink: new URL('../editor/extensions.html#cs-ai', import.meta.url).href
        },
        blockClass: class extends LegoCsAiBlocks {
            static artwork = artwork;
            static extensionURL = new URL(`./${id}.js`, import.meta.url).href;
            constructor(runtime) { super(runtime, device); }
        }
    };
}
