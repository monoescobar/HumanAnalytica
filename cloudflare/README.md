# Human Analytica media storage (R2)

The site and all source code stay in GitHub Pages. The dedicated R2 Standard bucket stores MP4 files only; source masters are retained separately.

## Artist workflow
- Upload vertical MP4s to the bucket folder **mobile/**.
- Upload horizontal MP4s to **desktop/**.
- Replace an existing file by uploading a new file at the same key, or remove a file from R2 to remove it from the public catalog. Keep the local original before deletion.
- File names can be descriptive or numbered; there is no count constant to edit. The read-only catalog is refreshed automatically (up to about one minute while playing; reload also refreshes it).
- Each browser and format maintains its own shuffled playback cycle. A video is marked played only when playback begins. It is not replayed in Flow until every currently available video has played, except when only one is available. Hold intentionally repeats the current piece.
- Keep sound embedded in each MP4. For streaming compatibility, produce H.264/AAC MP4 with fast-start metadata. Losslessly remux an existing MP4 with `ffmpeg -i input.mp4 -map 0 -c copy -movflags +faststart output.mp4`. Never overwrite source masters.

## Deployment
1. Activate R2 only with the account owner's approval, using the free included monthly allowances and the Standard storage class. No paid Workers plan is needed. Usage beyond included R2 allowances can be billed, so review account usage and budget alerts.
2. Create the dedicated private bucket named `humananalytica-videos`; use folders `mobile/` and `desktop/`. Upload the verified video library. Do not upload code, credentials, or unrelated assets to this bucket.
3. Deploy `cloudflare/worker.mjs` with its binding VIDEOS pointing only to this bucket. The Worker allows read-only catalog/MP4 requests for those folders; no public writes, and CORS allows the Human Analytica artwork site. Keep the public bucket endpoint disabled; the Worker gives normal range responses and can serve the embedded sound with Web Audio.
4. Verify live Worker health, both catalog counts, sample HTTP 206 and Content-Range, media autoplay, orientation, and sound on actual iPhone where possible. Set the verified HTTPS Worker origin in `media-config.js`. Merge only after these checks. The original website remains a rollback commit in GitHub.
5. Tests: `node tests/playlist.test.cjs` and `node tests/worker.test.mjs`. These test shuffle, addition/removal, resume, read-only routing, CORS and Range using simulated storage. They do not establish actual iPhone behavior or live Cloudflare deployment.

No credentials or private file paths are stored in this repository.

## Additional cutover gates
- Cold catalog requests abort after six seconds; test timeout and retry. Test a transient video failure and replacing a failed key with a different ETag in an already-open session. Check both Wi-Fi and cellular on a physical iPhone if available.
- Workers Free is separately capped at 100,000 requests per UTC day across the account. R2 budget alerts notify about costs; they are not a hard spend cap. Review account usage before enabling public delivery.

## Playback and accessibility
- Muted inline playback is the default. On browsers that reject native autoplay, or report Reduce Motion, the artwork can render its original MP4 frames in a canvas when WebCodecs is available. Reduced Motion skips nonessential interface animation. The moving artwork is the essential content; pause/resume remains inside Info (and via keyboard P), not on the artwork itself.
- Embedded MP4 audio starts after a real visitor gesture. No separate soundtrack assets are served. The canvas fallback is bounded, supports H.264 and device-supported HEVC, and falls back to a clearly labeled start control on devices that cannot autoplay or decode.
- `node tests/canvas-audio.test.mjs` covers delayed audio across fades, hidden tabs and mute.
