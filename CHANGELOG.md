# Changelog

Dates are when a change reached `main` (and so pipeline-os.vercel.app).

## 0.1.0, 2026-12-22: public preview

The first public version.

- **Kernel:** typed pipes between sandboxed worker apps, with the type check before anything runs, lineage on every output, flow control between steps, `ps` and `kill`, and kernel-fetched, hash-checked assets.
- **Vault:** IndexedDB items and OPFS files, a lineage graph, and a family-tree view.
- **Stream to Shorts:** `transcribe` (Whisper base.en or tiny.en, on WebGPU or the CPU), `highlights`, `cut-shorts` (WebCodecs), `caption` (burnt-in, word by word) and `export` (a ZIP of MP4s, .srt files and clips.csv). There is also an AAC fallback for browsers without an AAC decoder.
- **Shell:** the patch bay, a rack of modules drawn from the patch as you type. Jacks are coloured by type, cables show on hover, and a refused patch is drawn in red. There are light and dark themes and a phone layout.
- **Hosting:** Vercel, with the worker CSP header.

Known gaps (never measured): WebGPU speed on a real laptop GPU, `highlights` on formats other than talking-head videos, and whether Opus-in-MP4 clips upload cleanly to YouTube, TikTok and Instagram.
