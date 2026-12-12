import { pipeline, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2";
import { FFmpeg } from "https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/esm/index.js";
import { toBlobURL } from "https://cdn.jsdelivr.net/npm/@ffmpeg/util@0.12.2/dist/esm/index.js";

const $ = id => document.getElementById(id);
const state = { file:null, words:[], style:"karaoke", ffmpeg:null, transcriber:null, modelReady:false };
const setStatus = (id, msg) => $(id).textContent = msg;
const fmt = n => `${(n/1024/1024).toFixed(1)} MB`;

function progress(label, pct) {
  $("progressWrap").classList.remove("hidden");
  $("progressText").textContent = label;
  $("progressPct").textContent = `${Math.round(pct)}%`;
  $("progressBar").style.width = `${pct}%`;
}
function setBusy(b) {
  $("transcribeBtn").disabled = b || !state.file;
  $("renderBtn").disabled = b || !state.file || !state.words.length;
  $("videoInput").disabled = b;
}

$("videoInput").addEventListener("change", e => selectFile(e.target.files[0]));
function selectFile(file) {
  if (!file) return;
  if (!file.type.startsWith("video/") && !file.type.startsWith("audio/")) {
    setStatus("status","Please choose a video or audio file."); return;
  }
  state.file = file; state.words = [];
  $("fileRow").classList.remove("hidden"); $("fileName").textContent = file.name;
  $("fileSize").textContent = fmt(file.size); $("dropzone").classList.add("hidden");
  $("transcribeBtn").disabled = false; $("renderBtn").disabled = true; $("downloadJson").disabled = true;
  $("transcriptEmpty").classList.remove("hidden"); $("transcriptList").classList.add("hidden");
  $("wordCount").textContent = "0 words"; setStatus("status","Ready to transcribe.");
}
$("removeFile").onclick = () => {
  state.file = null; state.words = []; $("videoInput").value = "";
  $("fileRow").classList.add("hidden"); $("dropzone").classList.remove("hidden");
  $("transcribeBtn").disabled = true; $("renderBtn").disabled = true;
  $("downloadJson").disabled = true; setStatus("status","Choose a video to begin.");
};

const dz = $("dropzone");
dz.addEventListener("dragover",e=>{e.preventDefault();dz.style.borderColor="#8997ff"});
dz.addEventListener("dragleave",()=>dz.style.borderColor="");
dz.addEventListener("drop",e=>{e.preventDefault();dz.style.borderColor="";selectFile(e.dataTransfer.files[0])});

async function getFFmpeg() {
  if (state.ffmpeg?.loaded) return state.ffmpeg;
  const ff = new FFmpeg();
  ff.on("log", ({message}) => { if (/error/i.test(message)) console.warn("FFmpeg:",message); });
  ff.on("progress", ({progress:p}) => {
    if (Number.isFinite(p)) progress("Preparing audio…", Math.min(45, 8+p*37));
  });
  const base = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm";
  await ff.load({
    coreURL: await toBlobURL(`${base}/ffmpeg-core.js`,"text/javascript"),
    wasmURL: await toBlobURL(`${base}/ffmpeg-core.wasm`,"application/wasm")
  });
  state.ffmpeg = ff; return ff;
}
async function getTranscriber() {
  if (state.transcriber) return state.transcriber;
  env.allowLocalModels = false;
  env.useBrowserCache = true;
  state.transcriber = await pipeline("automatic-speech-recognition","onnx-community/whisper-tiny",{
    dtype:"q8",
    progress_callback: p => {
      if (p.status === "progress" && p.total) progress(`Downloading speech model… ${p.file || ""}`,45+Math.min(35,p.progress*.35));
      else if (p.status === "initiate") progress("Loading speech model…",46);
    }
  });
  return state.transcriber;
}
async function decodeWav(ff) {
  const data = await ff.readFile("speech.wav");
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const buffer = await ctx.decodeAudioData(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength));
  const channel = buffer.getChannelData(0);
  await ctx.close();
  return { audio: channel, sampling_rate: buffer.sampleRate };
}
$("transcribeBtn").onclick = async () => {
  if (!state.file) return;
  setBusy(true); $("transcribeBtn").textContent = "Working…";
  try {
    progress("Loading video processor…",2);
    const ff = await getFFmpeg();
    const ext = (state.file.name.split(".").pop() || "mp4").replace(/[^a-z0-9]/gi,"").toLowerCase();
    const input = `input.${ext}`;
    await ff.writeFile(input,new Uint8Array(await state.file.arrayBuffer()));
    progress("Extracting audio…",8);
    await ff.exec(["-i",input,"-vn","-ac","1","-ar","16000","-c:a","pcm_s16le","speech.wav"]);
    progress("Loading speech recognition model…",45);
    const transcriber = await getTranscriber();
    progress("Transcribing speech…",82);
    const {audio,sampling_rate} = await decodeWav(ff);
    const result = await transcriber(audio,{
      sampling_rate,
      return_timestamps:"word",
      chunk_length_s:30,
      stride_length_s:5
    });
    state.words = normalizeWords(result);
    if (!state.words.length) throw new Error("No speech words were detected. Try a clearer recording or another video.");
    showTranscript();
    $("downloadJson").disabled = false; $("renderBtn").disabled = false;
    progress("Transcription complete",100);
    setStatus("status",`Done — ${state.words.length} words detected.`);
    $("transcribeBtn").textContent = "Transcribe again →";
  } catch(err) {
    console.error(err); setStatus("status",`Error: ${err.message || err}. Check that the site is deployed over HTTPS and try again.`);
    progress("Stopped",0);
  } finally { setBusy(false); $("transcribeBtn").textContent = "Transcribe video →"; }
};
function normalizeWords(result) {
  const out=[];
  for (const chunk of (result.chunks || [])) {
    const text=(chunk.text||"").trim();
    if (!text) continue;
    const start=chunk.timestamp?.[0], end=chunk.timestamp?.[1];
    // If model returns phrase chunks rather than word chunks, split phrase evenly as a fallback.
    const parts=text.match(/\S+/g)||[];
    if (parts.length===1) out.push({word:parts[0],start:Number(start)||0,end:Number(end)||Number(start)||0});
    else {
      const a=Number(start)||0, b=Number(end)||a, step=(b-a)/parts.length;
      parts.forEach((word,i)=>out.push({word,start:a+i*step,end:a+(i+1)*step}));
    }
  }
  return out.filter(w=>Number.isFinite(w.start)&&Number.isFinite(w.end)).map((w,i)=>({...w,index:i}));
}
function showTranscript() {
  $("transcriptEmpty").classList.add("hidden"); $("transcriptList").classList.remove("hidden");
  $("transcriptList").innerHTML="";
  state.words.forEach(w=>{
    const el=document.createElement("button"); el.className="token";
    el.innerHTML=`<span></span><small>${w.start.toFixed(2)}s – ${w.end.toFixed(2)}s</small>`;
    el.querySelector("span").textContent=w.word; el.onclick=()=>setStatus("status",`Word: ${w.word} · ${w.start.toFixed(2)}s–${w.end.toFixed(2)}s`);
    $("transcriptList").append(el);
  });
  $("wordCount").textContent=`${state.words.length} words`; updatePreview();
}
$("downloadJson").onclick=()=>{
  const blob=new Blob([JSON.stringify({words:state.words},null,2)],{type:"application/json"});
  downloadBlob(blob,"words.json");
};
function downloadBlob(blob,name) {
  const url=URL.createObjectURL(blob),a=document.createElement("a");
  a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
}

