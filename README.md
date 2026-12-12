# SpeechSync — No-Python browser prototype

A static Netlify-ready prototype. There is no Python backend and no paid speech API configured.

## Deploy from Android

1. Download and extract this ZIP.
2. Upload the extracted files and folders to a new GitHub repository (the `index.html` file must be at the repository root).
3. In Netlify, choose **Add new site → Import an existing project**.
4. Connect the GitHub repository.
5. Set the publish directory to `.` and leave the build command empty.
6. Deploy. Open the HTTPS site on your phone.

## How it works

- UI: HTML, CSS and JavaScript.
- Speech recognition: Transformers.js using `onnx-community/whisper-tiny` in the browser.
- Video/audio conversion and MP4 export: FFmpeg.wasm in the browser.
- No video upload server is used. The model is downloaded from Hugging Face on first use and cached by the browser where possible.

## Important limitations — read before testing

- This is a prototype, not a production editor.
- First use downloads a sizeable Whisper model and FFmpeg WebAssembly files. Keep the tab open and use Wi-Fi.
- Speech recognition and rendering run on the user's device. Older phones, low-memory devices and long/high-resolution videos may fail or be slow. Start with a short 10–30 second clip.
- Browser memory limits apply. This app currently reads the selected media into memory; it is not suitable for very large files.
- Word timestamp support depends on the model/runtime output. If the model returns phrase timestamps, the app evenly estimates individual word times within each phrase. Those estimated timings are not true word-level alignment.
- The six style choices are implemented as ASS subtitle styles/effects, but the current renderer uses simple per-word events for most styles. Further tuning is needed to make each template visually distinct.
- FFmpeg.wasm's browser build may change; if its CDN module/core URLs change, update `app.js`.
- This app does not provide automatic cloud storage, accounts, server-side jobs, or multi-user job management.
- No external speech API key is needed. No paid provider is involved.

## Privacy

Video/audio content is processed in the browser and is not intentionally uploaded to a SpeechSync server. The speech model and FFmpeg code/model assets are downloaded from their respective CDNs. Do not upload private or sensitive recordings to a public website.

## Troubleshooting

- If the app cannot load FFmpeg, check that it is deployed over HTTPS and that `_headers` is present.
- If model loading fails, refresh and retry on a stable connection.
- If the phone tab reloads or crashes, use a shorter/lower-resolution video.
- If a codec is unsupported, try an MP4 encoded with H.264 video and AAC audio.
