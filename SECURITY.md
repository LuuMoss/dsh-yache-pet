# Security Policy

## What this plugin touches

- **Core voice loop is fully local**: wake-word listening, SenseVoice transcription
  (DSH built-in) and Qwen3-TTS synthesis never leave your machine. No credentials read.
- **Optional network features**:
  - Balance broadcast — reads `DEEPSEEK_API_KEY` from the environment and calls
    `api.deepseek.com`; **off by default**, hidden for local-only users.
  - Weather reaction — calls a public weather endpoint (network only, no credentials);
    can be turned off in settings.
- **Downloads**: embedded Python, pip, Qwen3-TTS GGUF models and the CUDA pack are
  fetched from python.org / npmmirror / huggingface.co (hf-mirror fallback) /
  GitHub Releases. Every binary download is pinned to an expected byte size, and
  engine downloads verify SHA-256 before use.

## Privacy

- Speech never leaves your machine except through whatever model provider your
  current DSH session already uses — the plugin adds no telemetry and no third-party upload.
- Cloned voice references you record stay on your disk
  (`%LOCALAPPDATA%\dsh-yache-pet\voices\`).

## Reporting a vulnerability

Open a [security advisory](https://github.com/LuuMoss/dsh-yache-pet/security/advisories/new)
or a private contact via [Discussions](https://github.com/LuuMoss/dsh-yache-pet/discussions).
Please avoid public issue reports for unfixed vulnerabilities.
