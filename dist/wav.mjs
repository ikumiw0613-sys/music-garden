import { createInstrumentAudio } from "./audio.mjs";
import { VOICES, STEP_COUNT, normalizeState, stepSeconds } from "./engine.mjs";

const SAMPLE_RATE = 44100;
const EXPORT_VOLUME = 74;
const HEADROOM = .92;

function loopFrames(bpm, sampleRate = SAMPLE_RATE) {
  return Math.round(stepSeconds(bpm) * STEP_COUNT * sampleRate);
}

function encodeMonoWav(samples, sampleRate = SAMPLE_RATE) {
  if (!(samples instanceof Float32Array) || !samples.length || !Number.isInteger(sampleRate) ||
      sampleRate < 8000 || sampleRate > 192000 || samples.length > 0x7fffffed)
    throw new RangeError("Invalid WAV samples or sample rate");

  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const ascii = (offset, text) => {
    for (let i=0;i<text.length;i++) view.setUint8(offset+i,text.charCodeAt(i));
  };
  ascii(0,"RIFF");view.setUint32(4,buffer.byteLength-8,true);
  ascii(8,"WAVE");ascii(12,"fmt ");
  view.setUint32(16,16,true);   // format chunk length
  view.setUint16(20,1,true);    // integer PCM
  view.setUint16(22,1,true);    // mono
  view.setUint32(24,sampleRate,true);
  view.setUint32(28,sampleRate*2,true);
  view.setUint16(32,2,true);    // two bytes per sample
  view.setUint16(34,16,true);
  ascii(36,"data");view.setUint32(40,samples.length*2,true);

  let peak = 0;
  for (const sample of samples) {
    if (Number.isFinite(sample)) peak = Math.max(peak,Math.abs(sample));
  }
  const gain = peak > HEADROOM ? HEADROOM/peak : 1;
  for (let i=0;i<samples.length;i++) {
    const sample = Number.isFinite(samples[i]) ? samples[i]*gain : 0;
    view.setInt16(44+i*2,Math.round(sample*(sample < 0 ? 32768 : 32767)),true);
  }
  return buffer;
}

function extractLoopSamples(samples, frames, fadeFrames = Math.round(SAMPLE_RATE * .005)) {
  if (!(samples instanceof Float32Array) || !Number.isInteger(frames) ||
      frames < 1 || samples.length < frames * 2) throw new RangeError("Incomplete audio bars");
  const loop = samples.slice(frames, frames * 2);
  const length = Math.max(0, Math.min(frames, Math.floor(fadeFrames)));
  for (let i=0;i<length;i++) {
    const offset=frames-length+i;
    const t=(i+1)/length;
    const weight=t*t*(3-2*t);
    // Blend the last 5 ms into the actual samples immediately before the
    // exported first sample. This prevents render-quantum drift at the seam.
    loop[offset] += weight*(samples[offset]-loop[offset]);
  }
  return loop;
}

async function renderLoopWav(Offline, snapshot) {
  const {bpm, pattern}=normalizeState(snapshot);
  if (typeof Offline!=="function") throw new Error("Offline audio is unavailable");
  if (!pattern.some(row=>row.some(Boolean))) throw new Error("The loop is empty");
  const frames = loopFrames(bpm);
  const offline = new Offline(1, frames * 3, SAMPLE_RATE);
  // Live playback limits queued layers, but the export has to schedule all
  // repetitions before rendering. This context has at most 3 × 16 × 6 notes.
  const synth = createInstrumentAudio(offline,{maxLayers:Infinity});
  synth.volume(EXPORT_VOLUME);
  for (let bar=0;bar<3;bar++) {
    for (let step=0;step<STEP_COUNT;step++) {
      // Each bar is an integer number of frames, so successive bars align
      // exactly at the same sample when cropped.
      const at=(bar*frames+step*frames/STEP_COUNT)/SAMPLE_RATE;
      for (let row=0;row<VOICES.length;row++) {
        if (pattern[row][step]) synth.hit(row,at,"loop");
      }
    }
    // Let live rendering and feedback run between offline graph setup batches.
    if (bar<2) await new Promise((resolve)=>setTimeout(resolve,0));
  }
  const result = await offline.startRendering();
  // The middle bar already contains the previous bar's ringing notes. Trim
  // to one bar without detaching those natural overlaps or adding silence.
  const samples = extractLoopSamples(result.getChannelData(0),frames);
  return encodeMonoWav(samples);
}

export { SAMPLE_RATE, loopFrames, encodeMonoWav, extractLoopSamples, renderLoopWav };
