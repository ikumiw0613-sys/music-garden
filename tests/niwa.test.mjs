import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { VOICES, PRESETS, STEP_COUNT, LoopClock, stepSeconds, normalizeState, presetPattern, emptyPattern, inputAudioTime, OverdubTake } from "../dist/engine.mjs";

test("the six voices use distinct keys and all pattern presets are playable", () => {
  assert.deepEqual(VOICES.map(v=>v.key), ["q","w","e","a","s","d"]);
  for (const [id,preset] of Object.entries(PRESETS)) {
    assert.ok(preset.bpm >= 50 && preset.bpm <= 160);
    const grid=presetPattern(id);
    assert.equal(grid.length,6);
    assert.equal(grid.flat().length,96);
    assert.ok(grid.flat().some(Boolean));
    assert.deepEqual(grid.map(row=>row.filter(Boolean).length), preset.notes.map(row=>row.length));
  }
  const clean=emptyPattern();
  clean[0][0]=true;
  assert.equal(clean[1][0],false);
});

test("local-state decoding clamps settings and rejects non-booleans or bad dimensions", () => {
 const full=emptyPattern();
 full[0][0]="true";
 full[0][1]=true;
 const state=normalizeState({bpm:300,volume:-7,muted:1,pattern:full});
 assert.equal(state.bpm,160);
 assert.equal(state.volume,0);
 assert.equal(state.muted,false);
 assert.equal(state.pattern[0][0],false);
 assert.equal(state.pattern[0][1],true);
 assert.deepEqual(normalizeState({preset:"__proto__",pattern:[]}).pattern,presetPattern("morning"));
});

test("clock follows BPM sample time, loops exactly every 16 steps, and never duplicates a scheduled beat", () => {
 const clock=new LoopClock();clock.begin(0);
 const hits=[];
 for(let scan=0;scan<12;scan+=.025) hits.push(...clock.take(scan,120));
 assert.ok(hits.length>=STEP_COUNT*3);
 const interval=stepSeconds(120);
 for(let j=1;j<hits.length;j++){
   assert.equal(hits[j].step,j%16);
   assert.ok(Math.abs(hits[j].at-hits[j-1].at-interval)<1e-7);
 }
});

test("even a short scheduling delay never squeezes the next two notes together", () => {
  const clock = new LoopClock();
  clock.begin(0);
  const late = clock.take(.110,160);
  assert.equal(late.length,1);
  assert.ok(late[0].at>.110);
  const next = clock.take(late[0].at+.070,160);
  assert.equal(next.length,1);
  assert.ok(Math.abs(next[0].at-late[0].at-stepSeconds(160))<1e-9);
});

test("changing BPM only affects newly scheduled steps; returning from sleep never plays a backlog", () => {
 const clock=new LoopClock();clock.begin(5);
 const first=clock.take(5,60);
 const at=first[0].at+.25;
 const second=clock.take(at-.01,150);
 assert.equal(second[0].step,1);
 assert.equal(second[0].at,at);
 const asleep=clock.take(43,85);
 assert.equal(asleep.length,1);
 assert.ok(asleep[0].at>=43);
 assert.equal(clock.take(43,85).length,0);
});

