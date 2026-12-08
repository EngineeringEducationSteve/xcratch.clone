import {decodePattern, defaultPattern, defaultSize, sizes} from './neopixel-pattern.js';
import {createPatternField} from './neopixel-pattern-field.js';

// FabLab Tools Spotlight sends one line of zero-padded RGB channels per frame.
const extensionId = 'neopixelgrids';
const name = 'NeoPixel Grids';
const encoder = new TextEncoder();
const artwork = new URL('./artwork/neopixelgrids.png', import.meta.url).href;

const color = defaultValue => ({type: 'color', defaultValue});
const coordinate = {type: 'number', defaultValue: 1};

function rgb(value) {
    if (typeof value === 'string' && /^#[\da-f]{3}$/i.test(value)) {
        value = '#' + [...value.slice(1)].map(digit => digit.repeat(2)).join('');
    }
    const packed = typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ?
        Number.parseInt(value.slice(1), 16) : Number(value);
    return [(packed >>> 16) & 255, (packed >>> 8) & 255, packed & 255];
}

export const entry = {
    name,
    extensionId,
    iconURL: artwork,
    insetIconURL: artwork,
    description: 'Draw colors, gradients, and pixel art on a FabLab USB NeoPixel grid.',
    featured: true,
    internetConnectionRequired: false,
    launchPeripheralConnectionFlow: true,
    useAutoScan: true,
    browserConnection: true,
    prescanMessage: 'Plug in your NeoPixel grid and choose its USB serial port in the browser.',
    connectingMessage: 'Opening the NeoPixel grid’s USB serial port…',
    connectionIconURL: artwork,
    connectionSmallIconURL: artwork,
    connectionTipIconURL: artwork,
    helpLink: new URL('../editor/extensions.html#neopixelgrids', import.meta.url).href
};

export class blockClass {
    constructor(runtime) {
        this.runtime = runtime;
        this.closing = Promise.resolve();
        this.setSize({SIZE: defaultSize});
        runtime.registerPeripheralExtension(extensionId, this);
    }

    getInfo() {
        return {
            id: extensionId,
            name,
            extensionURL: new URL('./neopixelgrids.js', import.meta.url).href,
            blockIconURI: artwork,
            showStatusButton: true,
            color1: '#6253a8',
            customFieldTypes: {
                pattern: {output: 'String', outputShape: 2, implementation: createPatternField}
            },
            blocks: [
                {opcode: 'showPattern', blockType: 'command', text: 'show NeoPixel pattern [PATTERN]',
                    arguments: {PATTERN: {type: 'pattern', defaultValue: defaultPattern}}},
                {opcode: 'setSize', blockType: 'command', text: 'set NeoPixel grid size to [SIZE]',
                    arguments: {SIZE: {type: 'string', menu: 'sizes', defaultValue: defaultSize}}},
                {opcode: 'fill', blockType: 'command', text: 'fill grid with [COLOR]',
                    arguments: {COLOR: color('#ff9d00')}},
                {opcode: 'gradient', blockType: 'command', text: 'fill grid [DIRECTION] from [START] to [END]',
                    arguments: {
                        DIRECTION: {type: 'string', menu: 'directions', defaultValue: 'horizontal'},
                        START: color('#ff004d'), END: color('#348bff')
                    }},
                {opcode: 'setPixel', blockType: 'command', text: 'set pixel at column [COLUMN] row [ROW] to [COLOR]',
                    arguments: {COLUMN: coordinate, ROW: coordinate, COLOR: color('#ffffff')}},
                {opcode: 'showGrid', blockType: 'command', text: 'show NeoPixel grid'}
            ],
            menus: {
                sizes: {items: [...sizes].map(([value, [width, height]]) => ({text: `${width} × ${height}`, value}))},
                directions: {items: [
                    {text: 'left to right', value: 'horizontal'}, {text: 'top to bottom', value: 'vertical'}
                ]}
            }
        };
    }

