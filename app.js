
import { pipeline, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2";
import { FFmpeg } from "https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/esm/index.js";
import { toBlobURL } from "https://cdn.jsdelivr.net/npm/@ffmpeg/util@0.12.2/dist/esm/index.js";

const $ = id => document.getElementById(id);

const state = {
  file: null,
  words: [],
  style: "karaoke",
  ffmpeg: null,
  transcriber: null,
  progressLabel: "",
  progressActive: false
};

const setStatus = (id, message) => {
  const el = $(id);
  if (el) el.textContent = message;
};

const fmt = n => `${(n / 1048576).toFixed(1)} MB`;

function phase(label) {
  $("progressWrap").classList.remove("hidden");
  $("progressText").textContent = label;
  $("progressPct").style.display = "none";
  $("progressBar").style.display = "none";
}

function measuredProgress(label, percentage) {
  if (!Number.isFinite(percentage)) return;

  const value = Math.max(0, Math.min(99, percentage));

  $("progressWrap").classList.remove("hidden");
  $("progressText").textContent = label;
  $("progressPct").style.display = "";
  $("progressBar").style.display = "";

  $("progressPct").textContent = `${Math.round(value)}%`;
  $("progressBar").style.width = `${value}%`;
}

function completedProgress(label) {
  $("progressWrap").classList.remove("hidden");
  $("progressText").textContent = label;
  $("progressPct").style.display = "";
  $("progressBar").style.display = "";
  $("progressPct").textContent = "100%";
  $("progressBar").style.width = "100%";
}

function setBusy(busy) {
  $("transcribeBtn").disabled = busy || !state.file;
  $("renderBtn").disabled = busy || !state.file || !state.words.length;
  $("videoInput").disabled = busy;
  $("downloadJson").disabled = busy || !state.words.length;
}

function getExtension(file) {
  return (file.name.split(".").pop() || "mp4")
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase();
}

function isVideo(file) {
  return file.type.startsWith("video/") ||
    /\.(mp4|mov|webm|m4v|avi|mkv)$/i.test(file.name);
}

function isAudio(file) {
  return file.type.startsWith("audio/") ||
    /\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(file.name);
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");

  a.href = url;
  a.download = name;

  document.body.appendChild(a);
  a.click();
  a.remove();

  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// --------------------------------------------------
// FILE PREVIEW AND UPLOAD
// --------------------------------------------------

function showMediaPreview(file) {
  let media = $("uploadedMedia");

  if (!media) {
    media = document.createElement("video");
    media.id = "uploadedMedia";
    media.controls = true;
    media.playsInline = true;

    media.style.cssText =
      "width:100%;max-height:320px;display:block;margin:16px 0;border-radius:12px;background:#000";

    $("fileRow").after(media);
  }

  if (media.dataset.url) {
    URL.revokeObjectURL(media.dataset.url);
  }

  const url = URL.createObjectURL(file);
  media.dataset.url = url;

  if (isVideo(file)) {
    media.style.display = "block";
    media.src = url;
    media.load();
  } else {
    media.removeAttribute("src");
    media.style.display = "none";
  }
}

$("videoInput").addEventListener("change", e => {
  const file = e.target.files?.[0];
  if (file) selectFile(file);
});

function selectFile(file) {
  if (!isVideo(file) && !isAudio(file)) {
    setStatus(
      "status",
      "Unsupported file. Choose a supported video or audio file."
    );
    return;
  }

  state.file = file;
  state.words = [];

  $("fileRow").classList.remove("hidden");
  $("fileName").textContent = file.name;
  $("fileSize").textContent = fmt(file.size);
  $("dropzone").classList.add("hidden");

  $("transcribeBtn").disabled = false;
  $("renderBtn").disabled = true;
  $("downloadJson").disabled = true;

  $("transcriptEmpty").classList.remove("hidden");
  $("transcriptList").classList.add("hidden");
  $("wordCount").textContent = "0 words";

  $("progressWrap").classList.add("hidden");

  showMediaPreview(file);
  updatePreview();

  setStatus("status", "File loaded. Ready to transcribe.");
  setStatus("renderStatus", "");
}

$("removeFile").onclick = () => {
  state.file = null;
  state.words = [];

  $("videoInput").value = "";

  $("fileRow").classList.add("hidden");
  $("dropzone").classList.remove("hidden");

  const media = $("uploadedMedia");

  if (media) {
    if (media.dataset.url) {
      URL.revokeObjectURL(media.dataset.url);
    }
    media.remove();
  }

  $("transcribeBtn").disabled = true;
  $("renderBtn").disabled = true;
  $("downloadJson").disabled = true;

  $("transcriptEmpty").classList.remove("hidden");
  $("transcriptList").classList.add("hidden");
  $("wordCount").textContent = "0 words";
  $("progressWrap").classList.add("hidden");

  updatePreview();

  setStatus("status", "Choose a video to begin.");
  setStatus("renderStatus", "");
};

const dz = $("dropzone");

dz.addEventListener("dragover", e => {
  e.preventDefault();
  dz.style.borderColor = "#8997ff";
});

dz.addEventListener("dragleave", () => {
  dz.style.borderColor = "";
});

dz.addEventListener("drop", e => {
  e.preventDefault();
  dz.style.borderColor = "";

  const file = e.dataTransfer.files?.[0];
  if (file) selectFile(file);
});

// --------------------------------------------------
// FFMPEG
// --------------------------------------------------

async function getFFmpeg() {
  if (state.ffmpeg?.loaded) return state.ffmpeg;

  phase("Loading FFmpeg processor…");

  const ff = new FFmpeg();

  ff.on("log", ({ message }) => {
    if (/error/i.test(message)) {
      console.warn("FFmpeg:", message);
    }
  });

  ff.on("progress", ({ progress: p }) => {
    if (!state.progressActive || !Number.isFinite(p)) return;

    measuredProgress(state.progressLabel, p * 100);
  });

  const coreBase =
    "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm";

  await ff.load({
    classWorkerURL: `${location.origin}/ffmpeg/worker.js`,

    coreURL: await toBlobURL(
      `${coreBase}/ffmpeg-core.js`,
      "text/javascript"
    ),

    wasmURL: await toBlobURL(
      `${coreBase}/ffmpeg-core.wasm`,
      "application/wasm"
    )
  });

  state.ffmpeg = ff;

  return ff;
}

async function runFFmpeg(ff, args, label) {
  state.progressLabel = label;
  state.progressActive = true;

  phase(label);

  try {
    const code = await ff.exec(args);

    if (code !== 0) {
      throw new Error("FFmpeg could not complete this operation.");
    }

    completedProgress(`${label} complete`);

    return code;
  } finally {
    state.progressActive = false;
  }
}

// --------------------------------------------------
// WHISPER MODEL
// --------------------------------------------------

async function getTranscriber() {
  if (state.transcriber) return state.transcriber;

  env.allowLocalModels = false;
  env.useBrowserCache = true;

  phase("Loading timestamp-enabled Whisper model…");

  state.transcriber = await pipeline(
    "automatic-speech-recognition",
    "onnx-community/whisper-tiny_timestamped",
    {
      dtype: "q8",

      progress_callback: p => {
        if (p.status === "initiate") {
          phase("Loading speech model…");
        } else if (p.status === "download") {
          phase("Downloading speech model…");
        } else if (p.status === "progress") {
          phase("Downloading speech model…");
        } else if (p.status === "done") {
          phase("Speech model file loaded…");
        }
      }
    }
  );

  return state.transcriber;
}

// --------------------------------------------------
// AUDIO DECODING
// --------------------------------------------------

async function decodeWav(ff) {
  const data = await ff.readFile("speech.wav");

  const AudioContextClass =
    window.AudioContext || window.webkitAudioContext;

  if (!AudioContextClass) {
    throw new Error("This browser does not support AudioContext.");
  }

  const ctx = new AudioContextClass();

  try {
    const copy = data.buffer.slice(
      data.byteOffset,
      data.byteOffset + data.byteLength
    );

    const buffer = await ctx.decodeAudioData(copy);
    const channel = buffer.getChannelData(0).slice();

    return {
      audio: channel,
      sampling_rate: buffer.sampleRate
    };
  } finally {
    await ctx.close();
  }
}

// --------------------------------------------------
// WORD TIMESTAMPS
// --------------------------------------------------

function normalizeWords(result) {
  const output = [];

  for (const chunk of result.chunks || []) {
    const text = (chunk.text || "").trim();

    if (!text) continue;

    const start = Number(chunk.timestamp?.[0]) || 0;
    const end = Number(chunk.timestamp?.[1]) || start;

    const parts = text.match(/\S+/g) || [];

    if (!parts.length) continue;

    if (parts.length === 1) {
      output.push({
        word: parts[0],
        start,
        end: Math.max(end, start + 0.05)
      });
    } else {
      const duration = Math.max(0, end - start);
      const step = duration / parts.length;

      parts.forEach((word, i) => {
        output.push({
          word,
          start: start + i * step,
          end: start + (i + 1) * step
        });
      });
    }
  }

  return output
    .filter(w =>
      Number.isFinite(w.start) &&
      Number.isFinite(w.end)
    )
    .map((w, index) => ({
      ...w,
      index
    }));
}

// --------------------------------------------------
// TRANSCRIPTION
// --------------------------------------------------

$("transcribeBtn").onclick = async () => {
  if (!state.file) return;

  setBusy(true);
  $("transcribeBtn").textContent = "Working…";

  try {
    const ff = await getFFmpeg();

    const input = `input.${getExtension(state.file)}`;

    phase("Reading selected file…");

    await ff.writeFile(
      input,
      new Uint8Array(await state.file.arrayBuffer())
    );

    await runFFmpeg(
      ff,
      [
        "-y",
        "-i", input,
        "-vn",
        "-ac", "1",
        "-ar", "16000",
        "-c:a", "pcm_s16le",
        "speech.wav"
      ],
      "Extracting audio…"
    );

    const transcriber = await getTranscriber();

    phase("Preparing audio for recognition…");

    const {
      audio,
      sampling_rate
    } = await decodeWav(ff);

    phase("Transcribing speech…");

    const result = await transcriber(audio, {
      sampling_rate,
      return_timestamps: "word",
      chunk_length_s: 30,
      stride_length_s: 5
    });

    state.words = normalizeWords(result);

    if (!state.words.length) {
      throw new Error(
        "No speech detected. Try a file with clearer speech."
      );
    }

    showTranscript();

    $("downloadJson").disabled = false;
    $("renderBtn").disabled = false;

    completedProgress("Transcription complete");

    setStatus(
      "status",
      `Done! ${state.words.length} words detected.`
    );

  } catch (err) {
    console.error("Transcription error:", err);

    phase("Transcription failed.");

    setStatus(
      "status",
      `Error: ${err.message || err}`
    );
  } finally {
    state.progressActive = false;

    setBusy(false);

    $("transcribeBtn").textContent = "Transcribe video →";
  }
};

// --------------------------------------------------
// TRANSCRIPT DISPLAY
// --------------------------------------------------

function showTranscript() {
  $("transcriptEmpty").classList.add("hidden");
  $("transcriptList").classList.remove("hidden");
  $("transcriptList").innerHTML = "";

  state.words.forEach(w => {
    const el = document.createElement("button");
    el.className = "token";

    const word = document.createElement("span");
    word.textContent = w.word;

    const time = document.createElement("small");

    time.textContent =
      `${w.start.toFixed(2)}s – ${w.end.toFixed(2)}s`;

    el.append(word, time);

    el.onclick = () => {
      setStatus(
        "status",
        `${w.word} · ${w.start.toFixed(2)}s – ${w.end.toFixed(2)}s`
      );

      const media = $("uploadedMedia");

      if (media && isVideo(state.file)) {
        media.currentTime = w.start;
      }
    };

    $("transcriptList").append(el);
  });

  $("wordCount").textContent =
    `${state.words.length} words`;

  updatePreview();
}

// --------------------------------------------------
// JSON DOWNLOAD
// --------------------------------------------------

$("downloadJson").onclick = () => {
  if (!state.words.length) return;

  const blob = new Blob(
    [JSON.stringify({
      words: state.words
    }, null, 2)],
    {
      type: "application/json"
    }
  );

  downloadBlob(blob, "words.json");
};

// --------------------------------------------------
// CAPTION STYLE CONTROLS
// --------------------------------------------------

$("styleGrid").addEventListener("click", e => {
  const btn = e.target.closest("[data-style]");

  if (!btn) return;

  state.style = btn.dataset.style;

  document.querySelectorAll(".style-card").forEach(card => {
    card.classList.toggle("selected", card === btn);
  });

  updatePreview();
});

[
  "fontSize",
  "position",
  "textColor",
  "highlightColor"
].forEach(id => {
  $(id).addEventListener("input", () => {
    if (id === "fontSize") {
      $("fontSizeOut").textContent = $("fontSize").value;
    }

    updatePreview();
  });
});

function updatePreview() {
  const caption = $("previewCaption");

  caption.innerHTML = "";

  if (!state.words.length) {
    $("preview").style.alignItems =
      $("position").value === "top"
        ? "start"
        : $("position").value === "middle"
          ? "center"
          : "end";

    return;
  }

  const words = state.words
    .slice(0, 6)
    .map(w => w.word);

  const active = Math.min(1, words.length - 1);

  words.forEach((word, i) => {
    const span = document.createElement("span");

    span.className =
      "word" + (i === active ? " active" : "");

    span.textContent = word + " ";

    caption.append(span);
  });

  caption.style.fontSize =
    `${Math.max(18, Number($("fontSize").value) * 0.48)}px`;

  caption.style.color = $("textColor").value;

  caption.querySelectorAll(".active").forEach(el => {
    el.style.color = $("highlightColor").value;
  });

  $("preview").style.alignItems =
    $("position").value === "top"
      ? "start"
      : $("position").value === "middle"
        ? "center"
        : "end";
}

// --------------------------------------------------
// ASS SUBTITLE GENERATION
// --------------------------------------------------

function assTime(t) {
  const cs = Math.max(0, Math.floor(t * 100));

  const h = Math.floor(cs / 360000);
  const m = Math.floor(cs / 6000) % 60;
  const s = Math.floor(cs / 100) % 60;
  const c = cs % 100;

  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(c).padStart(2, "0")}`;
}

function assEscape(s) {
  return String(s)
    .replace(/[{}\\]/g, "")
    .replace(/\n/g, " ");
}

function assColor(hex) {
  const n = parseInt(hex.slice(1), 16);

  const bgr =
    ((n & 255) << 16) |
    (n & 0x00ff00) |
    ((n >> 16) & 255);

  return `&H${bgr.toString(16).padStart(6, "0").toUpperCase()}&`;
}

function makeAss() {
  const size = Number($("fontSize").value);

  const color = assColor($("textColor").value);
  const highlight = assColor($("highlightColor").value);

  const alignment =
    $("position").value === "top" ? 8 :
    $("position").value === "middle" ? 5 : 2;

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Main,Arial,${size},${color},${highlight},&H00101010,&H80000000,-1,0,0,0,100,100,0,0,1,3,1,${alignment},70,70,65,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const events = [];

  if (state.style === "karaoke") {
    for (let i = 0; i < state.words.length; i += 5) {
      const group = state.words.slice(i, i + 5);

      const start = group[0].start;
      const end = group[group.length - 1].end;

      const text = group.map(w => {
        const duration = Math.max(
          1,
          Math.round((w.end - w.start) * 100)
        );

        return `{\\k${duration}}${assEscape(w.word)}`;
      }).join(" ");

      events.push(
        `Dialogue: 0,${assTime(start)},${assTime(Math.max(end, start + 0.08))},Main,,0,0,0,,${text}`
      );
    }
  } else {
    for (const w of state.words) {
      let tags = "";

      if (state.style === "pop") {
        tags = "\\fscx125\\fscy125";
      }

      if (state.style === "typewriter") {
        tags = "\\bord2";
      }

      if (state.style === "shake") {
        tags = "\\frz3";
      }

      if (state.style === "slide") {
        tags = "\\fad(150,100)";
      }

      if (state.style === "glow") {
        tags = "\\blur2";
      }

      events.push(
        `Dialogue: 0,${assTime(w.start)},${assTime(Math.max(w.end, w.start + 0.08))},Main,,0,0,0,,{${tags}}${assEscape(w.word)}`
      );
    }
  }

  return header + events.join("\n") + "\n";
}

// --------------------------------------------------
// MP4 RENDERING
// --------------------------------------------------

$("renderBtn").onclick = async () => {
  if (!state.file || !state.words.length) return;

  setBusy(true);

  $("renderBtn").textContent = "Rendering…";

  try {
    const ff = await getFFmpeg();

    const input =
      `render-input.${getExtension(state.file)}`;

    phase("Reading media for rendering…");

    await ff.writeFile(
      input,
      new Uint8Array(await state.file.arrayBuffer())
    );

    await ff.writeFile(
      "captions.ass",
      new TextEncoder().encode(makeAss())
    );

    let args;

    if (isVideo(state.file)) {
      args = [
        "-y",
        "-i", input,
        "-vf", "ass=captions.ass",
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-crf", "23",
        "-c:a", "aac",
        "-b:a", "128k",
        "-movflags", "+faststart",
        "speechsync-output.mp4"
      ];
    } else {
      args = [
        "-y",
        "-f", "lavfi",
        "-i", "color=c=0x101522:s=1280x720:r=30",
        "-i", input,
        "-vf", "ass=captions.ass",
        "-map", "0:v:0",
        "-map", "1:a:0",
        "-shortest",
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-crf", "23",
        "-c:a", "aac",
        "-b:a", "128k",
        "-movflags", "+faststart",
        "speechsync-output.mp4"
      ];
    }

    await runFFmpeg(
      ff,
      args,
      "Rendering captioned video…"
    );

    phase("Preparing exported video…");

    const data = await ff.readFile("speechsync-output.mp4");

    downloadBlob(
      new Blob([data], {
        type: "video/mp4"
      }),
      "speechsync-captioned.mp4"
    );

    completedProgress("Export complete");

    setStatus(
      "renderStatus",
      "Your captioned MP4 is ready."
    );

  } catch (err) {
    console.error("Render error:", err);

    phase("Rendering failed.");

    setStatus(
      "renderStatus",
      `Render failed: ${err.message || err}. Try a smaller file or a supported MP4.`
    );
  } finally {
    state.progressActive = false;

    setBusy(false);

    $("renderBtn").textContent = "Render MP4 →";
  }
};

// --------------------------------------------------
// INITIALIZE
// --------------------------------------------------

updatePreview();
