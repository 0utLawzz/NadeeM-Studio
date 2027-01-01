# Direct YouTube publishing adapter (local Studio)

## What is implemented

- The existing Step 4 account board can register a YouTube channel by its exact `UC…` channel ID. It does **not** create a separate rendering workflow: one final-approved real MP4 is reused by the existing same-brand fanout. Each destination gets independent caption, hashtags, title, visibility, category, made-for-kids choice and realistic altered/synthetic-media declaration.
- Google OAuth web-server authorization runs only from the authorized Studio admin session and origin. PKCE, a short-lived one-time state, a browser nonce, and a second explicit selection of the exact channel prevent connecting another account. Google must return exactly one channel matching the registered ID; the ordinary upload endpoint cannot choose an arbitrary channel ID. Refresh credentials are AES-256-GCM encrypted with the existing persistent Studio key; access tokens, Google authorization code and resumable upload URI are never returned to the client or logged.
- No scheduled timer sends externally. The existing global dry-run lock, final reel approval, account-specific current hash approval, dry-run check, duplicate-media guard and explicit live confirmation still apply. The live route refreshes and verifies channel identity immediately before atomically claiming the upload.
- Uses the official resumable media protocol (8 MiB chunks, exact acknowledged byte ranges). A timeout, server failure, mismatched response or ambiguous outcome stops further writes and requires manual external reconciliation, never an automatic retry or new session. Provider-specific acknowledged video IDs, actual visibility and upload status are recorded separately from Meta. If the provider returns a different visibility, or failure/unknown processing state, the record requires review and cannot be uploaded again. A stored ID is acknowledgment, not a claim that processing/public playback has completed.
- Read-only video status and basic views/likes/comments are available for acknowledged videos on the exact channel; missing values are null. This is YouTube Data API statistics, not an invented Analytics report. Full Analytics reports (watch time, retention, revenue) are not implemented; those have distinct permissions and service enablement.
- Studio disconnect deletes only its local encrypted credential, withdraws unpublished account approvals, and preserves publishing history. It does not revoke a Google OAuth grant that may cover another app/account. The channel owner can remove Studio's grant in Google Account third-party connections if desired. No unused external API data or analytics metrics are persistently stored.
- The adapter deliberately remains **unconfigured** unless the owner supplies an authorized Google OAuth project and credentials, and explicitly connects the intended channel. No live upload, OAuth consent or Google Cloud project setting change occurred during development.

## Setup (owner approval needed)

1. Select / create a Google Cloud project that the owner authorizes. Enable YouTube Data API v3. Review [YouTube API Terms](https://developers.google.com/youtube/terms/api-services-terms-of-service), [developer policies](https://developers.google.com/youtube/terms/developer-policies), [Required Minimum Functionality](https://developers.google.com/youtube/terms/required-minimum-functionality), and Google OAuth consent requirements. Production compliance/privacy notice/Google consent screen verification may be required; use only authorized test users while in testing mode. No policy agreement is accepted by the adapter.
2. Configure a Web application OAuth client. Add exact authorized redirect URI `APP_URL/auth/youtube/callback`, where `APP_URL` is the Studio's exact scheme/host/port. HTTPS required except local loopback dev. For the local dashboard currently bound to port 3188, the redirect would be `http://127.0.0.1:3188/auth/youtube/callback` only if APP_URL is that exact origin and Google has registered it. Never paste secrets into chat or the browser UI.
3. In the Studio's private server environment (not checked into Git) configure:
   - `YOUTUBE_CLIENT_ID`
   - `YOUTUBE_CLIENT_SECRET`
   - `APP_URL`
   - existing persistent `TOKEN_ENCRYPTION_KEY` (do not rotate it casually; existing Meta credentials depend on it)
4. Add a destination under the existing brand: platform YouTube channel, publisher Direct YouTube API, exact channel ID, posting slots. Begin Google connection; open the authorized Google link, choose the corresponding YouTube / Brand Account, and approve the requested access. Return to Studio, check authorization, confirm the exact discovered channel ID and title. Scope set: `youtube.upload` and `youtube.readonly` only. No Analytics or monetary scope is requested.
5. Keep hard dry-run lock on for the first connection and account approval test. First real upload later needs the user's explicit action on that account and visibility. Private test uploads are the lowest-risk; public/unlisted are not defaulted. Check actual uploaded/processed/visibility in YouTube Studio. The adapter avoids separately notifying subscribers during the upload. The platform determines Shorts classification and account feature eligibility; use the same vertical media and don't claim "Shorts posted" before verification.

## Current policy note (verified Jan 1, 2027)

Google's [Nov 2, 2026 revision](https://developers.google.com/youtube/data/revision_history) reverses the older July 2020 restriction: uploads from unverified API projects are no longer necessarily restricted to private mode under the default upload quota. This is **not** blanket permission to publish. Project OAuth verification, channel eligibility, availability, privacy settings, account limits and API terms still govern the transaction, and [additional quota requests can require a compliance audit](https://developers.google.com/youtube/data/guides/quota_and_compliance_audits). The adapter always sends the explicit approved privacy setting, reads the actual response, and flags differences. It does not attempt to circumvent restrictions.

## Endpoint contract

Same authenticated admin bearer and exact origin as existing routes. `GET /api/destinations/:id/youtube/status` returns safe connection state and redirect URI. `POST .../oauth/start` returns `{url,attemptId}`; callback `/auth/youtube/callback` verifies state/nonce and PKCE then returns a static completion page. `GET .../oauth/pending/:attemptId` exposes status and exact discovered channel ONLY to the originating admin session. `POST .../oauth/connect` needs `{attemptId,channelId,confirm:true}`; `POST .../disconnect` requires `{confirm:true}`.

For the existing `POST /api/destination-board/fanout` entry for YouTube, and `PATCH /api/destination-board/posts/:id`, include `youtube_metadata: {title,privacyStatus,categoryId,madeForKids,containsSyntheticMedia}`. Every field, plus caption/hashtags and actual render bytes, is covered by the account approval hash. The same existing approve/verify/publish endpoints are used; publish needs `confirm_live_publish:true`. No separate upload endpoint can bypass those checks.

Board entries contain `youtube_metadata` and `youtube_result` (provider video ID, channel ID, actual privacy/upload status, permalink and timestamps), null for non-YouTube. `GET .../videos/:postId/status` retrieves current provider status and statistics; this endpoint never writes externally. Do not report this as a real-time analytics dashboard.

## Sources and QA

- [Google OAuth web-server guide](https://developers.google.com/identity/protocols/oauth2/web-server)
- [channels.list](https://developers.google.com/youtube/data/reference/rest/v3/channels/list)
- [videos.insert](https://developers.google.com/youtube/data/reference/rest/v3/videos/insert)
- [resumable protocol](https://developers.google.com/youtube/data/guides/using_resumable_upload_protocol)
- [video resource metadata](https://developers.google.com/youtube/data/reference/rest/v3/videos)
- [YouTube Analytics reports and separate permissions](https://developers.google.com/youtube/analytics/reference/reports/query)
- `npm run test:youtube` is an isolated synthetic SQLite loopback app with mock Google HTTPS responses. It verifies real route guards, one-time OAuth flow, exact channel identity, credential encryption, independent account metadata approvals, dry-run lock, live consent, atomic claim, duplicate protection, uncertain outcomes, status and resumable protocol behavior. It never connects to Google nor uses production credentials or DB. `npm run lint` and `npm run build` verify code and UI.
