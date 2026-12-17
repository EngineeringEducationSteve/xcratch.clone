// SPIKE 3 MicroPython console startup follows BrickBending's USB controller:
// https://github.com/EngineeringEducationSteve/brickbending/blob/f3cfcb1d6fd08fc356a79a37efc74ecab2a42cb8/spike_controller.html
import {primeColorName} from './spikeprime-protocol.js';

const reportPrefix = '@@FSP1:';
const encoder = new TextEncoder();
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

const program = `import sys, select, time, hub, motor, color_sensor, distance_sensor, force_sensor
ports = (hub.port.A, hub.port.B, hub.port.C, hub.port.D, hub.port.E, hub.port.F)

def read_sensor(function, port, fallback):
    try:
        return function(port)
    except (OSError, ValueError, TypeError):
        return fallback

def battery_percent():
    try:
        return hub.battery.capacity_left()
    except (AttributeError, OSError, TypeError):
        return -1

speeds = [0] * 6
running = [0] * 6
command = ''
discard = False
last_command = time.ticks_ms()
last_report = time.ticks_add(last_command, -200)

try:
    while True:
        for _ in range(48):
            if sys.stdin not in select.select([sys.stdin], [], [], 0)[0]:
                break
            character = sys.stdin.read(1)
            if not character:
                break
            if character == '\\n':
                if not discard and command.startswith('M,'):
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

        if time.ticks_diff(now, last_report) >= 200:
            last_report = now
            angles = hub.motion_sensor.tilt_angles()
            values = [battery_percent()] + [angle / 10 for angle in angles]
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
    if (columns.length !== 34 || columns.some(column => !/^-?\d+(\.\d+)?$/.test(column))) return null;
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
    }

    receive(bytes) {
        this.line += this.decoder.decode(bytes, {stream: true});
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
        if (this.line.length > 2048) this.line = '';
    }

    async start() {
        const received = new Promise(resolve => { this.finishStartup = resolve; });
        this.started = true;
        try {
            for (const command of ['\x03', '\x03', '\x01', program, '\x04']) {
                if (this.cancelled || !await this.write(encoder.encode(command))) {
                    throw new Error('SPIKE Prime USB console closed during setup.');
                }
                if (command !== '\x04') await pause(100);
            }
            let timeout;
            try {
                if (!await Promise.race([received, new Promise(resolve => {
                    timeout = setTimeout(() => resolve(false), 5000);
                })])) {
                    throw new Error('No sensor reply from the SPIKE Prime USB console. Check that the hub uses SPIKE 3 firmware.');
                }
            } finally {
                clearTimeout(timeout);
            }
        } finally {
            this.finishStartup = null;
        }
    }

    sendMotors(speeds) {
        return this.write(encoder.encode('M,' + Array.from(speeds).join(',') + '\n'));
    }

    async stop() {
        if (this.started) await this.write(Uint8Array.of(3, 2)); // Interrupt the temporary program and exit raw REPL.
    }

    cancel() {
        this.cancelled = true;
        this.finishStartup?.(false);
    }
}
