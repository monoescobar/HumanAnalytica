# Human Analytica media storage (R2)

The site and all source code stay in GitHub Pages. The dedicated R2 Standard bucket stores MP4 files only; source masters are retained separately.

## Active collection

The homepage plays Version 2. GitHub Pages serves the two release lists under `catalog/`. The frozen player at `/v1/` reads its own lists under `v1/catalog/`. Preserve the original R2 keys under `mobile/` and `desktop/` exactly as they are. Changing a file there would also change the archive.

## Artist workflow

- Finish and approve both orientations and an original score for each work. Share the score between the vertical and horizontal editions.
- Place the vertical MP4 in `v2/mobile/` and its horizontal partner in `v2/desktop/`. Include the lowercase title slug and first 16 lowercase hexadecimal digits of that file’s SHA-256 in each filename.
- Keep the same logical title in both catalog IDs, such as `mobile/the-sail.mp4` and `desktop/the-sail.mp4`. Each catalog entry carries the file size in bytes, its full SHA-256 as the playlist version tag and its matching `/video/v2/` URL.
- Verify both media URLs before updating the two lists together. Uploading a new MP4 alone leaves the homepage unchanged. Keep previously published keys intact.
- When a later version is ready, freeze the current player and its catalogs under `/v2/` before switching the homepage.
- Each browser and format maintains its own shuffled playback cycle. A video is marked played only when playback begins. It is not replayed in Flow until every currently available video has played, except when only one is available. Hold intentionally repeats the current piece.
- Keep sound embedded in each MP4. For streaming compatibility, produce H.264/AAC MP4 with fast-start metadata. Losslessly remux an existing MP4 with `ffmpeg -i input.mp4 -map 0 -c copy -movflags +faststart output.mp4`. Never overwrite source masters.

## Deployment
1. Activate R2 only with the account owner's approval, using the free included monthly allowances and the Standard storage class. No paid Workers plan is needed. Usage beyond included R2 allowances can be billed, so review account usage and budget alerts.
2. Use the existing private bucket `humananalytica-videos`. Upload only the verified MP4s.
3. Deploy `cloudflare/worker.mjs` with the existing VIDEOS binding. Keep the bucket private. The Worker provides read-only byte ranges for both releases and retains the legacy catalog routes for compatibility.
4. Verify live Worker health, both catalog counts, sample HTTP 206 and Content-Range, media autoplay, orientation, and sound on actual iPhone where possible. Set the verified HTTPS Worker origin in `media-config.js`. Merge only after these checks. The original website remains a rollback commit in GitHub.
5. Run `node tests/playlist.test.cjs` and `node tests/worker.test.mjs`. These test shuffle, addition/removal, resume, read-only routing, CORS and Range using simulated storage. They do not establish actual iPhone behavior or live Cloudflare deployment.

No credentials or private file paths are stored in this repository.

## Additional cutover gates
- Cold catalog requests abort after six seconds; test timeout and retry. Test a transient video failure and replacing a failed key with a different ETag in an already-open session. Check both Wi-Fi and cellular on a physical iPhone if available.
- Workers Free is separately capped at 100,000 requests per UTC day across the account. R2 budget alerts notify about costs; they are not a hard spend cap. Review account usage before enabling public delivery.

## Playback and accessibility
- Muted inline playback is the default. On browsers that reject native autoplay, or report Reduce Motion, the artwork can render its original MP4 frames in a canvas when WebCodecs is available. Reduced Motion skips nonessential interface animation. The moving artwork is the essential content; pause/resume remains inside Info (and via keyboard P), not on the artwork itself.
- Embedded MP4 audio starts after a real visitor gesture. No separate soundtrack assets are served. The canvas fallback is bounded, supports H.264 and device-supported HEVC, and falls back to a clearly labeled start control on devices that cannot autoplay or decode.
- `node tests/canvas-audio.test.mjs` covers delayed audio across fades, hidden tabs and mute.
