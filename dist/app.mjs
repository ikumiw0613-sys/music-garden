import { VOICES, PRESETS, STEP_COUNT, emptyPattern, presetPattern, normalizeState, LoopClock, inputAudioTime, OverdubTake, stepSeconds } from "./engine.mjs";
import { createInstrumentAudio } from "./audio.mjs";
import { renderLoopWav } from "./wav.mjs";

const by = (id) => document.getElementById(id);
const storeKey = "oto-no-niwa-1";
const svgNs = "http://www.w3.org/2000/svg";
let state = normalizeState();
try {
  const saved = localStorage.getItem(storeKey);
  if(saved) {
    state = normalizeState(JSON.parse(saved));
    by("status").textContent = "前回のループを読み込みました。";
  }
} catch { /* The instrument also works without storage. */ }
const save = () => { try { localStorage.setItem(storeKey, JSON.stringify(state)); } catch { /* optional */ } };
const status = (message) => { by("status").textContent = message; };

const clock = new LoopClock();
let context;
let audio;
let running = false;
let starting = false;
const auditionHint = "1小節だけ。自分のループはそのまま。";
let demoPhase = "idle";
let demoNotice = "";
let demoEpoch = 0;
let demoTimer;
let playbackEpoch = 0;
let voiceEpoch = 0;
let visualTimes = [];
let scheduleTimer;
let animationFrame;
let playhead = -1;
let meterFrame = 0;
let meterUntil = 0;
let undoData = null;
let recording = null;
let recordOutcome = "";
const heardLive = new Map();
const padTimers = new Map();
const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
let exporting = false;
let exportResult = null;
let exportMessage = "";

function audioForGesture() {
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!Audio) return Promise.reject(new Error("unavailable"));
  if (!context) {
    try {
      context = new Audio();
      audio = createInstrumentAudio(context);
      context.addEventListener("statechange", () => {
        if (context.state === "running") return;
        if (demoPhase === "playing") stopDemo("端末の音声出力が中断されました。");
        if (running) stop("端末の音声出力が中断されました。「再生」で再開できます。");
      });
    } catch (error) {
      void context?.close().catch(() => {});
      context = undefined;
      return Promise.reject(error);
    }
  }
  audio.volume(state.volume, state.muted);
  if (context.state === "running") return Promise.resolve(audio);
  // Run resume synchronously in this click or keydown, before awaiting any work.
  const resumed = context.resume();
  return new Promise((resolve,reject)=>{
    // Safari may leave resume() pending when system audio is interrupted.
    const timer=setTimeout(()=>reject(new Error("unavailable")), 1600);
    resumed.then(() => {
      clearTimeout(timer);
      if(context.state === "running") resolve(audio);
      else reject(new Error("unavailable"));
    }, (error)=>{clearTimeout(timer);reject(error);});
  });
}
function icon(id){
  const svg = document.createElementNS(svgNs,"svg");
  svg.classList.add("icon");
  svg.setAttribute("aria-hidden","true");
  const use = document.createElementNS(svgNs,"use");
  use.setAttribute("href","#"+id);
  svg.append(use);
  return svg;
}
const el = (tag, name, content) => Object.assign(document.createElement(tag),{className:name,textContent:content});
const pads = VOICES.map((voice,index) => {
  const button = el("button","pad","");
  button.type = "button";
  button.dataset.voice = voice.id;
  button.setAttribute("aria-keyshortcuts",voice.key.toUpperCase());
  const key = el("span","padKey",voice.key.toUpperCase());
  key.setAttribute("aria-hidden","true");
  button.append(icon(voice.shape),el("span","padName",voice.name),el("span","padLabel",voice.label),key);
  button.addEventListener("click",(event) => { void playPad(index,true,event); });
  by("pads").append(button);
  return button;
});
function pulsePad(index){
  const button = pads[index];
  clearTimeout(padTimers.get(index));
  button.dataset.active = "true";
  padTimers.set(index,setTimeout(() => {
    delete button.dataset.active;
    padTimers.delete(index);
  },160));
}
function audibleAt(event) {
  if (!context || context.state !== "running") return null;
  let output;
  try { output=context.getOutputTimestamp?.(); } catch { /* older browser */ }
  return inputAudioTime(context.currentTime,output,event?.timeStamp,performance.now(),performance.timeOrigin);
}
function showAudioNote(message) { by("padOutput").textContent=message; }
function enabledAudioNote() {
  showAudioNote(state.muted || !state.volume
    ? "音量はオフです。下の音量とミュートを確認できます。"
    : "音が聞こえないときは、端末のメディア音量を確認。");
}
async function playPad(index, announce=true, event=null) {
  pulsePad(index);
  const gesture = voiceEpoch;
  const take = event ? recording : null;
  const pressed = take ? audibleAt(event) : null;
  try {
    const ready = await audioForGesture();
    if (gesture !== voiceEpoch || document.hidden) return;
    ready.hit(index,context.currentTime + .006);
    enabledAudioNote();
    if (take && take===recording) {
      if (running) recordPad(index,pressed ?? context.currentTime);
      else if (starting) take.pending.add(index);
    }
    meterUntil = performance.now() + 780;
    startMeter();
    if (announce) status(VOICES[index].name + (state.muted || !state.volume ? "を押しました。音量はオフです。" : "の音を鳴らしました。"));
  } catch {
    if (gesture === voiceEpoch && !document.hidden) {
      showAudioNote("音を始められません。端末の音量を確認し、もう一度タップしてください。");
      status("音を始められません。端末の音量を確認してください。");
    }
  }
}
document.addEventListener("keydown",(event) => {
  const target = event.target;
  if (event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
    (target instanceof Element && target.closest("input:not([type=range]), select, textarea, [contenteditable]:not([contenteditable=false])"))) return;
  const index = VOICES.findIndex((voice) => voice.key === event.key.toLowerCase());
  if (index >= 0) {
    event.preventDefault();
    void playPad(index,true,event);
  }
});

