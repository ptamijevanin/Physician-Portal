# Local Whisper server

Runs [openai/whisper](https://github.com/openai/whisper) on your machine. No OpenAI API key; audio stays local.

## Prerequisites

- Python 3.9–3.11
- [ffmpeg](https://ffmpeg.org/) on PATH (`choco install ffmpeg` on Windows)
- Enough disk/RAM for the model (`base` ≈ 1 GB)

## Setup

```bash
cd whisper-server
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
```

First run downloads the model weights (cached by Whisper).

## Run

From the project root:

```bash
npm run whisper:server
```

Health check: http://127.0.0.1:8178/health

## Models

Set `WHISPER_MODEL` before starting (`tiny`, `base`, `small`, `medium`, `large`, `turbo`). Default is `base`.

- Accents / accuracy: prefer `small` (or `medium` if you have a GPU)
- Speed on CPU: `tiny` or `base`

```powershell
$env:WHISPER_MODEL="small"
npm run whisper:server
```

Language is auto-detected unless the client sends a `language` form field.

## Run alongside the production app on Windows Server

The app already uses the open-source `openai-whisper` package; there is no need to clone the Whisper repository separately. Install the package and its dependencies on the same host as the built app. Install Python 3.9–3.11 and ffmpeg first, and make sure ffmpeg is on the system `PATH`.

From the app's project root on the server, create the environment and install dependencies:

```powershell
py -3.11 -m venv whisper-server\.venv
.\whisper-server\.venv\Scripts\python.exe -m pip install --upgrade pip
.\whisper-server\.venv\Scripts\python.exe -m pip install -r whisper-server\requirements.txt
```

Test the service in a PowerShell window:

```powershell
$env:WHISPER_HOST = "127.0.0.1"
$env:WHISPER_PORT = "8178"
$env:WHISPER_MODEL = "base"
.\whisper-server\.venv\Scripts\python.exe whisper-server\server.py
```

The first start downloads the selected model weights. Verify `http://127.0.0.1:8178/health` on the server. For production, run this command under an approved Windows service manager or startup task, using an account that can access the Python environment, ffmpeg, and the downloaded model cache.

In the existing Nginx `server` block that serves the app, add a same-host proxy so the browser continues using `/api/whisper`:

```nginx
location /api/whisper/ {
    client_max_body_size 25m;
    proxy_read_timeout 120s;
    proxy_pass http://127.0.0.1:8178/;
}
```

Keep the Python service bound to `127.0.0.1`; Nginx is the only network-facing route to it. The deployed page must also be opened over HTTPS with a certificate trusted by users' browsers. Plain HTTP (including `http://laumc-pportal:8085`) cannot access the microphone, even when Whisper is running correctly.