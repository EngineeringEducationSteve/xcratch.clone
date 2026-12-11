const keyItems = keys => [...keys].map(value => ({text: value, value}));
const directions = Object.entries({W: 'Forward', S: 'Back', A: 'Left', D: 'Right'});
const keyLabels = {'LEFT ARROW': '←', 'RIGHT ARROW': '→', 'UP ARROW': '↑', 'DOWN ARROW': '↓'};
const labeledKeys = entries => entries.map(([value, label]) => ({
    text: `${label} (key ${keyLabels[value] ?? value})`,
    value
}));

const spectralLevels = keys => labeledKeys([...keys].map((key, index) => [key, `Level ${index + 1}`]));

function ranges(keys, limits, unit) {
    return [...keys].map((value, index) => {
        const lower = limits[index - 1];
        const upper = limits[index];
        const interval = lower === undefined ? `< ${upper}` :
            upper === undefined ? `≥ ${lower}` : `${lower} to < ${upper}`;
        return {text: `${interval} ${unit}`, value};
    });
}

const gardenRanges = {
    temperature: ranges('0123456789', [10, 13, 16, 19, 21, 24, 27, 30, 33], '°C'),
    pressure: ranges('KLMNOPQRST', [1015, 1016, 1017, 1018, 1019, 1020, 1021, 1022, 1023], 'hPa'),
    humidity: ranges('ABCDEFGHIJ', [35, 37, 39, 41, 43, 45, 47, 49, 51], '%')
};