function setStepData(element,step){
  element.dataset.step = String(step);
  element.dataset.stepHalf = String(Math.floor(step/8));
  element.dataset.beat = String(step%4===0);
}
const recordDots=Array.from({length:STEP_COUNT},(_,step)=>{
  const dot=el("span","record-dot","·");
  dot.dataset.primary=String(step%4===0);
  by("recordStrip").append(dot);
  return dot;
});
const numbers = el("div","grid-row","");
numbers.setAttribute("aria-hidden","true");
numbers.append(el("span","grid-name","拍"));
for(let step=0;step<STEP_COUNT;step++){
  const number=el("span","beat-index",String(step+1));
  setStepData(number,step);
  numbers.append(number);
}
by("grid").append(numbers);
const buttons=VOICES.map((voice,row)=>{
  const gridRow = el("div","grid-row","");
  gridRow.setAttribute("role","group");
  gridRow.setAttribute("aria-label",voice.name+"の音");
  const name = el("span","grid-name",voice.name);
  name.setAttribute("aria-hidden","true");
  gridRow.append(name);
  const rowButtons=Array.from({length:STEP_COUNT},(_,step)=>{
    const cell=el("button","step","−");
    cell.type="button";
    setStepData(cell,step);
    cell.setAttribute("aria-label",voice.name+" ステップ "+(step+1));
    cell.addEventListener("click",() => {
      state.pattern[row][step] = !state.pattern[row][step];
      recording?.take.forget(row,step);
      if (undoData?.kind==="record") undoData.take.forget(row,step);
      if (recording?.latest?.row===row && recording.latest.step===step) recording.latest=null;
      delete cell.dataset.recorded;
      renderCell(row,step);
      renderRecorder();
      renderExport();
      save();
      if (state.pattern[row][step] && !running) void playPad(row,false);
    });
    cell.addEventListener("keydown",(event) => {
      const dx = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
      const dy = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
      if (!dx && !dy) return;
      event.preventDefault();
      const nextStep=Math.min(STEP_COUNT-1,Math.max(0,step+dx));
      const nextRow=Math.min(VOICES.length-1,Math.max(0,row+dy));
      if (matchMedia("(max-width:720px)").matches) setHalf(Math.floor(nextStep/8));
      buttons[nextRow][nextStep].focus();
    });
    gridRow.append(cell);
    return cell;
  });
  by("grid").append(gridRow);
  return rowButtons;
});
function renderCell(row,step){
  const val=state.pattern[row][step];
  const button=buttons[row][step];
  button.setAttribute("aria-pressed",String(val));
  button.textContent=val ? "●" : "−";
}
function renderPattern(){
  for(let row=0;row<VOICES.length;row++){
    for(let step=0;step<STEP_COUNT;step++) renderCell(row,step);
  }
}
function setHalf(half){
  by("sequence").dataset.half=String(half);
  halfButtons.forEach((button) => {button.setAttribute("aria-pressed",String(Number(button.dataset.showHalf)===half));});
}
const halfButtons=[...document.querySelectorAll("[data-show-half]")];
halfButtons.forEach(button=>button.addEventListener("click",()=>setHalf(Number(button.dataset.showHalf))));

