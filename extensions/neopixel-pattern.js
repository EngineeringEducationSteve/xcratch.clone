export const sizes = new Map([
    ['5x5', [5, 5]], ['8x1', [8, 1]], ['8x4', [8, 4]], ['8x8', [8, 8]], ['13x9', [13, 9]]
]);

export const defaultSize = '5x5';

export function encodePattern(size, pixels) {
    return size + ':' + Array.from(pixels, value => value.toString(16).padStart(2, '0')).join('');
}

export const defaultPattern = encodePattern(defaultSize, new Uint8Array(5 * 5 * 3));

export function decodePattern(value) {
    if (typeof value !== 'string') return null;
    const separator = value.indexOf(':');
    if (separator < 0) return null;
    const size = value.slice(0, separator);
    const dimensions = sizes.get(size);
    if (!dimensions) return null;
    const [width, height] = dimensions;
    const hex = value.slice(separator + 1);
    if (hex.length !== width * height * 6 || /[^0-9a-f]/i.test(hex)) return null;
    const pixels = Uint8Array.from(hex.match(/../g), byte => Number.parseInt(byte, 16));
    return {size, width, height, pixels};
}