// The firmware sends one key and Enter per measurement, in this order.
const gardenMeasurements = Object.keys(gardenRanges);
const gardenReportGap = 1000;
const keyboardHat = (opcode, text, items) => ({opcode, text, items, hasKeyMenu: true});
const fixedKeyHat = (opcode, text, key) => ({opcode, text, items: keyItems([key]), hasKeyMenu: false});
const devices = {
    fabbeats: {
        name: 'FabBeats',
        description: 'Play projects with the 16-key RGB keypad.',
        color: '#8657bb',
        hats: [keyboardHat('whenPad', 'when FabBeats pad [KEY] is pressed', keyItems('0123456789ABCDEF'))]
    },
    fabkey: {
        name: 'FabKey',
        description: 'Trigger blocks by scanning RFID tags A–F.',
        color: '#925829',
        hats: [keyboardHat('whenTag', 'when FabKey tag [KEY] is scanned', keyItems('ABCDEF'))]
    },
    // Saved projects store this extension ID as part of each block opcode.
    codebuilderfablab: {
        name: 'FabLab Inventions',
        description: 'Use FabLab temperature, tilt, gesture, and spectral analyzer devices.',
        helpAnchor: 'fablabinventions',
        color: '#247881',
        hats: [
            keyboardHat('whenTemperature', 'when FabLab temperature is [KEY]', labeledKeys([
                ['A', '30–44'], ['B', '45–59'], ['C', '60–74'], ['D', '75–89'], ['E', '90–100'], ['F', '100–120']
            ])),
            keyboardHat('whenTilt', 'when FabLab Tilt [KEY]', labeledKeys(directions)),
            keyboardHat('whenGesture', 'when FabLab Gesture [KEY]', labeledKeys(directions)),
            keyboardHat('whenSpectralRed', 'when Spectral Analyzer red is [KEY]', spectralLevels('ABCDE')),
            keyboardHat('whenSpectralGreen', 'when Spectral Analyzer green is [KEY]', spectralLevels('FGHIJ')),
            keyboardHat('whenSpectralBlue', 'when Spectral Analyzer blue is [KEY]', spectralLevels('KLMNO'))
        ]
    },
    fabgardensensor: {
        name: 'FabLab Garden Sensor',
        description: 'Use temperature, pressure, and humidity ranges from the garden sensor.',
        color: '#487932',
        hats: [
            keyboardHat('whenTemperature', 'when garden temperature is [KEY]', gardenRanges.temperature),
            keyboardHat('whenPressure', 'when garden pressure is [KEY]', gardenRanges.pressure),
            keyboardHat('whenHumidity', 'when garden humidity is [KEY]', gardenRanges.humidity)
        ]
    },
    fabasketch: {
        name: 'Fab-A-Sketch',
        description: 'Use the drawing pad’s joystick, color buttons, and pen toggle.',
        color: '#3c69ae',
        hats: [
            keyboardHat('whenMove', 'when Fab-A-Sketch moves [KEY]', labeledKeys([
                ['D', 'Right'], ['A', 'Left / Black'], ['S', 'Up'], ['W', 'Down']
            ])),
            keyboardHat('whenColor', 'when Fab-A-Sketch selects [KEY]', labeledKeys([
                ['X', 'Blue'], ['Y', 'White'], ['A', 'Black / Left'], ['B', 'Teal'], ['C', 'Green']
            ])),
            fixedKeyHat('whenPenToggle', 'when Fab-A-Sketch toggles its pen (key Z)', 'Z')
        ]
    },
    fablabstudy: {
        name: 'FabLab Study',
        description: 'Use the tilt sensor, complex controller, single button, or Nunchuck.',
        color: '#416a96',
        hats: [
            keyboardHat('whenTiltSensor', 'when Study tilt sensor tilts [KEY]', labeledKeys([
                ['A', 'Left'], ['D', 'Right']
            ])),
            fixedKeyHat('whenStartRound', 'when Study round start is pressed (Space)', 'SPACE'),
            // Keep the original opcodes for projects saved with the previous labels.
            keyboardHat('whenJump', 'when Study gesture sensor detects [KEY]', labeledKeys([
                ['W', 'Up'], ['A', 'Left'], ['S', 'Down'], ['D', 'Right']
            ])),
            keyboardHat('whenSwim', 'when Study joystick moves [KEY]', labeledKeys([
                ['UP ARROW', 'Up'], ['LEFT ARROW', 'Left'], ['DOWN ARROW', 'Down'], ['RIGHT ARROW', 'Right']
            ])),
            keyboardHat('whenTongue', 'when Study controller button [KEY] is pressed', keyItems('IJKL')),
            fixedKeyHat('whenSingleButton', 'when Study single button is pressed (key Z)', 'Z'),
            keyboardHat('whenNunchuckGesture', 'when Nunchuck gesture is [KEY]', labeledKeys([
                ['LEFT ARROW', 'Up'], ['RIGHT ARROW', 'Down'], ['DOWN ARROW', 'Left'], ['UP ARROW', 'Right']
            ])),
            keyboardHat('whenNunchuckTilt', 'when Nunchuck tilt is [KEY]', labeledKeys([
                ['0', '+X'], ['4', '−X'], ['1', '+Y'], ['3', '−Y'], ['2', '+Z'], ['6', '−Z']
            ])),
            keyboardHat('whenNunchuckHotspot', 'when Nunchuck thermal hotspot is in [KEY]', labeledKeys(
                [...'ABCDEFGHIJKLMNOP'].map((key, index) => [
                    key, `row ${Math.floor(index / 4) + 1}, column ${index % 4 + 1}`
                ])
            ))
        ]
    }
};

class FabLabKeyboardBlocks {
    constructor(runtime, id, device) {
        this.runtime = runtime;
        this.id = id;
        this.device = device;
        this.isGarden = id === 'fabgardensensor';
        this.keyHats = new Map();
        for (const hat of device.hats) {
            for (const {value} of hat.items) {
                if (!this.keyHats.has(value)) this.keyHats.set(value, []);
                this.keyHats.get(value).push(hat);
            }
        }

        this.gardenKeys = [];
        this.lastGardenKeyTime = 0;
        this.lastGardenReport = {};
        runtime.on('KEY_PRESSED', key => this.receiveKey(String(key).toUpperCase()));
        if (this.isGarden) {
            runtime.on('RUNTIME_DISPOSED', () => {
                this.gardenKeys = [];
                this.lastGardenReport = {};
            });
        }
    }

