const minFrequency = 55;
const maxFrequency = 2000;
const noteNames = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

// YIN's normalized difference finds the fundamental in a single sustained tone.
export function estimatePitch(samples, sampleRate) {
    const stride = Math.max(2, Math.floor(sampleRate / 22050));
    const rate = sampleRate / stride;
    const filtered = new Float32Array(Math.floor(samples.length / stride));
    let energy = 0;
    let mean = 0;
    for (let index = 0; index < filtered.length; index++) {
        let sum = 0;
        for (let offset = 0; offset < stride; offset++) sum += samples[index * stride + offset];
        const sample = sum / stride;
        filtered[index] = sample;
        mean += sample;
        energy += sample * sample;
    }
    mean /= filtered.length;
    if (energy / filtered.length - mean * mean < 0.003 ** 2) return 0;

    const first = Math.max(2, Math.floor(rate / maxFrequency));
    const last = Math.ceil(rate / minFrequency);
    const windowSize = Math.min(1024, filtered.length - last - 2);
    if (windowSize < last) return 0;

    const difference = new Float32Array(last + 2);
    difference[0] = 1;
    let runningSum = 0;
    for (let lag = 1; lag < difference.length; lag++) {
        let squared = 0;
        for (let index = 0; index < windowSize; index++) {
            const delta = filtered[index] - filtered[index + lag];
            squared += delta * delta;
        }
        runningSum += squared;
        difference[lag] = runningSum ? squared * lag / runningSum : 1;
        if (lag > first && difference[lag - 1] < 0.15 && difference[lag] >= difference[lag - 1]) {
            const period = lag - 1;
            const before = difference[period - 1];
            const center = difference[period];
            const after = difference[lag];
            const curvature = before + after - 2 * center;
            const precisePeriod = period + (curvature ? (before - after) / (2 * curvature) : 0);
            const frequency = rate / precisePeriod;
            return frequency >= minFrequency - 0.5 && frequency <= maxFrequency + 1 ? frequency : 0;
        }
    }
    return 0;
}

export function nearestNote(frequency) {
    if (!Number.isFinite(frequency) || frequency <= 0) return '';
    const midi = Math.round(69 + 12 * Math.log2(frequency / 440));
    return noteNames[(midi % 12 + 12) % 12] + (Math.floor(midi / 12) - 1);
}

export function createSoundPitchReader(runtime) {
    let lastSample = -Infinity;
    let frequency = 0;
    return () => {
        const now = performance.now();
        if (now - lastSample >= 70) {
            lastSample = now;
            const frame = runtime.audioEngine?.getMicrophoneFrame?.();
            frequency = frame ? estimatePitch(frame.samples, frame.sampleRate) : 0;
        }
        return frequency;
    };
}