    async scan() {
        this.disconnect();
        const serial = globalThis.navigator?.serial;
        if (typeof serial?.requestPort !== 'function') {
            this.runtime.emit('PERIPHERAL_REQUEST_ERROR', {
                extensionId, message: 'Open FabScratch over HTTPS in desktop Chrome or Edge to connect over USB serial.'
            });
            return;
        }

        const session = {writes: Promise.resolve()};
        this.session = session;
        try {
            // Open the picker directly from the connection dialog’s button press.
            const port = await serial.requestPort();
            if (this.session !== session) return;
            session.port = port;
            this.runtime.emit('PERIPHERAL_LIST_UPDATE', {
                [extensionId]: {peripheralId: extensionId, name}
            });
        } catch (error) {
            if (this.session !== session) return;
            if (error.name === 'NotFoundError') {
                this.session = null;
                this.runtime.emit('PERIPHERAL_SCAN_TIMEOUT');
            } else {
                this.fail(session, error);
            }
        }
    }

    async connect(id) {
        const session = this.session;
        if (id !== extensionId || !session?.port || session.opening) return;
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
        const {port} = session;
        session.onDisconnect = () => this.fail(session, new Error('The NeoPixel grid was unplugged.'));
        port.addEventListener('disconnect', session.onDisconnect);
        await port.open({baudRate: 115200});
        session.opened = true;
        if (this.session !== session) return;
        if (!port.writable) throw new Error('The NeoPixel grid’s USB serial port is unavailable.');

        session.writer = port.writable.getWriter();
        this.frame.fill(0);
        this.runtime.emit('PERIPHERAL_CONNECTED');
    }

    disconnect() {
        const session = this.session;
        if (!session) return this.closing;
        this.session = null;
        if (session.onDisconnect) session.port.removeEventListener('disconnect', session.onDisconnect);
        this.closing = this.closing.then(async () => {
            await session.opening?.catch(() => {});
            if (session.writer) {
                await session.writer.abort().catch(() => {});
                session.writer.releaseLock();
            }
            if (session.opened) await session.port.close().catch(() => {});
        });
        if (session.writer) this.runtime.emit('PERIPHERAL_DISCONNECTED');
        return this.closing;
    }

    fail(session, error) {
        if (this.session !== session) return;
        const event = session.writer ? 'PERIPHERAL_CONNECTION_LOST_ERROR' : 'PERIPHERAL_REQUEST_ERROR';
        this.disconnect();
        this.runtime.emit(event, {extensionId, message: error.message});
    }

    isConnected() {
        return Boolean(this.session?.writer);
    }

    setSize({SIZE}) {
        const dimensions = sizes.get(SIZE);
        if (!dimensions || SIZE === this.size) return;
        this.size = SIZE;
        [this.width, this.height] = dimensions;
        this.frame = new Uint8Array(this.width * this.height * 3);
    }

    fill({COLOR}) {
        const channels = rgb(COLOR);
        for (let index = 0; index < this.frame.length; index += 3) this.frame.set(channels, index);
    }

    gradient({DIRECTION, START, END}) {
        const start = rgb(START);
        const end = rgb(END);
        const vertical = DIRECTION === 'vertical';
        const steps = (vertical ? this.height : this.width) - 1;
        const ramp = Array.from({length: steps + 1}, (_, i) => {
            const progress = steps === 0 ? 0 : i / steps;
            return start.map((channel, k) => Math.round(channel + (end[k] - channel) * progress));
        });

        for (let y = 0; y < this.height; y++) {
            for (let x = 0; x < this.width; x++) {
                this.frame.set(ramp[vertical ? y : x], 3 * (y * this.width + x));
            }
        }
    }

    setPixel({COLUMN, ROW, COLOR}) {
        const x = Number(COLUMN) - 1;
        const y = Number(ROW) - 1;
        if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= this.width || y >= this.height) return;
        this.frame.set(rgb(COLOR), 3 * (y * this.width + x));
    }

    showPattern({PATTERN}) {
        const pattern = decodePattern(PATTERN);
        if (!pattern) return;
        this.setSize({SIZE: pattern.size});
        this.frame = pattern.pixels;
        return this.showGrid();
    }

    showGrid() {
        const session = this.session;
        if (!session?.writer) return;

        // Snapshot the frame at the block call. Later drawing cannot change this write.
        const digits = Array.from(this.frame, value => String(value).padStart(3, '0')).join('');
        const payload = encoder.encode(digits + '\n');
        session.writes = session.writes.then(() => {
            if (this.session === session) return session.writer.write(payload);
        }).catch(error => this.fail(session, error));
        return session.writes;
    }
}
