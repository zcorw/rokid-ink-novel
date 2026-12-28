# Rokid Ink Novel (`rokid-ink-novel`)

[简体中文](README.zh-CN.md) | English

A standalone novel reader Agent for **Rokid Glasses**, built with `rokid-ink-pager`, `rokid-head-pointer`, `@zcorw/dochub-sdk`, and a lightweight **Cloudflare Worker (D1 + R2)** backend protected by a static `X-Api-Key`.

## Highlights

- **Instant Resume on Launch**: Opens directly to your last read novel, chapter, and exact UTF-16 offset (or opens the 2-column bookshelf on first use).
- **Head-Pointer Bookshelf & 100-Chapter Buckets**: 2-column novel card grid (`shelf`) and two-level chapter navigation (`≤100` chapters direct 7-column grid; `>100` chapters grouped into 4-column `100-chapter` buckets with asc/desc sorting, live chapter-title preview, 28px edge auto-scroll, and 800ms dwell click).
- **Chapter & Verse Model + Notion Clipping**: Novels are pre-structured into lossless chapters & verses (`[1]`, `[2]`, …) via `DATA_AGENT.md`, enabling exact UTF-16 reflow across custom viewports and multi-verse Notion clipping through DocHub.
- **Zero-Server Static Import Previewer**: Open `preview/import-preview.html` directly in any browser to inspect book metadata, audit chapter/verse UTF-16 offsets, browse 100-chapter buckets, and preview 480×352 Rokid pagination before uploading to Cloudflare.
- **Static `X-Api-Key` Protection**: Private Worker API access with zero login friction on glasses.

See [README.zh-CN.md](README.zh-CN.md) for full Chinese documentation and [DATA_AGENT.md](DATA_AGENT.md) for the AI book preprocessing protocol.