function putText(element,value) {
  if (element.textContent!==value) element.textContent=value;
}
const exportKey = () => JSON.stringify([state.bpm,state.pattern]);
const canExport = () => typeof Offline==="function" && typeof URL.createObjectURL==="function";
function discardExport(){
  if(!exportResult)return;
  URL.revokeObjectURL(exportResult.url);
  exportResult=null;
  by("saveWav").removeAttribute("href");
}
function renderExport(){
  if(exportResult && exportResult.key!==exportKey()){
    discardExport();
    exportMessage="";
  }
  const supported=canExport();
  const hasNotes=state.pattern.some(row=>row.some(Boolean));
  const button=by("exportWav");
  button.disabled=!supported || !hasNotes;
  button.setAttribute("aria-disabled",String(button.disabled || exporting));
  putText(button,exporting ? "書き出し中…" : "WAVを書き出す");
  putText(by("exportHint"),!supported ? "このブラウザでは、WAVを書き出せません。" :
    !hasNotes ? "マスに音を置くとWAVを書き出せます。" :
    "1小節の音声ファイル。書き出しの音量は一定です。");
  putText(by("exportStatus"),exportMessage);
  by("saveWav").hidden=!exportResult;
}
async function exportWav(){
  if(exporting || by("exportWav").disabled)return;
  const key=exportKey();
  if(exportResult?.key===key){
    by("saveWav").focus({preventScroll:true});
    return;
  }
  const snapshot={bpm:state.bpm,pattern:state.pattern.map(row=>[...row])};
  exporting=true;
  exportMessage="WAVを作成しています。";
  renderExport();
  try{
    const samples=await renderLoopWav(Offline,snapshot);
    if(key!==exportKey()){
      exportMessage="ループが変わりました。もう一度書き出してください。";
      return;
    }
    const url=URL.createObjectURL(new Blob([samples],{type:"audio/wav"}));
    exportResult={key,url};
    by("saveWav").href=url;
    by("saveWav").download="oto-no-niwa-"+snapshot.bpm+"bpm.wav";
    exportMessage="書き出し完了。「WAVを保存」からダウンロードできます。";
  }catch{
    exportMessage="WAVを作れませんでした。時間を置いてもう一度お試しください。";
  }finally{
    exporting=false;
    renderExport();
    // Keep keyboard position predictable without moving focus if the user
    // is playing or editing elsewhere while the file renders.
    if(exportResult && document.activeElement===by("exportWav"))by("saveWav").focus({preventScroll:true});
  }
}
function renderRecordStrip(){
  if(!recording)return;
  recordDots.forEach((dot,step)=>{
    dot.dataset.now=String(step===playhead);
    dot.dataset.note=String(step===recording.latest?.step);
    putText(dot,step===recording.latest?.step ? "●" : step===playhead ? "▶" : step%4===0 ? String(step+1) : "·");
  });
}
function renderRecorder(){
  by("recorder").dataset.recording=String(Boolean(recording));
  putText(by("recordLabel"),recording ? "録音を終える" : "録音");
  putText(by("recordIcon"),recording ? "■" : "●");
  by("recordStop").hidden=!recording;
  by("recordStrip").hidden=!recording;
  by("undo").hidden=Boolean(recording) || !(undoData?.kind==="snapshot" || undoData?.take.count);
  putText(by("undo"),undoData?.kind==="record" ? "録音を元に戻す" : "元に戻す");
  putText(by("recordState"),recording ? (running ? "録音中" : "録音を準備中…") : recordOutcome);
  const latest=recording?.latest;
  by("recordHelp").hidden=Boolean(latest);
  by("recordTick").hidden=!latest;
  if(latest) putText(by("recordTick"),VOICES[latest.row].name+" → "+(latest.step+1)+"歩目"+
    (latest.added ? "" : "（配置済み）")+" · "+recording.take.count+"音追加");
  renderRecordStrip();
}
function recordPad(row, at){
  const beat=clock.nearest(at);
  if(!recording || !beat)return;
  const added=recording.take.add(state.pattern,row,beat.step);
  recording.latest={row,step:beat.step,added};
  if(added){
    // When a recorded pad is already heard live, skip the same voice for that
    // upcoming occurrence, but let the newly placed step sound on later bars.
    if(beat.index>=clock.index){
      if(!heardLive.has(beat.index)) heardLive.set(beat.index,new Set());
      heardLive.get(beat.index).add(row);
    }
    buttons[row][beat.step].dataset.recorded="true";
    renderCell(row,beat.step);
    renderExport();
    save();
  }
  renderRecorder();
}
function endRecording(){
  if(!recording)return "";
  const {take}=recording;
  recording=null;
  document.querySelectorAll("[data-recorded]").forEach((cell)=>{delete cell.dataset.recorded;});
  if(take.count)undoData={kind:"record",take};
  recordOutcome=take.count ? "録音終了 · "+take.count+"音追加" : "録音終了 · 追加した音はありません";
  renderRecorder();
  return recordOutcome;
}
function toggleRecording(){
  if(recording) {
    endRecording();
    return;
  }
  recording={take:new OverdubTake(),pending:new Set(),latest:null};
  renderRecorder();
  if(!running && !starting) void play();
}
function renderDemo(){
  const button=by("audition");
  const supported=Boolean(window.AudioContext || window.webkitAudioContext);
  button.disabled=!supported || running || starting;
  putText(button,demoPhase==="idle" ? "お手本を試聴" : "試聴を止める");
  putText(by("auditionHint"),
    !supported ? "このブラウザでは音を鳴らせません。" :
    running || starting ? "自分のループを停止すると試聴できます。" :
    demoPhase==="starting" ? "音を準備しています。" :
    demoPhase==="playing" ? (state.muted || !state.volume ?
      "音量はオフです。下の音量とミュートを確認できます。" : "「朝露」を1小節だけ再生中。") :
    demoNotice || auditionHint);
}
function stopDemo(message=""){
  if(demoPhase==="idle") return;
  ++demoEpoch;
  clearTimeout(demoTimer);
  demoPhase="idle";
  demoNotice=message;
  audio?.stop("demo");
  startMeter();
  renderDemo();
}
async function toggleDemo(){
  if(demoPhase!=="idle") {
    stopDemo("試聴を止めました。");
    return;
  }
  if(running || starting || document.hidden) return;
  const thisDemo=++demoEpoch;
  demoPhase="starting";
  demoNotice="";
  renderDemo();
  try{
    const instrument=await audioForGesture();
    if(thisDemo!==demoEpoch) return;
    if(document.hidden || running || starting) {stopDemo();return;}
    const {bpm,notes}=PRESETS.morning;
    const interval=stepSeconds(bpm);
    const lead=.035;
    const start=context.currentTime+lead;
    demoPhase="playing";
    // Schedule the preset directly, without loading/replacing the user's pattern.
    notes.forEach((row, voice)=>row.forEach((step)=>instrument.hit(voice,start+step*interval,"demo")));
    demoTimer=setTimeout(()=>{
      if(thisDemo===demoEpoch) stopDemo("次は下のパッドを鳴らしてみよう。");
    },(lead + STEP_COUNT*interval + .5)*1000);
    enabledAudioNote();
    renderDemo();
    startMeter();
  }catch{
    if(thisDemo===demoEpoch) stopDemo("音を始められません。端末の音量を確認してください。");
  }
}
function renderControls(){
  by("tempo").value=String(state.bpm);
  by("tempo").setAttribute("aria-valuetext",state.bpm+" BPM");
  by("tempoValue").textContent=state.bpm+" BPM";
  by("volume").value=String(state.volume);
  by("volume").setAttribute("aria-valuetext",state.volume+" パーセント");
  by("volumeValue").textContent=state.volume+"%";
  by("mute").setAttribute("aria-pressed",String(state.muted));
  by("mute").textContent=state.muted?"ミュート中":"ミュート";
  by("play").disabled=running || starting;
  by("stop").disabled=!(running || starting);
  by("play").innerHTML=running ? '<span aria-hidden="true">▶</span> 再生中' :
    starting ? '準備中…' : '<span aria-hidden="true">▶</span> 再生';
  renderRecorder();
  renderExport();
  renderDemo();
}
function renderMeter(){
  meterFrame=0;
  const now=performance.now();
  const active=running || demoPhase==="playing" || now<meterUntil;
  by("signal").value=active && !state.muted && state.volume && audio
    ? Math.min(1, audio.signal() * 6) : 0;
  if(active) startMeter();
}
function startMeter(){
  if(!meterFrame) meterFrame=requestAnimationFrame(renderMeter);
}
function drawPlayhead(next){
  if (playhead===next) return;
  if (playhead>=0) document.querySelectorAll('[data-step="'+playhead+'"]').forEach((el) => { delete el.dataset.playhead; });
  playhead = next;
  if (next>=0) document.querySelectorAll('[data-step="'+next+'"]').forEach((el) => { el.dataset.playhead = "true"; });
  halfButtons.forEach((button)=>{button.querySelector(".halfPlay").hidden=next<0 || Math.floor(next/8)!==Number(button.dataset.showHalf);});
  by("position").textContent=next>=0 ? "再生中 · ステップ "+(next+1)+" / "+STEP_COUNT : "停止中";
  renderRecordStrip();
}
function schedule(){
  if(!running || context.state!=="running") return;
  for (const beat of clock.take(context.currentTime,state.bpm)) {
    const live=heardLive.get(beat.index);
    for(let row=0;row<VOICES.length;row++){
      if(state.pattern[row][beat.step] && !live?.has(row)) audio.hit(row,beat.at,"loop");
    }
    heardLive.delete(beat.index);
    visualTimes.push(beat);
  }
}
function visuals(){
  if(!running) return;
  const now=audibleAt() ?? context.currentTime;
  let beat;
  while(visualTimes.length && visualTimes[0].at<=now) beat=visualTimes.shift();
  if(beat) drawPlayhead(beat.step);
  animationFrame=requestAnimationFrame(visuals);
}