    getInfo() {
        const menus = {};
        const blocks = this.device.hats.map(({opcode, text, items, hasKeyMenu}) => {
            const info = {opcode, text, blockType: 'event', isEdgeActivated: false};
            if (hasKeyMenu) {
                menus[opcode] = {items, acceptReporters: false};
                info.arguments = {KEY: {type: 'string', menu: opcode, defaultValue: items[0].value}};
            }
            return info;
        });

        if (this.isGarden) {
            menus.measurements = {items: gardenMeasurements, acceptReporters: false};
            blocks.push(
                {opcode: 'whenReport', text: 'when Garden Sensor reports', blockType: 'event', isEdgeActivated: false},
                {
                    opcode: 'lastRange',
                    text: 'last garden [MEASUREMENT] range',
                    blockType: 'reporter',
                    arguments: {
                        MEASUREMENT: {type: 'string', menu: 'measurements', defaultValue: 'temperature'}
                    }
                }
            );
        }

        return {
            id: this.id,
            name: this.device.name,
            extensionURL: this.constructor.extensionURL,
            blockIconURI: this.constructor.artwork,
            color1: this.device.color,
            blocks,
            menus
        };
    }

    receiveKey(key) {
        if (this.isGarden) {
            this.receiveGardenKey(key);
            return;
        }

        for (const {opcode, hasKeyMenu} of this.keyHats.get(key) ?? []) {
            const fields = hasKeyMenu ? {KEY: key} : undefined;
            this.runtime.startHats(`${this.id}_${opcode}`, fields);
        }
    }

    receiveGardenKey(key) {
        const now = Date.now();
        if (now - this.lastGardenKeyTime > gardenReportGap) this.gardenKeys = [];
        this.lastGardenKeyTime = now;

        // A new temperature key can resynchronize an interrupted report.
        if (/^[0-9]$/.test(key)) {
            this.gardenKeys = [key];
            return;
        }
        if (this.gardenKeys.length === 0) return;

        const index = this.gardenKeys.length;
        const measurement = gardenMeasurements[Math.floor(index / 2)];
        const expected = index % 2 === 1 ? key === 'ENTER' :
            gardenRanges[measurement].some(item => item.value === key);
        if (!expected) {
            this.gardenKeys = [];
            return;
        }

        this.gardenKeys.push(key);
        if (this.gardenKeys.length !== 6) return;

        const report = this.gardenKeys;
        this.gardenKeys = [];
        for (const [index, measurement] of gardenMeasurements.entries()) {
            const value = report[2 * index];
            this.lastGardenReport[measurement] = gardenRanges[measurement].find(item => item.value === value).text;
        }
        for (const index of gardenMeasurements.keys()) {
            const hat = this.device.hats[index];
            this.runtime.startHats(`${this.id}_${hat.opcode}`, {KEY: report[2 * index]});
        }
        this.runtime.startHats(`${this.id}_whenReport`);
    }

    lastRange({MEASUREMENT}) {
        return gardenMeasurements.includes(MEASUREMENT) ? this.lastGardenReport[MEASUREMENT] ?? '' : '';
    }
}

export function createFabLabKeyboardExtension(id) {
    const device = devices[id];
    const artwork = new URL(`./artwork/${id}.png`, import.meta.url).href;
    return {
        entry: {
            name: device.name,
            extensionId: id,
            iconURL: artwork,
            insetIconURL: artwork,
            description: device.description,
            featured: true,
            internetConnectionRequired: false,
            helpLink: new URL(`../editor/extensions.html#${device.helpAnchor ?? id}`, import.meta.url).href
        },
        blockClass: class extends FabLabKeyboardBlocks {
            static extensionURL = new URL(`./${id}.js`, import.meta.url).href;
            static artwork = artwork;
            constructor(runtime) { super(runtime, id, device); }
        }
    };
}
