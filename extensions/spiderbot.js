import {LegoWebBluetooth} from './lego-web-bluetooth.js';

const extensionId = 'spiderbot';
const name = 'SpiderBot Defense';
const service = 'f7b56001-9661-494f-8556-5e18e69884cd';
const receive = 'f7b56002-9661-494f-8556-5e18e69884cd';
const flashCommand = new TextEncoder().encode('FIRE');
const artwork = new URL('./artwork/spiderbot.png', import.meta.url).href;

export const entry = {
    name,
    extensionId,
    iconURL: artwork,
    insetIconURL: artwork,
    description: 'Trigger the Pico W infrared flashlight over Bluetooth.',
    featured: true,
    bluetoothRequired: true,
    webBluetoothOnly: true,
    internetConnectionRequired: false,
    launchPeripheralConnectionFlow: true,
    useAutoScan: true,
    prescanMessage: 'Turn on the SpiderBot flashlight and choose your assigned SBD- device in the Bluetooth picker.',
    connectingMessage: 'Connecting to the SpiderBot flashlight…',
    connectionIconURL: artwork,
    connectionSmallIconURL: artwork,
    connectionTipIconURL: artwork,
    helpLink: new URL('../editor/extensions.html#spiderbot', import.meta.url).href
};

export class blockClass {
    constructor(runtime) {
        this.runtime = runtime;
        this.ready = false;
        runtime.registerPeripheralExtension(extensionId, this);
    }

    getInfo() {
        return {
            id: extensionId,
            name,
            extensionURL: new URL('./spiderbot.js', import.meta.url).href,
            blockIconURI: artwork,
            showStatusButton: true,
            color1: '#426778',
            blocks: [{opcode: 'flash', blockType: 'command', text: 'flash SpiderBot infrared LED'}]
        };
    }

    scan() {
        this.disconnect();
        if (!LegoWebBluetooth.isSupported()) {
            this.runtime.emit(this.runtime.constructor.PERIPHERAL_REQUEST_ERROR, {
                extensionId, message: 'Open FabScratch over HTTPS in Chrome or Edge to connect over Bluetooth.'
            });
            return;
        }

        // The device can advertise its name without advertising the full service UUID.
        const transport = new LegoWebBluetooth(this.runtime, extensionId, {
            filters: [{namePrefix: 'SBD-'}],
            optionalServices: [service]
        }, async () => {
            // Verify the characteristic without flashing during connection.
            await transport.enqueue(service, receive, characteristic => {
                if (!characteristic.properties.write) {
                    throw new Error('The flashlight does not support Bluetooth writes with response.');
                }
            });
            if (this.ble === transport && transport.isConnected()) this.ready = true;
        }, () => {
            if (this.ble === transport) this.ready = false;
        });
        this.ble = transport;
    }

    connect(id) {
        return this.ble?.connectPeripheral(id);
    }

    disconnect() {
        const transport = this.ble;
        this.ble = null;
        this.ready = false;
        transport?.disconnect();
    }

    isConnected() {
        return this.ready && Boolean(this.ble?.isConnected());
    }

    flash() {
        if (!this.isConnected()) return;
        return this.ble.write(service, receive, flashCommand, undefined, true);
    }
}
