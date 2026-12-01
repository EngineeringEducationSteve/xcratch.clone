import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import test from 'node:test';

test('the Music extension ships MP3 bytes for every drum and instrument sample', () => {
    const chunks = new URL('../editor/chunks/', import.meta.url);
    const bundle = readdirSync(chunks).find(name => name.startsWith('vendors-node_modules_microbit') && name.endsWith('.js'));
    assert(bundle, 'Scratch VM bundle');
    const source = readFileSync(new URL(bundle, chunks), 'utf8');
    const samples = [...source.matchAll(/\/\*\*\*\/ ".*?scratch3_music\/assets\/([^"]+\.mp3)":([\s\S]*?)\/\*\*\*\/ \}\),/g)];
    assert.equal(samples.length, 61);
    for (const [, path, module] of samples) {
        assert.match(module, /\(module, [^,]+, __webpack_require__\)/, `${path} must receive the webpack loader`);
        const exportBytes = module.match(/module\.exports = new Uint8Array\(__webpack_require__\("[^"]+\/to-array-buffer\.js"\)\("([A-Za-z0-9+/=]+)"\)\);/);
        assert(exportBytes, `${path} must export bytes for the Scratch audio decoder`);
        const bytes = Buffer.from(exportBytes[1], 'base64');
        const mp3Header = bytes.subarray(0, 3).toString('ascii') === 'ID3' ||
            (bytes[0] === 255 && (bytes[1] & 224) === 224);
        assert(mp3Header && bytes.length > 100, `${path} must contain an MP3 sample`);
    }
});