async function play(){
  if(running || starting) return;
  stopDemo();
  const thisPlay=++playbackEpoch;
  const focusPlay=document.activeElement===by("play");
  starting=true;renderControls();
  if(focusPlay)by("stop").focus({preventScroll:true});
  try{
    await audioForGesture();
    if (thisPlay!==playbackEpoch) return;
    starting=false;running=true;
    clock.begin(context.currentTime);
    if(recording){
      for(const pad of recording.pending) recordPad(pad,clock.next);
      recording.pending.clear();
    }
    enabledAudioNote();
    schedule();visuals();startMeter();
    scheduleTimer=setInterval(schedule,25);
    renderControls();
    status(state.muted||!state.volume?"ループを再生中。音量はオフです。":"ループを再生しています。");
  }catch{
    if(thisPlay!==playbackEpoch) return;
    const focusStop=document.activeElement===by("stop");
    starting=false;running=false;
    if(recording) {
      endRecording();
      recordOutcome="録音できませんでした。音量を確認してもう一度お試しください。";
    }
    renderControls();
    if(focusStop)by("play").focus({preventScroll:true});
    showAudioNote("音を始められません。端末の音量を確認してください。");
    status("音を始められません。端末の音量を確認し、もう一度「再生」を押してください。");
  }
}
function stop(message="ループを停止しました。"){
  ++playbackEpoch;
  ++voiceEpoch;
  starting=false;running=false;
  endRecording();
  clearInterval(scheduleTimer);
  cancelAnimationFrame(animationFrame);
  visualTimes=[];
  heardLive.clear();
  audio?.stop();
  meterUntil=0;
  startMeter();
  drawPlayhead(-1);
  renderControls();
  status(message);
}
by("audition").addEventListener("click",()=>{void toggleDemo();});
by("play").addEventListener("click",()=>{void play();});
by("stop").addEventListener("click",()=>{stop();by("play").focus();});
by("record").addEventListener("click",toggleRecording);
by("exportWav").addEventListener("click",()=>{void exportWav();});
by("recordStop").addEventListener("click",()=>{stop();by("record").focus({preventScroll:true});});
document.addEventListener("visibilitychange",()=>{
  if(!document.hidden)return;
  ++voiceEpoch;
  stopDemo("画面が切り替わったため試聴を止めました。");
  audio?.stop("live");
  if(running||starting) stop("画面が切り替わったため停止しました。再開するには「再生」を押してください。");
});
window.addEventListener("pagehide",()=>{++voiceEpoch;stopDemo();if(running||starting)stop();audio?.stop();});
by("tempo").addEventListener("input",(event)=>{
  state.bpm=Number(event.target.value);renderControls();save();
});
by("volume").addEventListener("input",(event)=>{
  state.volume=Number(event.target.value);audio?.volume(state.volume,state.muted);if(audio)enabledAudioNote();renderControls();save();
});
by("mute").addEventListener("click",()=>{
  state.muted=!state.muted;audio?.volume(state.volume,state.muted);enabledAudioNote();renderControls();save();
  status(state.muted?"音をミュートしました。":"ミュートを解除しました。");
});

