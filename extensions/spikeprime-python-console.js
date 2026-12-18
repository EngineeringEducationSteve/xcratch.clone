// SPIKE 3 MicroPython console startup follows BrickBending's USB controller:
// https://github.com/EngineeringEducationSteve/brickbending/blob/f3cfcb1d6fd08fc356a79a37efc74ecab2a42cb8/spike_controller.html
import {primeColorName} from './spikeprime-protocol.js';

const reportPrefix = '@@FSP1:';
const encoder = new TextEncoder();
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

const program = `import sys, select, time, hub, motor, color_sensor, distance_sensor, force_sensor
from hub import port
ports = (port.A, port.B, port.C, port.D, port.E, port.F)

def apply_light(command):
    parts = command.split(',')
    action = parts[0]
    try:
        if action == 'C' and len(parts) == 1:
            hub.light_matrix.clear()
        elif action == 'P' and len(parts) == 4:
            x, y, brightness = (int(value) for value in parts[1:])
            if 0 <= x < 5 and 0 <= y < 5 and 0 <= brightness <= 100:
                hub.light_matrix.set_pixel(x, y, brightness)
        elif action == 'F' and len(parts) == 2:
            brightness = int(parts[1])
            if 0 <= brightness <= 100:
                for y in range(5):
                    for x in range(5):
                        hub.light_matrix.set_pixel(x, y, brightness)
        elif action == 'B' and len(parts) == 2:
            choice = int(parts[1])
            if 0 <= choice <= 10:
                hub.light.color(hub.light.POWER, choice)
    except (AttributeError, OSError, TypeError, ValueError) as error:
        print('@@FSP1:LIGHT ' + str(error))


def read_sensor(function, port, fallback):
    try:
        result = function(port)
        return result if isinstance(result, (int, float)) else fallback
    except (OSError, ValueError, TypeError, RuntimeError):
        return fallback

def battery_percent():
    try:
        value = hub.battery.capacity_left()
        return value if isinstance(value, (int, float)) else -1
    except (AttributeError, OSError, TypeError, RuntimeError):
        return -1

speeds = [0] * 6
running = [0] * 6
command = ''
discard = False
last_command = time.ticks_ms()
last_report = None

try:
    while True:
        for _ in range(48):
            if sys.stdin not in select.select([sys.stdin], [], [], 0)[0]:
                break
            character = sys.stdin.read(1)
            if not character:
                break
            if character == '\\n':
                if not discard and command.startswith('L,'):
                    apply_light(command[2:])
                elif not discard and command.startswith('M,'):
                    try:
                        values = [int(part) for part in command[2:].split(',')]
                        if len(values) == 6 and all(-100 <= speed <= 100 for speed in values):
                            speeds = values
                            last_command = time.ticks_ms()
                    except ValueError:
                        pass
                command = ''
                discard = False
            elif len(command) < 40 and not discard:
                command += character
            else:
                discard = True

        now = time.ticks_ms()
        for index, port in enumerate(ports):
            speed = speeds[index] if time.ticks_diff(now, last_command) < 1200 else 0
            if speed != running[index]:
                try:
                    if speed:
                        motor.run(port, speed * 10)
                    else:
                        motor.stop(port)
                    running[index] = speed
                except (OSError, ValueError):
                    pass

        if last_report is None or time.ticks_diff(now, last_report) >= 200:
            last_report = now
            try:
                angles = hub.motion_sensor.tilt_angles()
                orientation = [angles[index] / 10 for index in range(3)]
            except (AttributeError, OSError, TypeError, IndexError, RuntimeError):
                orientation = [0, 0, 0]
            values = [battery_percent()] + orientation
            for port in ports:
                values.extend((
                    read_sensor(motor.relative_position, port, 0),
                    read_sensor(color_sensor.color, port, -1),
                    read_sensor(distance_sensor.distance, port, -1),
                    read_sensor(force_sensor.force, port, 0),
                    int(read_sensor(force_sensor.is_pressed, port, False))
                ))
            print('@@FSP1:' + ','.join(str(value) for value in values))
        time.sleep_ms(20)
finally:
    for index, port in enumerate(ports):
        if running[index]:
            try:
                motor.stop(port)
            except (OSError, ValueError):
                pass
`;

