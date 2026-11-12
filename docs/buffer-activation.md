# Buffer activation (staging)

Status 2026-11-12: **prepared, not activated.** No Buffer key is configured anywhere, nothing has been read from a real
Buffer account, and nothing has been scheduled or published. Every step below that touches Buffer needs the owner's
explicit go-ahead; scheduling a real post needs a separate, explicit approval in chat as well as the in-app
double-confirmed approval.

## What already exists (tested with mocks and a Buffer GraphQL double)

- `BufferPublisher` (`packages/integrations/src/publishing.ts`): GraphQL at `https://api.buffer.com`, Bearer key;
  `channels`, `createPost` (custom-scheduled, `dueAt` in UTC), `post`, `posts`. Typed `MutationError` = rejected; 5xx or
  a lost answer on a create = **unknown outcome**, never retried blindly (Buffer has no idempotency key; the job looks
  for the post before creating again).
- Video posts attach `assets: [{ video: { url } }]`, the shape in Buffer's "create video post" example; Instagram gets
  `metadata.instagram = { type: "reel", shouldShareToFeed: true }`.
- The video URL is a **public copy of exactly the approved file** (bucket `factory-publication-assets`, unguessable
  path), made only after the double-confirmed publishing approval, and kept until the outcome is known plus grace,
  because Buffer **fetches the file at publish time** ("Buffer fetches the media when the post goes out ... hours or days
  later", developers.buffer.com/guides/hosting-media).

## New in this change

- **Video rules per network** (`VIDEO_RULES`, `packages/integrations/src/video-rules.ts`), values from Buffer's Help Center
  only; scheduling refuses a file that breaks them (tested, and proven to fail if the lookup is removed):

  | Network | Size | Duration | Other |
  |---|---|---|---|
  | Instagram | < 300 MB | 3 s - 15 min | 23-60 fps. Aspect stated inconsistently by Buffer (9:16 recommended / 0.01:1-10:1 vs 4:5-1.91:1): **not checked** |
  | TikTok | <= 1 GB | 3 s - 10 min | 23-60 fps, >= 360 px each side |
  | LinkedIn | <= 1 GB | not stated | Buffer transcodes to <= 720p |
  | X | <= 512 MB | 0.5-140 s | |
  | YouTube Shorts | <= 10 GB | <= 3 min | exactly 1:1 or 9:16 |
  | Facebook Reels | <= 1 GB | 3-90 s | 9:16, >= 540x960, 24-60 fps |

  All renders are MP4 / H.264 / AAC, 30 fps, 1080x1920 (Buffer: "Codec: H.264. This is the most important setting").
- **Delivery URL check** (`checkDeliveryUrl`): after the public copy is made and before Buffer is called, the URL is
  fetched exactly as Buffer will (no credentials, redirects not followed): HTTPS, 200/206, `video/mp4`, exact byte size,
  starts with an MP4 `ftyp` box, no signature/token in the URL. Any problem deletes the copy and stops.

## To activate on staging (owner actions)

1. Create a Buffer API key in the Buffer account that owns the channels (developers.buffer.com). It acts on the **whole
   account**; there is no per-channel scope. Store it only as a Sensitive Vercel variable.
2. Vercel Preview, branch `staging-suite-harness-fixes` only: `BUFFER_API_KEY` (Sensitive) and
   `AAF_PUBLISHING_WORKSPACE_ID` = the one workspace allowed to publish. Without the workspace id the config check keeps
   publishing off. Production stays untouched.
3. Publishing -> "Read channels from the provider": a read-only `channels` query. Check that the real GraphQL answer has
   the fields the adapter reads (`id name displayName service timezone serviceId isDisconnected`) and record the raw
   `Post.status` values the first time a post exists (they are kept raw today because they were never seen live).
4. Delivery test without publishing: approve a video, then run `checkDeliveryUrl` against its public copy (the
   scheduling flow does this automatically; it can also be run alone). Then revoke the copy.
5. Scheduling: first with the mock (`AAF_PUBLISHER_FIXTURES=1`, local only). A real scheduled post only after an explicit
   go-ahead in chat naming the channel, time and video.

## Not verified

- `VideoAssetInput`'s full field list (Buffer's reference page summarises it; only `url` and `metadata.thumbnailOffset`
  are documented in examples).
- Whether Buffer checks a video URL at create time (it does for images: "Failed to fetch image dimensions").
- Whether the API path transcodes like the composer upload path.