$("styleGrid").addEventListener("click",e=>{
  const btn=e.target.closest("[data-style]");if(!btn)return;
  state.style=btn.dataset.style;
  document.querySelectorAll(".style-card").forEach(x=>x.classList.toggle("selected",x===btn));
  updatePreview();
});
["fontSize","position","textColor","highlightColor"].forEach(id=>$(id).addEventListener("input",()=>{
  if(id==="fontSize")$("fontSizeOut").textContent=$("fontSize").value;
  updatePreview();
}));
function updatePreview() {
  const words=state.words.length?state.words.slice(0,6).map(x=>x.word):["Your","words","go","here."];
  const active=state.words.length?Math.min(1,words.length-1):1;
  $("previewCaption").innerHTML="";
  words.forEach((w,i)=>{
    const s=document.createElement("span");s.className="word"+(i===active?" active":"");s.textContent=w+" ";
    $("previewCaption").append(s);
  });
  $("previewCaption").style.fontSize=`${Math.max(18,Number($("fontSize").value)*.48)}px`;
  $("previewCaption").style.color=$("textColor").value;
  $("previewCaption").querySelectorAll(".active").forEach(x=>x.style.color=$("highlightColor").value);
  $("preview").style.alignItems=$("position").value==="top"?"start":$("position").value==="middle"?"center":"end";
  $("previewCaption").style.paddingTop=$("position").value==="top"?"20px":"0";
  $("previewCaption").style.paddingBottom=$("position").value==="bottom"?"0":"20px";
}