for(const [id,preset] of Object.entries(PRESETS)){
  by("preset").append(new Option(preset.label,id));
}
by("preset").value=state.preset;
function remember(){
  undoData={kind:"snapshot",pattern:state.pattern.map(row=>[...row]),bpm:state.bpm,preset:state.preset};
  renderRecorder();
}
by("load").addEventListener("click",()=>{
  const choice=by("preset").value;
  if (!Object.hasOwn(PRESETS,choice)) return;
  endRecording();recordOutcome="";
  remember();
  state.preset=choice;state.bpm=PRESETS[choice].bpm;state.pattern=presetPattern(choice);
  renderPattern();renderControls();save();
  status("「"+PRESETS[choice].label+"」を読み込みました。");
});
by("clear").addEventListener("click",()=>{
  if(!state.pattern.some(row=>row.some(Boolean))) {status("ループにはまだ音がありません。");return;}
  endRecording();recordOutcome="";
  remember();state.pattern=emptyPattern();
  audio?.stop("loop");renderPattern();renderExport();save();status("ループの音をすべて消しました。");
});
by("undo").addEventListener("click",()=>{
  if(!undoData || recording)return;
  const previous=undoData;
  undoData=null;
  recordOutcome="";
  if(previous.kind==="record"){
    previous.take.undo(state.pattern);
    audio?.stop("loop");
  } else {
    state.pattern=previous.pattern;
    state.bpm=previous.bpm;
    state.preset=previous.preset;
  }
  by("preset").value=state.preset;renderPattern();renderControls();save();
  by(previous.kind==="record" ? "record" : "clear").focus();
  status(previous.kind==="record" ? "最後の録音で加えた音を取り消しました。" : "前のループに戻しました。");
});
renderPattern();renderControls();
