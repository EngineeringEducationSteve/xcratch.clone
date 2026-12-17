// LEGO SPIKE Prime framing and device notifications:
// https://github.com/LEGO/spike-prime-docs
const blockLength = 84;
const packetLimit = 8192;

export function encodePrimeMessage(data, {priority = false} = {}) {
    const frame = [255];
    let codeIndex = 0;
    let count = 0;
    for (const byte of data) {
        if (byte <= 2) {
            frame[codeIndex] = 3 + count + byte * blockLength;
        } else {
            frame.push(byte);
            count++;
            if (count < blockLength) continue;
        }
        codeIndex = frame.length;
        frame.push(255);
        count = 0;
    }
    frame[codeIndex] = 3 + count;
    return Uint8Array.of(...(priority ? [1] : []), ...frame.map(byte => byte ^ 3), 2);
}

function decode(frame) {
    const output = [];
    for (let i = 0; i < frame.length;) {
        const code = frame[i++] ^ 3;
        if (code < 3) return null;
        const count = code === 255 ? blockLength : (code - 3) % blockLength;
        if (i + count > frame.length) return null;
        for (let end = i + count; i < end; i++) output.push(frame[i] ^ 3);
        if (code !== 255 && i < frame.length) output.push(Math.floor((code - 3) / blockLength));
    }
    return Uint8Array.from(output);
}

export class PrimeMessageStream {
    low = [];
    high = null;

    push(bytes, receive) {
        for (const byte of bytes) {
            if (byte === 1) {
                if (this.high) this.low = [];
                this.high = [];
            } else if (byte === 2) {
                const frame = this.high ?? this.low;
                if (this.high) this.high = null;
                else this.low = [];
                const message = frame.length > 0 && frame.length <= packetLimit && decode(frame);
                if (message?.length) receive(message);
            } else {
                const frame = this.high ?? this.low;
                if (frame.length <= packetLimit) frame.push(byte);
            }
        }
    }
}

const recordLengths = new Map([[0, 2], [1, 21], [2, 26], [10, 12], [11, 4], [12, 9], [13, 4], [14, 11]]);
const colors = ['black', 'magenta', 'purple', 'blue', 'azure', 'turquoise',
    'green', 'yellow', 'orange', 'red', 'white'];

export function primeColorName(color) {
    return colors[color] ?? 'none';
}

export function decodePrimeTelemetry(data) {
    if (data.byteLength < 3) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (3 + view.getUint16(1, true) !== data.length) return null;
    const readings = {motors: {}, forces: {}, colors: {}, distances: {}};
    for (let offset = 3; offset < data.length;) {
        const type = data[offset];
        const length = recordLengths.get(type);
        if (!length || offset + length > data.length) break;
        const port = data[offset + 1];
        if (type === 0) readings.battery = port;
        if (type === 1) {
            readings.angles = {
                yaw: view.getInt16(offset + 3, true),
                pitch: view.getInt16(offset + 5, true),
                roll: view.getInt16(offset + 7, true)
            };
        }
        if (port < 6) {
            if (type === 10) readings.motors[port] = view.getInt32(offset + 8, true);
            if (type === 11) readings.forces[port] = {value: data[offset + 2], pressed: data[offset + 3] === 1};
            if (type === 12) readings.colors[port] = primeColorName(data[offset + 2]);
            if (type === 13) readings.distances[port] = view.getInt16(offset + 2, true);
        }
        offset += length;
    }
    return readings;
}
