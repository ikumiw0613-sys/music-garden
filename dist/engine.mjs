const STEP_COUNT = 16;
const DEFAULT_STATE = { preset: "morning", bpm: 88, volume: 62, muted: false };

const VOICES = Object.freeze([
  { id: "soil", name: "土", label: "やわらかなキック", key: "q", shape: "soil" },
  { id: "leaf", name: "葉", label: "細かなシェイカー", key: "w", shape: "leaf" },
  { id: "seed", name: "実", label: "木のマレット", key: "e", shape: "seed" },
  { id: "rain", name: "雨", label: "しずくのベル", key: "a", shape: "rain" },
  { id: "water", name: "水", label: "弾く低い弦", key: "s", shape: "water" },
  { id: "wind", name: "風", label: "息の長いチャイム", key: "d", shape: "wind" },
]);
const PRESETS = Object.freeze({
  morning: { label: "朝露", bpm: 88, notes: [[0,8],[2,6,10,14],[4,11,12],[0,6,13],[0,10],[7,15]] },
  trees: { label: "木漏れ日", bpm: 108, notes: [[0,7,8],[2,6,9,14],[3,4,11,13],[5,12],[0,4,8,12],[15]] },
  night: { label: "月の池", bpm: 72, notes: [[0],[6,14],[9],[0,5,10,15],[0,12],[4,11]] },
});

function clamp(value, from, to, fallback){
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(to, Math.max(from, Math.round(value))) : fallback;
}
const emptyPattern = () => VOICES.map(() => Array(STEP_COUNT).fill(false));
function presetPattern(id){
  const pattern = emptyPattern();
  (Object.hasOwn(PRESETS,id) ? PRESETS[id] : PRESETS.morning).notes.forEach((row, r) => {
    row.forEach((step) => { pattern[r][step] = true; });
  });
  return pattern;
}

function normalizeState(raw){
  const input = raw && typeof raw === "object" ? raw : {};
  const preset = Object.hasOwn(PRESETS,input.preset) ? input.preset : "morning";
  const rawPattern = input.pattern;
  const pattern = Array.isArray(rawPattern) && rawPattern.length === VOICES.length &&
    rawPattern.every((row) => Array.isArray(row) && row.length === STEP_COUNT)
    ? rawPattern.map((row) => row.map((item) => item === true)) : presetPattern(preset);
  return {
    preset,
    bpm: clamp(input.bpm, 50, 160, PRESETS[preset].bpm),
    volume: clamp(input.volume, 0, 100, DEFAULT_STATE.volume),
    muted: input.muted === true,
    pattern,
  };
}
const stepSeconds = (bpm) => 60 / clamp(bpm,50,160,88) / 4;

class LoopClock {
  begin(now){
    this.next = now + 0.045;
    this.step = 0;
    this.index = 0;
    this.history = [];
  }
  take(now, bpm, scheduleAhead=0.10){
    const notes = [];
    // A sleeping or throttled tab does not queue missed beats on return.
    if (this.next < now) this.next = now + 0.025;
    while(this.next < now + scheduleAhead && notes.length < 5){
      const beat = {at: this.next, step: this.step, index: this.index++};
      notes.push(beat);
      this.history.push(beat);
      if (this.history.length > STEP_COUNT * 2) this.history.shift();
      this.step = (this.step + 1) % STEP_COUNT;
      this.next += stepSeconds(bpm);
    }
    return notes;
  }
  nearest(at) {
    // Consider the next unscheduled beat as well as previous audio-clock beats.
    // There is deliberately no step 16 before the first beat of a new transport.
    if (!Number.isFinite(at) || !this.history) return null;
    let winner = {at: this.next, step: this.step, index: this.index};
    for (let index=this.history.length-1;index>=0;index--) {
      const candidate = this.history[index];
      if (Math.abs(candidate.at - at) < Math.abs(winner.at - at) - 1e-9) winner = candidate;
    }
    return winner;
  }
}

function inputAudioTime(current, timestamp, eventTime, now, timeOrigin) {
  const relative = eventTime > 1e11 ? eventTime - timeOrigin : eventTime;
  const delay = Number.isFinite(relative) && relative > 0 && relative <= now && now - relative < 250
    ? (now - relative) / 1000 : 0;
  const fallback = Math.max(0, current - delay);
  if (!(timestamp?.performanceTime > 0) || !Number.isFinite(timestamp.contextTime)) return fallback;
  const at = timestamp.contextTime + (now - timestamp.performanceTime) / 1000 - delay;
  // Reported timestamps can be uninitialized, stale, or slightly ahead of the render clock.
  return Number.isFinite(at) && at >= Math.max(0, current - .5) && at <= current + .04
    ? Math.min(at, current) : fallback;
}

class OverdubTake {
  constructor() {
    this.notes = new Map();
  }
  get count() { return this.notes.size; }
  add(pattern, voice, step) {
    if (!Number.isInteger(voice) || voice < 0 || voice >= VOICES.length ||
        !Number.isInteger(step) || step < 0 || step >= STEP_COUNT ||
        pattern[voice][step]) return false;
    pattern[voice][step] = true;
    this.notes.set(voice * STEP_COUNT + step, {voice, step});
    return true;
  }
  forget(voice, step) {
    this.notes.delete(voice * STEP_COUNT + step);
  }
  undo(pattern) {
    for (const {voice, step} of this.notes.values()) pattern[voice][step] = false;
  }
}

export { VOICES, PRESETS, STEP_COUNT, DEFAULT_STATE, emptyPattern, presetPattern, normalizeState, stepSeconds, LoopClock, inputAudioTime, OverdubTake };
