import assert from 'node:assert/strict';
import test from 'node:test';
import {estimatePitch, nearestNote} from '../extensions/sound-pitch.js';

function sample(frequency, rate, harmonics = [0.2]) {
    return Float32Array.from({length: 4096}, (_, i) =>
        harmonics.reduce((sum, amplitude, harmonic) =>
            sum + amplitude * Math.sin(2 * Math.PI * frequency * (harmonic + 1) * i / rate), 0));
}

test('estimates the fundamental and gives note and octave at common microphone sample rates', () => {
    for (const rate of [44100, 48000]) {
        for (const [frequency, note] of [[55, 'A1'], [130.81, 'C3'], [440, 'A4'], [466.16, 'A♯4'], [1046.5, 'C6']]) {
            const actual = estimatePitch(sample(frequency, rate), rate);
            assert(Math.abs(actual - frequency) < 1.5, `expected ${frequency} Hz, got ${actual}`);
            assert.equal(nearestNote(actual), note);
        }
        const richTone = estimatePitch(sample(220, rate, [0.08, 0.28, 0.12]), rate);
        assert.equal(nearestNote(richTone), 'A3');
    }
});

test('silence, steady offsets and unpitched noise have no note', () => {
    let seed = 42;
    const noise = Float32Array.from({length: 4096}, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 0xffffffff - 0.5;
    });
    for (const samples of [new Float32Array(4096), new Float32Array(4096).fill(0.4), noise]) {
        const frequency = estimatePitch(samples, 48000);
        assert.equal(frequency, 0);
        assert.equal(nearestNote(frequency), '');
    }
});