function decodeReadings(line) {
    const columns = line.slice(reportPrefix.length).split(',');
    if (columns.length !== 34 || columns.some(column => !column || !Number.isFinite(Number(column)))) return null;
    const [battery, yaw, pitch, roll, ...ports] = columns.map(Number);
    const readings = {angles: {yaw, pitch, roll}, motors: [], colors: [], distances: [], forces: []};
    if (battery >= 0 && battery <= 100) readings.battery = battery;
    for (let index = 0; index < ports.length; index += 5) {
        const [motor, color, distance, force, pressed] = ports.slice(index, index + 5);
        readings.motors.push(motor);
        readings.colors.push(primeColorName(color));
        readings.distances.push(distance);
        readings.forces.push({value: force, pressed: pressed === 1});
    }
    return readings;
}

export class SpikePrimePythonConsole {
    constructor(write, onReadings) {
        this.write = write;
        this.onReadings = onReadings;
        this.resetInput();
    }

    resetInput() {
        // Discard partial lines after a recoverable serial error.
        this.decoder = new TextDecoder();
        this.line = '';
        this.output = '';
    }

    receive(bytes) {
        const text = this.decoder.decode(bytes, {stream: true});
        this.output = (this.output + text).slice(-4096);
        this.line += text;
        let newline;
        while ((newline = this.line.indexOf('\n')) >= 0) {
            const line = this.line.slice(0, newline).trim();
            this.line = this.line.slice(newline + 1);
            // Raw REPL can prefix the first line with OK.
            const start = line.indexOf(reportPrefix);
            if (start < 0) continue;
            const readings = decodeReadings(line.slice(start));
            if (readings) {
                this.onReadings(readings);
                this.finishStartup?.(true);
            }
        }
        if (this.line.length > 4096) this.line = '';
        if (/raw REPL[^\r\n]*[\r\n]+>/i.test(this.output)) this.finishPrompt?.(true);
        const failure = this.output.match(/(?:ImportError|AttributeError|NameError|SyntaxError|TypeError|ValueError|RuntimeError|OSError|MemoryError):[^\r\n\x04]*/g)?.at(-1);
        if (failure) {
            this.hubError = failure;
            this.finishStartup?.(false);
        }
    }

    async send(text) {
        if (this.cancelled || !await this.write(encoder.encode(text))) {
            throw new Error('SPIKE Prime USB console closed during setup.');
        }
    }

    async waitFor(promise, milliseconds) {
        let timer;
        try {
            return await Promise.race([promise, new Promise(resolve => {
                timer = setTimeout(() => resolve(false), milliseconds);
            })]);
        } finally {
            clearTimeout(timer);
        }
    }

    async start() {
        this.started = true;
        try {
            let raw = false;
            for (let attempt = 0; attempt < 2 && !raw; attempt++) {
                if (attempt) await this.send('\x02');
                for (const interrupt of ['\x03', '\x03']) {
                    await this.send(interrupt);
                    await pause(100);
                }
                this.resetInput();
                const prompt = new Promise(resolve => { this.finishPrompt = resolve; });
                await this.send('\x01');
                raw = await this.waitFor(prompt, 2000);
                this.finishPrompt = null;
            }
            if (!raw) throw new Error('SPIKE Prime USB opened, but the hub did not enter its Python console. Close CodeBuilder and the LEGO SPIKE app and try again.');

            this.resetInput();
            this.hubError = '';
            const received = new Promise(resolve => { this.finishStartup = resolve; });
            // Pace raw REPL input so the hub can consume it without overflowing its serial buffer.
            for (let offset = 0; offset < program.length; offset += 64) {
                await this.send(program.slice(offset, offset + 64));
                await pause(12);
            }
            await this.send('\x04');
            if (!await this.waitFor(received, 5000)) {
                const suffix = this.hubError ? ' ' + this.hubError :
                    ' The hub opened its Python console but did not send sensor data.';
                throw new Error('SPIKE Prime USB program did not start.' + suffix);
            }
        } finally {
            this.finishPrompt = null;
            this.finishStartup = null;
        }
    }

    sendMotors(speeds) {
        return this.write(encoder.encode('M,' + Array.from(speeds).join(',') + '\n'));
    }

    sendLight(command) {
        return this.write(encoder.encode('L,' + command + '\n'));
    }

    async stop() {
        if (this.started) await this.write(Uint8Array.of(3, 2)); // Interrupt the temporary program and exit raw REPL.
    }

    cancel() {
        this.cancelled = true;
        this.finishPrompt?.(false);
        this.finishStartup?.(false);
    }
}