test("static source has no remote font, audio sample, application endpoint or autoplay",()=>{
 const html=readFileSync(new URL("../dist/index.html",import.meta.url),"utf8");
 assert.doesNotMatch(html, /(?:src|href)="https?:\/\//);
 assert.doesNotMatch(html, /\bautoplay\b/);
 const app=readFileSync(new URL("../dist/app.mjs",import.meta.url),"utf8");
 assert.doesNotMatch(app,/fetch\(|XMLHttpRequest|WebSocket/);
});

test("overdub quantizes against the audio clock, including the first step and bar wrap", () => {
  const bpm=120, duration=stepSeconds(bpm), first=.045;
  const clock=new LoopClock();
  assert.equal(clock.nearest(0),null);
  clock.begin(0);
  assert.equal(clock.nearest(-.1).step,0);
  assert.equal(clock.nearest(first+.01).step,0);
  for(let scan=0;scan<first+14.8*duration;scan+=.025) clock.take(scan,bpm);
  const step16=first+15*duration;
  const middle=step16+duration/2;
  assert.equal(clock.nearest(middle-.001).step,15);
  const wrapped=clock.nearest(middle+.001);
  assert.equal(wrapped.step,0);
  assert.equal(wrapped.index,16);
  assert.equal(clock.nearest(middle).index,16,"ties go to the next beat");
  for(let scan=first+14.8*duration;scan<first+16.3*duration;scan+=.025) clock.take(scan,bpm);
  assert.equal(clock.nearest(middle-.001).step,15,"scheduled history still identifies the preceding bar");
  assert.equal(clock.nearest(middle).index,16);
});

test("quantization retains actual beat timestamps after a tempo change and late scheduling", () => {
  const clock=new LoopClock();
  clock.begin(0);
  const a=clock.take(0,60)[0];
  const b=clock.take(a.at+.22,120)[0];
  assert.equal(b.index,1);
  assert.equal(clock.nearest((a.at+b.at)/2-.01).step,0);
  assert.equal(clock.nearest((a.at+b.at)/2+.01).step,1);
  const rescued=clock.take(5,120)[0];
  assert.equal(rescued.index,2);
  assert.equal(clock.nearest(rescued.at).index,2);
  assert.equal(clock.nearest(rescued.at+.10).index,3);
});

test("recorded pad input uses the output clock, with safe old-browser and stale-timestamp fallbacks", () => {
  assert.ok(Math.abs(inputAudioTime(3,{contextTime:2.95,performanceTime:5000},5010,5020,0)-2.96)<1e-9);
  assert.ok(Math.abs(inputAudioTime(3,undefined,5010,5020,0)-2.99)<1e-9);
  assert.ok(Math.abs(inputAudioTime(3,{contextTime:1,performanceTime:5000},5010,5020,0)-2.99)<1e-9);
  assert.ok(Math.abs(inputAudioTime(3,{contextTime:2.95,performanceTime:5000},1760000005010,5020,1760000000000)-2.96)<1e-9);
  assert.equal(inputAudioTime(0,{contextTime:0,performanceTime:0},undefined,5,0),0);
});

test("one recording undo removes only new notes and never removes manually edited steps", () => {
  const pattern=emptyPattern(), take=new OverdubTake();
  pattern[0][2]=true;
  assert.equal(take.add(pattern,0,2),false,"preexisting note should survive an undo");
  assert.equal(take.add(pattern,-1,0),false);
  assert.equal(take.add(pattern,0,16),false);
  assert.equal(take.add(pattern,1,7),true);
  assert.equal(take.add(pattern,1,7),false,"repeated hit isn't counted twice");
  assert.equal(take.add(pattern,2,8),true);
  assert.equal(take.count,2);
  take.forget(1,7);
  pattern[1][7]=false;pattern[1][7]=true;
  pattern[3][0]=true;
  take.undo(pattern);
  assert.deepEqual(pattern.map((row)=>row.filter(Boolean).length),[1,1,0,1,0,0]);
});

test("WAV writes canonical little-endian mono 16-bit PCM with bounded headroom", async ()=>{
  const { encodeMonoWav } = await import("../dist/wav.mjs");
  const wav=encodeMonoWav(new Float32Array([-.25,0,.25,1.25,-1.25,NaN,Infinity]));
  const v=new DataView(wav);
  const ascii=(offset,size)=>String.fromCharCode(...new Uint8Array(wav,offset,size));
  assert.equal(ascii(0,4),"RIFF");
  assert.equal(v.getUint32(4,true),wav.byteLength-8);
  assert.equal(ascii(8,8),"WAVEfmt ");
  assert.equal(v.getUint32(16,true),16);
  assert.equal(v.getUint16(20,true),1);
  assert.equal(v.getUint16(22,true),1);
  assert.equal(v.getUint32(24,true),44100);
  assert.equal(v.getUint32(28,true),88200);
  assert.equal(v.getUint16(32,true),2);
  assert.equal(v.getUint16(34,true),16);
  assert.equal(ascii(36,4),"data");
  assert.equal(v.getUint32(40,true),14);
  const pcm=(i)=>v.getInt16(44+2*i,true);
  assert.ok(pcm(0)<-1000);
  assert.equal(pcm(1),0);
  assert.ok(pcm(2)>1000);
  assert.equal(pcm(3),30146);
  assert.equal(pcm(4),-30147);
  assert.equal(pcm(5),0);
  assert.equal(pcm(6),0);
  assert.throws(()=>encodeMonoWav(new Float32Array()),RangeError);
  assert.throws(()=>encodeMonoWav(new Float32Array(2),123),RangeError);
});

test("WAV bar lengths quantize to one 16-step bar across the supported tempo range", async ()=>{
  const { loopFrames, SAMPLE_RATE } = await import("../dist/wav.mjs");
  assert.equal(loopFrames(120),88200);
  assert.equal(loopFrames(50),211680);
  assert.equal(loopFrames(160),66150);
  for (let bpm=50;bpm<=160;bpm++) {
    assert.ok(Math.abs(loopFrames(bpm)/SAMPLE_RATE - STEP_COUNT*stepSeconds(bpm))<=.5/SAMPLE_RATE+1e-10);
  }
});

test("WAV rendering rejects unsupported browsers and empty loops without allocating a context", async ()=>{
  const { renderLoopWav } = await import("../dist/wav.mjs");
  let constructed=false;
  const guarded = function() {constructed=true;return {};};
  await assert.rejects(renderLoopWav(guarded,{pattern:emptyPattern()}),/empty/);
  await assert.rejects(renderLoopWav(undefined,{pattern:presetPattern("morning")}),/unavailable/);
  assert.equal(constructed,false);
});

test("loop extraction preserves the first attack and smooths the last samples into a natural boundary", async ()=>{
  const {extractLoopSamples}=await import("../dist/wav.mjs");
  const source=new Float32Array([.7,.3,-.2,-.31,-.4,-.48,-.55,-.6,-.61,-.2,.1,.2,.25,.4,.5,.6,0,0,0,0,0,0,0,0]);
  const target=extractLoopSamples(source,8,3);
  assert.equal(target.length,8);
  assert.deepEqual(target.slice(0,5),source.slice(8,13));
  assert.equal(target[7],source[7],"the final sample naturally precedes the first rendered sample");
  assert.ok(Math.abs(target[0]-target[7])<.02);
  assert.ok(target[5]<source[13] && target[5]>source[5],"the transition is a blend");
  assert.throws(()=>extractLoopSamples(source,13),RangeError);
});

test("first-play action precedes the pads and is a described native button",()=>{
  const html=readFileSync(new URL("../dist/index.html",import.meta.url),"utf8");
  const first=html.match(/<button type="button" id="audition"[^>]*aria-describedby="auditionHint"[^>]*>お手本を試聴<\/button>/);
  assert.ok(first && first.index<html.indexOf('id="pads"'));
  assert.match(html, /id="auditionHint" role="status"/);
});