function assTime(t) {
  const cs=Math.max(0,Math.floor(t*100));const h=Math.floor(cs/360000),m=Math.floor(cs/6000)%60,s=Math.floor(cs/100)%60,c=cs%100;
  return `${h}:${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}.${String(c).padStart(2,"0")}`;
}
function assEscape(s){return String(s).replace(/[{}\\]/g,"").replace(/\n/g," ");}
function makeAss() {
  const size=Number($("fontSize").value), color=$("textColor").value, hi=$("highlightColor").value;
  const rgb=c=>{const n=parseInt(c.slice(1),16);return `&H${((n&255)<<16)|((n>>8&255)<<8)|(n>>16)&255).toString(16).padStart(6,"0").toUpperCase()}&`};
  const alignment=$("position").value==="top"?8:$("position").value==="middle"?5:2;
  const style=state.style;
  let header=`[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n`;
  header+=`Style: Main,Arial,${size},${rgb(color)},${rgb(hi)},&H00101010,&H80000000,-1,0,0,0,100,100,0,0,1,3,1,${alignment},70,70,65,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
  const events=[];
  if(style==="karaoke") {
    for(let i=0;i<state.words.length;i+=5){
      const group=state.words.slice(i,i+5), start=group[0].start, end=group[group.length-1].end;
      const text=group.map((w,j)=>`{\\k${Math.max(1,Math.round((w.end-w.start)*100))}}${assEscape(w.word)}`).join(" ");
      events.push(`Dialogue: 0,${assTime(start)},${assTime(Math.max(end,start+.08))},Main,,0,0,0,,${text}`);
    }
  } else {
    for(const w of state.words){
      let text=assEscape(w.word), tags="";
      if(style==="pop")tags="\\fscx125\\fscy125";
      if(style==="typewriter")tags="\\bord2";
      if(style==="shake")tags="\\frz3";
      if(style==="slide")tags="\\fad(150,100)";
      if(style==="glow")tags="\\blur2";
      events.push(`Dialogue: 0,${assTime(w.start)},${assTime(Math.max(w.end,w.start+.08))},Main,,0,0,0,,{${tags}}${text}`);
    }
  }
  return header+events.join("\n")+"\n";
}
$("renderBtn").onclick=async()=>{
  setBusy(true);$("renderBtn").textContent="Rendering…";
  try {
    const ff=await getFFmpeg();
    const ext=(state.file.name.split(".").pop()||"mp4").replace(/[^a-z0-9]/gi,"").toLowerCase();
    const input=`render-input.${ext}`;
    await ff.writeFile(input,new Uint8Array(await state.file.arrayBuffer()));
    await ff.writeFile("captions.ass",new TextEncoder().encode(makeAss()));
    progress("Rendering captioned video…",5);
    const escaped="captions.ass";
    await ff.exec(["-i",input,"-vf",`ass=${escaped}`,"-c:v","libx264","-preset","ultrafast","-crf","23","-c:a","aac","-b:a","128k","-movflags","+faststart","speechsync-output.mp4"]);
    progress("Preparing download…",95);
    const data=await ff.readFile("speechsync-output.mp4");
    downloadBlob(new Blob([data.buffer],{type:"video/mp4"}),"speechsync-captioned.mp4");
    progress("Export complete",100);setStatus("renderStatus","Your MP4 is ready and downloading.");
  } catch(err) {
    console.error(err);setStatus("renderStatus",`Render failed: ${err.message||err}. This video may be too large for your device's available memory.`);
  } finally {setBusy(false);$("renderBtn").textContent="Render MP4 →";}
};
updatePreview();
