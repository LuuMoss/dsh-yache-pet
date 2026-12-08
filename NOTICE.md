# Notice

Yache Pet (dsh-yache-pet) — DeepSeek Harness local voice desktop-pet plugin
Copyright 2026 LuuMoss (Xiaoya)

This product bundles third-party code and assets, credited below.

## vendor/faster_qwen3_tts/

Vendored from [faster-qwen3-tts](https://github.com/andimarafioti/faster-qwen3-tts)
by Andres Marafioti, MIT License. Real-time Qwen3-TTS inference using CUDA graphs.
Locally adapted: streaming CUDA-stream abort and model-dir plumbing adjusted for
this plugin's zero-disk playback pipeline (engine/dsh_worker.py).

## vendor/qwentts_cpp/lib/*.dll

The engine DLLs (`qwen.dll`, `ggml.dll`, `ggml-base.dll`, `ggml-cpu.dll`) are
compiled from the `qwentts.cpp` engine (MIT License, "The omnivoice.cpp authors",
upstream [ServeurpersoCom/qwentts.cpp](https://github.com/ServeurpersoCom/qwentts.cpp)),
same pinned build lineage as the sibling Hermes plugin
[LuuMoss/yache-local-voice](https://github.com/LuuMoss/yache-local-voice)
(upstream commit `6fae92914045cd83364d2845ceaa0f7969727319`, ggml submodule
`40e16e4a814f7fe851a0c486fb9e8c722e957830`; full sources and SLSA attestation live
in that repository).

The CUDA accelerator pack (`yache-cuda-windows-x64.zip`, 768,440,698 B) is downloaded
from the **same** Releases shelf of LuuMoss/yache-local-voice (tag v0.1.1). It bundles
NVIDIA redistributable DLLs (`cudart64_12.dll`, `cublas64_12.dll`, `cublasLt64_12.dll`)
under the NVIDIA CUDA Toolkit License Agreement (redistributable components).

## Qwen3-TTS model weights

The Qwen3-TTS GGUF model files (Hugging Face
[Serveurperso/Qwen3-TTS-GGUF](https://huggingface.co/Serveurperso/Qwen3-TTS-GGUF),
mirror hf-mirror.com) are made by the Qwen team (Alibaba) under the Apache-2.0
license and are downloaded by the user through the panel's download wizard.
They are **not** part of this repository.

## STT & wake word

Transcription and wake-word detection use DSH's own built-in SenseVoice;
nothing about them is bundled here (no extra model download).

## Art & sound assets (assets/)

Frame art and sounds are reused from the community pet
[PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet) (MIT License).
See `ASSET_LICENSE.md` and `assets/dsh-pet-LICENSE.txt`. 45 action frame
directories (10,202 webp frames, ~157 MB), 46 action labels in `assets/actions.json`.

## Electron desktop window

The mini window runs in a separate Electron process loaded from
`~/.dsh/electron/electron.exe` (or `DSH_YACHE_ELECTRON` / `DSH_PET_ELECTRON_PATH`).
Electron itself (MIT License) is not part of this repository.
