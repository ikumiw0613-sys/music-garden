import { VOICES } from "./engine.mjs";

export function createInstrumentAudio(context, {maxLayers=65}={}) {
  const master = context.createGain();
  master.gain.value = 0;
  const guard = context.createDynamicsCompressor();
  guard.threshold.value = -18;
  guard.ratio.value = 4;
  guard.attack.value = 0.004;
  guard.release.value = 0.16;
  master.connect(guard);
  const analyser = context.createAnalyser();
  analyser.fftSize = 256;
  const meterSamples = new Float32Array(analyser.fftSize);
  guard.connect(analyser);
  analyser.connect(context.destination);
  const samples = context.createBuffer(1, Math.floor(context.sampleRate * .4), context.sampleRate);
  const bytes = samples.getChannelData(0);
  let rand = 17;
  for (let i = 0; i < bytes.length; i++) {
    rand = (rand * 16807) % 2147483647;
    bytes[i] = rand / 1073741823.5 - 1;
  }
  const active = new Set();
  const floor = .0001;
  const layers = {
    soil: [{ type: "sine", start: 134, end: 46, sweep: .10, attack: .006, duration: .30, level: .46 },
           { type: "triangle", start: 84, end: 51, sweep: .07, duration: .105, level: .09 }],
    leaf: [{ type: "noise", filter: "highpass", start: 5400, q: .75, attack: .003, duration: .087, level: .15 },
           { type: "noise", filter: "bandpass", start: 9300, q: 1, delay: .030, duration: .076, level: .09 }],
    seed: [{ type: "triangle", start: 392, duration: .18, level: .20 },
           { type: "sine", start: 1062, duration: .08, level: .055 },
           { type: "sine", start: 1568, duration: .043, level: .023 }],
    rain: [{ type: "sine", start: 659.25, attack: .009, duration: .47, level: .19 },
           { type: "sine", start: 1530, duration: .21, level: .072 },
           { type: "sine", start: 2321, attack: .004, duration: .115, level: .025 }],
    water:[{ type: "triangle", start: 130.81, attack: .009, duration: .31, level: .25 },
           { type: "sine", start: 261.63, duration: .20, level: .055 },
           { type: "noise", filter: "lowpass", start: 750, duration: .061, level: .041 }],
    wind: [{ type: "sine", start: 523.25, attack: .055, duration: .53, level: .125 },
           { type: "sine", start: 781, attack: .084, duration: .57, level: .086 },
           { type: "noise", filter: "bandpass", start: 2130, q: 1.1, attack: .070, duration: .46, level: .055 }],
  };

  function cut(note, now){
    if (!active.has(note)) return;
    const { source, envelope, at, filter } = note;
    active.delete(note);
    if (at > now) {
      // Disconnect pending notes before their scheduled start.
      source.disconnect();
      filter?.disconnect();
      envelope.disconnect();
      try { source.stop(now); } catch { /* already ended */ }
      return;
    }
    try {
      if (typeof envelope.gain.cancelAndHoldAtTime === "function") envelope.gain.cancelAndHoldAtTime(now);
      else {
        const value = envelope.gain.value;
        envelope.gain.cancelScheduledValues(now);
        envelope.gain.setValueAtTime(Math.max(floor, value), now);
      }
      envelope.gain.exponentialRampToValueAtTime(floor,now + .018);
      source.stop(now + .022);
    } catch {
      try { source.disconnect(); } catch { /* already disconnected */ }
    }
  }

  function hit(voiceIndex, when, group = "live"){
    const voice = VOICES[voiceIndex];
    if (!voice || !Number.isFinite(when)) return false;
    const time = Math.max(when, context.currentTime);
    for (const layer of layers[voice.id]) {
      if (active.size >= maxLayers) cut(active.values().next().value, context.currentTime);
      const at = time + (layer.delay ?? 0);
      const end = at + layer.duration;
      const node = layer.type === "noise" ? context.createBufferSource() : context.createOscillator();
      const gain = context.createGain();
      let filter;
      if (layer.type === "noise") {
        node.buffer = samples;
        filter = context.createBiquadFilter();
        filter.type = layer.filter;
        filter.frequency.value = layer.start;
        filter.Q.value = layer.q ?? 0.6;
        node.connect(filter);
        filter.connect(gain);
      } else {
        node.type = layer.type;
        node.frequency.setValueAtTime(layer.start, at);
        if (layer.end) node.frequency.exponentialRampToValueAtTime(layer.end, at + layer.sweep);
        node.connect(gain);
      }
      gain.gain.setValueAtTime(floor,at);
      gain.gain.exponentialRampToValueAtTime(layer.level,at + (layer.attack ?? .007));
      gain.gain.exponentialRampToValueAtTime(floor,end);
      gain.connect(master);
      const note = { source: node, envelope: gain, filter, at, group };
      active.add(note);
      node.onended = () => {
        active.delete(note);
        node.disconnect();
        filter?.disconnect();
        gain.disconnect();
      };
      // A long wind bed uses only the first .4 s of the generated noise plus long tones.
      node.start(at);
      node.stop(end + .008);
    }
    return true;
  }

  function volume(value, muted = false) {
    const amount = Number.isFinite(value) ? Math.min(100, Math.max(0,value)) / 100 : 0;
    const target = muted ? 0 : .82 * amount ** 1.4;
    const now = context.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setTargetAtTime(target, now, .012);
  }
  function stop(group){
    for (const note of [...active]) if (!group || note.group === group) cut(note, context.currentTime);
  }
  function signal(){
    analyser.getFloatTimeDomainData(meterSamples);
    let energy = 0;
    for (const sample of meterSamples) energy += sample * sample;
    return Math.sqrt(energy / meterSamples.length);
  }
  return { hit, volume, stop, signal };
}
