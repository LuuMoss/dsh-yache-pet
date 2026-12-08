# Contributing

Thanks for helping make Yache better!

## Before you start

- Read the [README](README.md) and check existing [Issues](https://github.com/LuuMoss/dsh-yache-pet/issues) / [Discussions](https://github.com/LuuMoss/dsh-yache-pet/discussions) to avoid duplicates.
- Bug reports: include plugin version, DSH version, GPU/CPU mode, and reproduction steps. For he-says-she-doesn't issues, set `DSH_YACHE_DEBUG=1` before launching DSH and attach the debug logs.

## Making changes

1. Fork the repository and create a branch from `main`.
2. Source layout: `src/` (host plugin + web client + settings schema), `engine/` (Python TTS worker + vendored engine), `runtime/desktop/` (Electron mini window), `assets/` (frame art — see `ASSET_LICENSE.md`, do not grow it casually).
3. No new heavy dependencies without discussion; the zero-command-line / zero-pip install promise is a hard constraint.
4. Validate before PR: `node --check src/index.js src/client.js src/settings.js` and a smoke run (wake → speak → she answers aloud).

## Conventions

- Keep release builds free of disk logging (everything debug goes behind `DSH_YACHE_DEBUG`).
- User-visible strings live in `locale/`; keep Chinese first.
- One stable code path per feature — no parallel fallback chains.

By contributing you agree your contributions are licensed under the repository's Apache-2.0 license.
