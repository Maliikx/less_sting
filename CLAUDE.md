# Less Sting: context for Claude Code

Internal Next.js 16 (App Router, React 19, TypeScript, Tailwind, react-hook-form + zod) tool. Employees list game accounts
(~100/day, target ~300/day) on the GameBoost marketplace, all manual delivery. Every listing is logged to a Google Sheet.

## Deployment (online-first, no host machine)
- Runs on **Vercel Pro** (Hobby is non-commercial only) from a private GitHub repo. Every PR gets a Vercel preview deployment; test there.
- Secrets live in Vercel environment variables (and `.env.local` for local dev only). Never commit `.env.local`.
- **Serverless: module-level memory is NOT reliable.** Each request may hit a fresh instance; nothing in a `Map`, a class field or a
  module variable survives between requests or is shared between instances. Anything that must persist (AI cooldowns, daily token
  counters, dead-check results, cron cursor) goes through the persistent `StateStore` (`lib/state`, plan step 3):
  the sheet's own tab `LS_STATE` (env `STATE_SHEET_TAB`; KEY | VALUE json | UPDATED_AT | EXPIRES_AT). The store creates that tab,
  only ever reads/writes inside it, and refuses a same-named tab it did not create. The other tabs (Sheet1, Example, stats, backup)
  are never edited by it (user rule). Last-write-wins, no locks: fine for cooldowns/counters, not for anything that needs a lock.
  `AiClient` syncs cooldowns and daily token counts through it (checked live: two instances share a cooldown).
  The lot-id duplicate cache in /api/ai/prepare stays a 30 s per-instance read cache of the main sheet on purpose (sheet = truth).
- Function time limits apply: long jobs (probe, dead-check scan) run in small chunks driven by the browser or by cron with a cursor.
- GOOGLE SHEETS QUOTA (live 2026-12-17, preparing 50 offers: "Quota exceeded ... 'Read requests per minute per user'", ~60
  reads/min per service account): every LS_STATE get/set used to re-read the whole tab. Now (1) SheetStateStore and
  SheetDefaultImageStore keep a short per-instance read cache (15 s / 30 s; own writes stay visible; other instances' writes
  show up after the cache time); (2) the googleapis sheets client has a retryConfig (lib/sheetsRetry.ts): a 429 is waited out
  (5, 10, 20, 30 s) for any method (nothing was written), 5xx / no answer retried only for reads. Checked against a fake
  server with the real googleapis client (tests/sheetsRetry.test.ts).

## Sheet layout (first tab, row 1 headers)
A LINK, B PRICE (number or xN), C EMPLOYEE, D TITLE (duplicate check), E NOTE, F CREATED_AT (Cairo time),
G GB_OFFER_ID, H GB_STATUS, I EXTERNAL_ID, J GB_PRICE_EUR, K GAME, L GB_UPDATED_AT. Rows are never deleted; deleted offers get `deleted` in H.
2000+ old rows have no GB id (match them by title).

## Goal being built
Employee gives: FunPay single-offer link + price (number or multiplier) + seller code. The app reads the page, translates Russian to English,
removes banned words (instant/auto delivery, guarantee, warranty, personal account, FunPay/other site names, refund, seller advertising,
contacts), collects images and game fields, checks duplicates and dead ("offer not found") offers, and lists on GameBoost. Dead/duplicate
offers are offered for bulk deletion after confirmation. Reliability over speed: anything uncertain is flagged for a human, never guessed.

## Decisions already made (do not re-open without asking)
- AI: free hosted models through an OpenAI-compatible chain (Groq first, Gemini fallback, optional local Ollama). Set by `AI_PROVIDERS`. No paid Anthropic API.
- Rules first, AI last (cost): duplicate by lot id -> fetch (dead/blocked stop here) -> regex cleaning -> FunPay params -> ONE AI call only if Russian or fields missing -> re-clean + violation check.
- AI field values need a quote that exists in the source; enum/number checked in code.
- Required game fields not found: fill the LOWEST value (integer = min, list = first option, boolean = false) and report it (`defaulted`);
  such offers are LISTED IMMEDIATELY, but highlighted in the UI and logged to the sheet.
- Price: read as-is from the page, no currency conversion; multiplier (`x2`, `1.75x`, `*2`) = source price x factor.
- "Blocked" or timed-out source pages are never treated as dead. Dead = two `not_found` results at least 24 h apart; stop the scan if an abnormal share is not_found.
- Capacity target ~300 listings/day: keep tokens low (cascade, trim, cache), keep the provider chain.
- Source adapters in `lib/sources`, destination adapters (GameBoost only for now).
- **Eldorado (UN-PARKED by the user 2026-12-01): a second DESTINATION next to GameBoost.** Goals: list on Eldorado and/or
  GameBoost from Batch listing; handle each site's game details; work around Eldorado's 5-image limit; handle each API's rules.
  Facts (support.eldorado.gg/en/articles/16127288): verified sellers only; Client ID + Client secret (Dashboard > Seller API, max 2,
  expire 1-365 days) -> POST https://www.eldorado.gg/api/authentication/seller/token JSON {clientId, clientSecret} -> 15-min
  Bearer token; offers can be created/updated/paused/resumed/deleted; "What you can't do: ... Offer images"; NO TEST ENVIRONMENT
  (every call is live). Account offers: title <= 160, description <= 2000, up to 5 images (JPEG/PNG/HEIC <= 10 MB), price in USD,
  game-specific Offer Details. Order endpoints move to api/v1/... by 2026-12-11 (use v1 paths for anything new).
  Swagger (eldorado.gg/swagger/seller/index.html) needs auth: fetched read-only via /eldorado (`lib/destinations/eldorado`).
  Env: ELDORADO_CLIENT_ID, ELDORADO_CLIENT_SECRET (Vercel only). No offer code until the spec is read.
  Login checked on the preview 2026-12-01: OK. Swagger JSON is 403 even WITH the API token (needs a browser login); /eldorado also
  tries the newsletter's seller-api-eligibility / seller-api-docs endpoints (GET).
  DECIDED (user 2026-12-01): Eldorado price = the SAME price/multiplier as GameBoost (USD), and the >= 150 round-up rule applies too.
  SPEC RECEIVED 2026-12-01 (user pasted the Swagger JSON). Account offers: POST /api/v1/account-management/me/offers,
  body { details: { offerTitle, mainOfferImage, offerImages[], description, guaranteedDeliveryTime (enum Minute5..Day100;
  never Instant/Automated), pricing { quantity 1, minQuantity 1, pricePerUnit { amount, currency "USD" } }, hasOriginalEmail },
  augmentedGame { gameId (string), category "Account", tradeEnvironmentId?, offerAttributes [{ id }] }, accountDeliveryDetails? (auto
  delivery: never sent) }. No state field: a new offer is probably ACTIVE at once -> "draft" = create then PUT .../{id}/pause.
  Also: PUT/DELETE .../me/offers/{id}, PUT .../{id}/pause|resume|price, GET .../me/offers?searchQuery= (duplicate/recovery lookup).
  Images are URL objects {smallImage, largeImage, originalSizeImage}; there is NO upload endpoint, so whether outside links
  (postimg, FunPay) are accepted is UNKNOWN until one live test. No game/attribute library endpoint in the spec: ids are learned
  read-only from existing offers / the CSV template (/eldorado "Look at Eldorado data"). Spec marks a header `swagger:
  "Swager request"` as required on every call (looks like a Swagger artifact; reads are tried without it first).
  Built (pure, tested, NOT wired to any POST yet): lib/destinations/eldorado/offer.ts (buildAccountOffer: 160/2000 limits,
  5 images, delivery time rounded UP, seller tag, rounded USD price), explore.ts + GET /api/eldorado/explore (read-only).
  FOUND 2026-12-02 (user's own manual test offer, game 73 = Raid Shadow Legends, + public listing read from the container):
  images on EVERY offer are Eldorado-hosted FILE NAMES ("<userId>_Offer_<time>_<n>Small.png"), uploaded via the website; main image
  + up to 4 offerImages. Game details come back as `attributes`: Select (field id e.g. raid-shadow-legends-level, value id
  level-05) and Numeric (raid-level-numeric, value, units). The public listing needs category=Account with gameId.
  (2026-12-02 testing phase: every Eldorado offer was paused at once.) CHANGED BY USER 2026-12-03: Eldorado follows the same
  "Create as draft / List immediately" choice as GameBoost: draft = created then PAUSED (EldoradoClient.create(body, pause));
  List immediately = left on sale (result.listed). /auto has a yellow "Eldorado:" box with List now (resume) / Pause for
  created Eldorado offers (confirmation; POST /api/eldorado/pause {offerId, action}).
  /eldorado: Pause button for our Active offers (confirm) + one "test offer" form (create -> pause -> read back) to learn
  whether outside image links / reused Eldorado file names / which attribute shape are accepted.
  Test 2026-12-02: create without details -> 400 "Required attribute 'Energy' is not set." (details are required per game).
  USER (2026-12-02): Eldorado must work like GameBoost: employee enters ONLY link + price + seller, the app does the rest.
  FOUND in Eldorado's own website code (public, checked live): GET /api/library?locale=en (all games; Account games by
  gameName/synonymNames), GET /api/library/{gameId}/Account/attributes/offers?locale=en (details: Numeric min/max/units/
  isRequired, Select selectValues/isMultiselect/isRequired). The website sends offerAttributes as
  [{ id, type: "Select", values: [valueId] } | { id, type: "Numeric", value }], and uploads images with
  POST /api/files/me/Offer (multipart field "image") -> stored image object. UNVERIFIED: whether that upload accepts the
  Seller API token (support says "can't: offer images"); if refused, the row fails with the HTTP status (no guessing).
  BUILT: /auto "Publish to: GameBoost | Eldorado | Both" (lib/auto/rows.ts publishTargets; the two sites are tracked separately
  per row). POST /api/auto/eldorado -> publishToEldorado (lib/destinations/eldorado/destination.ts): game = remembered pick
  (LS_STATE gamemap:eldorado:<funpayCategoryId>) or exact name/synonym match, else the row asks once (dropdown);
  duplicate = same title among our Eldorado offers (not created again); details filled from the FunPay params
  (library.ts fillAttributes: numbers converted to K/M, list option from the number's range or matching text; required and
  missing -> lowest value, reported); first 5 images downloaded and uploaded; create -> pause; logged to the sheet's OWN tab
  ELDORADO (env ELDORADO_SHEET_TAB; LINK|PRICE|EMPLOYEE|TITLE|NOTE|CREATED_AT|ELD_OFFER_ID|ELD_STATUS|GAME).
  Library/details are cached per instance for 1 h (a read cache only).
  USER (2026-12-02): offers must be PREPARED to Eldorado's requirements too, mainly the game details; UI colours: Eldorado =
  YELLOW, GameBoost = BLUE. BUILT: when Eldorado/Both is chosen, /auto calls POST /api/eldorado/prepare (public library only,
  no login) per row -> row.eldoradoPrep { game, specs, attributes, defaulted } (prepareForEldorado). The row details show a
  yellow "Eldorado" panel: Eldorado's checks (lib/auto/eldoradoChecks.ts: details valid, lowest-value ones, title > 160,
  description > 2000, > 5 images, delivery mapped to the next longer option, no images) and EVERY detail of the game as an
  editor (number box / option list; required *, defaulted ones orange). The Game column shows the GameBoost game in blue and
  the Eldorado game in yellow (or a one-time picker). Only rows with eldoradoPrep ok can go to Eldorado; Publish sends the
  reviewed details and the server re-checks them against Eldorado's current spec (validateAttributes) before creating.
  LIVE 2026-12-02: the image upload WORKS with the Seller API token. POST /api/files/me/Offer answers
  { localPaths: ["/offerimages/<f>Small.jpeg", "/offerimages/<f>Large.jpeg", "/offerimages/<f>Original.jpeg"] }; offers store the
  bare file names (uploadedImage() strips the folder). USER: Eldorado account offers only offer delivery 20 minutes or 1 day ->
  own setting on /auto (yellow, next to Publish to; default 1 day; server accepts only Minute20/Day1), independent of the
  GameBoost delivery time.
  LIVE TEST 2026-12-03 (11 offers: 8 Apex Legends, 3 Brawl Stars, read from the container): all pages read; Eldorado game matched
  for all (Apex 33, Brawl Stars 56). Found + fixed: (1) album links written without https ("imgur.com/a/k5dmYEB") were missed
  (externalMediaLinks); (2) Eldorado details were mostly lowest values because FunPay params are thin -> fillAttributes also
  reads the title/description ("354 Legendary Skins", "10 Heirlooms", "Level 636"; same line; only when every mention agrees;
  plain-space thousands are NOT joined) and pairs list/number details by base name ("Heirloom" ~ "Heirloom Count");
  range gaps ("10K-19K" / "20K-29K") go to the lower option. Still lowest value (not on the page): Exotic Shards; Brawl Stars
  Gems/Buffies/Skins/Rank/Hypercharge ("29 HYPERS" is not matched: no synonyms).
  USER: imgur screenshots ARE used for Eldorado (downloaded + uploaded; GameBoost keeps the imgur flag): prepare keeps
  `imgurUrls` (page + linked imgur albums); rows.ts eldoradoImages/eldoradoBlockers/canEldoradoRow: an imgur-only offer or one
  without a GameBoost game can still go to Eldorado (eldoradoItemOf; the server request accepts no GameBoost game / imgur).
  /api/eldorado/prepare also download-checks the first 5 images (checkImage: HTTP + JPEG/PNG/HEIC) -> shown before Publish.
  The container's network blocks imgur.com and sfunpay.com (env change refused), so image downloads are verified only on Vercel.
  UI (user: suit both APIs): /auto review table = offer | price | images | GameBoost lane (blue) | Eldorado lane (yellow);
  each lane = that site's own status, game, id and message (lib/auto/lanes.ts, pure + tested); a per-site summary bar;
  Publish button says how many go where; GameBoost-only actions grouped in a blue box; row details = shared text/images on
  the left, a yellow Eldorado panel and a blue GameBoost panel on the right.
  USER 2026-12-03: "29 HYPERS" = Hypercharge -> DETAIL_SYNONYMS in library.ts (hypercharge: hyper(s); trophies: cups;
  brawlers: fighters; heirloom: relic(s); legendary skins: legendaries), used for text and FunPay labels; add words there.
  USER 2026-12-03: screenshots only on imgur AND Eldorado's image check accepts them -> GameBoost gets the game's DEFAULT image
  (DEFAULT_IMG), marked ("default on GB" badge, warn flag, sheet NOTE "default image (real screenshots only on imgur, used on
  Eldorado)"); Eldorado still uploads the real imgur screenshots (rows.ts defaultForImgurPatch / imgurAcceptedByEldorado;
  prepare returns `gameDefaultImage` for imgur rows without applying it). No default image set -> asked once per game.
  5-IMAGE LIMIT (user chose option A, 2026-12-03): up to 5 screenshots -> all as they are; more -> pictures 1-4 as they are and
  picture 5 = ONE collage (lib/destinations/eldorado/collage.ts, sharp; grid 2x1 / 2x2 / 3x3 of 800x450 cells, every screenshot
  whole/letterboxed, JPEG q85) of the next up to 9, uploaded to Eldorado like any picture; beyond 13 left out (warning).
  offer.ts eldoradoImagePlan is shared by the server and the page. sharp is now a direct dependency (was only Next's).
  Collage refused -> the offer still goes out with pictures 1-4 and says why.
  USER 2026-12-03: when the pictures differ per site (collage, default image on GameBoost for imgur offers) the row details show a
  blue "GameBoost pictures" row and a yellow "Eldorado pictures" row (collage shown as a mini grid "collage of N"); the Images
  column shows "GB n / ELD n (collage)" (lanes.ts siteImages).
- If FunPay blocks the server: never loop faster or rotate addresses. Plan A slower + backoff + cache; Plan B capture HTML in the employee's
  browser and send it to the app; Plan C paid fetching service (ask before spending money).

## What exists (slice 1, prepare-only; nothing new publishes or writes the sheet)
lib/sources (FunPay adapter), lib/cleaning, lib/ai (provider chain + extract), lib/gameFields.ts, lib/gameProfile.ts, lib/probeRequired.ts,
lib/pipeline/prepare.ts, app/api/ai/prepare/route.ts, scripts/probe-funpay.ts, tests/ (offline tests: `npm test`).
Existing app (do not break): `/` offers form, `/manage` (dead-link check), `POST /api/offers` (creates on GameBoost, 422 retry, sheet logging,
duplicate-title check), signed session cookie, `proxy.ts` auth for all `/api` routes except `/api/login` and `/api/gameboost/sync`.

## FunPay facts (checked against real pages, plan steps 1-2; samples in tests/fixtures/real)
- FunPay does NOT block Vercel: preview probe of 22 links = 16 ok / 6 not_found / 0 blocked.
- `/en/` pages show FunPay's own English translation of Russian offers, so the AI translation step is rarely needed.
- Category + id come from the page's back link (`/lots/<id>/`, e.g. 346 = PUBG Mobile Accounts); game = category minus "Accounts".
- Images: full-size = the `href` of `a.attachments-thumb` (the background-image is a thumbnail). About 1 in 3 offers has no gallery and
  links an album/video in the description instead (postimg, imgur, YouTube): listed in `externalMedia`.
  DECIDED: flag these AND try the album (`lib/sources/media.ts`, max 2 albums per offer). postimg images are used (flag `album_images`
  for review); imgur images are found but GameBoost refuses imgur, so they are not used: "add images by hand" (user decision, no re-hosting). Checked on the Vercel preview 2026-11-18: postimg gallery -> 10 images used; imgur album -> 2 found, not used.
  GameBoost needs at least one image: no images = needs review, never listed.
- Price: the buy form lists payment options per currency (`data-cy`); which currencies appear depends on the visitor.
  DECIDED: price = what a buyer pays in USD (cheapest USD option). No USD on the page = no price + warning, never another currency.
  `data-factors[0]` is the seller's own price (~7% lower), kept as `sellerPrice` for information only.
  The `/` form's link preview uses the same USD price for FunPay links (user OK'd this change to `/`; images there unchanged).
- Dead offer = HTTP 404 with heading "Offer not found". Only the status/heading counts, never the description text.
  /manage REWORKED (user 2026-12-31: the link check "fails to most offers"; add bulk select / remove / draft with status
  and date filters): the old check prepared everything in ONE 60 s request (all GameBoost offers + the sheet) and opened
  30 links per call 6 at a time with a full page download; it also matched "offer not found" anywhere in the text.
  Now: /manage loads ALL offers of the chosen statuses (GET /api/gameboost/offers?perPage=100, sheet read cached 30 s,
  sheet join by GB id / external id / else a UNIQUE title: lib/manage/offers.ts sheetIndex) and filters in the page
  (status chips, created-from/to dates, seller, FunPay-link result, text; filterOffers). Bulk: tick / select all shown /
  select not found -> List (drafts), Move to draft (listed), Delete (editable, no orders), each behind a confirmation box
  (bulkTargets). "Check FunPay links" works on the ticked offers or all shown: POST /api/gameboost/check-links
  {action:"check"} 20 per call, 4 at a time (lib/manage/linkCheck.ts: canonical FunPay /en/ page; dead only on 404/410 or
  the "Offer not found" HEADING; an open page is not downloaded; 403/429/5xx/timeout retried after 2 s and 5 s, never dead;
  the page pauses 8 s when FunPay slows down); then a second pass re-checks unopened links and CONFIRMS each dead one.
  Checked live from the container: 18 real links in ~1.3 s, same answers as before (5 dead).
- `npm run probe:funpay` works again; `npx tsx scripts/parser-report.ts [dir]` measures the parser on saved pages offline.

## Batch listing UI (plan step 4, decided with the user)
- Employees list 10-20 offers at a time, each seller for themselves. `/auto`: the SELLER is chosen ONCE at the top (remembered),
  with "Offers submitted today: N" under it (same /api/offers/count as the / tab; refreshed on seller change and after publish);
  each row has only offer link + price (number or multiplier). Plus price for all, +10 rows, "paste many links" (`link [price]`).
  Settings next to the publish buttons (remembered per browser): delivery time + unit, default description, delivery instructions,
  "Create as draft" / "List immediately". The page shows 4 steps (offers, prepare = read + clean, review, publish).
- Duplicates are checked by TITLE ONLY (user decision): the page's original title and the cleaned title vs the sheet TITLE
  column, and vs earlier offers in the batch. The page is read first (no AI is spent on duplicates). The same link twice is NOT
  blocked: it is read again and caught by its title. Rows are keyed by their own row id (not the lot id).
- No description at all -> the description is just the seller tag `#<seller>-<last 8 chars of the link>` (same tag POST /api/offers
  appends to every listing, so it appears once). User asked for "last 6 digits": switching the tag everywhere would change `/` too (asked).
- The review table shows each cleaned title and, under it, the original with removed words struck through (`lib/auto/diff.ts`).
- Offers with no images: the user sets a DEFAULT IMAGE per GameBoost game once (link, not imgur), stored in the sheet's own tab
  `DEFAULT_IMG` (GAME_ID | GAME_NAME | IMAGE_URL | UPDATED_AT; env DEFAULT_IMG_TAB; same own-tab guard as LS_STATE, `lib/state/ownTab.ts`).
  Later offers of that game without images use it automatically (warn flag `default_image`, sheet NOTE "default image").
  USER 2027-01-01: tab "Default images" (/images, app/images) lists every game's default image with a preview, flags
  bad ones (web-page link such as a Google Play page, imgur, picture that does not load) and saves/replaces them through
  /api/auto/default-image (same server checks), so nobody opens the sheet. No delete (the store has none).
- Speed: page reads START >= 1.5 s apart (shared gate) but up to 3 offers are in flight, so AI calls overlap the next read; 8 offers
  per prepare call; game field specs cached in LS_STATE for 24 h; publish sends 5 per call; existing-offer lookups run in parallel.
- One compact table to review (status, cleaned title, price, images, game; badges for defaulted fields / removed text), details expand
  on click. Buttons act on ticked rows and show counts: Publish (ready rows), List now (drafts), Back to draft (listed), Delete
  (created offers; confirmation; uses the existing DELETE route that refuses sold/ordered offers and marks the sheet row `deleted`).
  Selection rules are pure + tested in `lib/auto/rows.ts`. The existing `/` form stays as it is.
- BUILT (step 4): `/auto` page, `lib/auto/*` (lines parser, prepareBatch = one page at a time 1.5 s apart, game resolution, review
  re-check), `POST /api/auto/publish` -> `lib/destinations` (DestinationAdapter; GameBoost adapter calls the EXISTING
  `POST /api/offers` handler in-process, one request per seller+game). Server re-checks images + banned words before publishing.
- TESTING PHASE: the page defaults to "Create as draft"; the user can switch to "List immediately" (server only lists on a literal
  `listNow: true`). Steps 0-4 were merged to `main` and are LIVE on less-sting.vercel.app (2026-11-21). New work: a branch + PR,
  tested on its Vercel preview, merged only when the user says so. Previews should use a COPY of the sheet (Preview-only
  `GOOGLE_SHEET_ID`) so test publishes don't land in the real Sheet1.
- Long actions (prepare/publish on /auto, /probe, the /manage link check and bulk actions) show a floating progress toast
  (`components/progressToast.tsx`, bottom-right, visible while scrolling).
- Game: FunPay category -> GameBoost game by exact unique name, else the user picks once per category; remembered in `LS_STATE`
  (`gamemap:funpay:<categoryId>`). Rental offers ("Offer type: Rent"/"Аренда") are flagged and cannot be published.
- Sheet NOTE for auto rows: `auto · defaulted: <fields> · album images`.
- PRICE ROUNDING (user decision 2026-11-22): final GameBoost price >= 150 is rounded UP to the next multiple of 5
  (1223.22 -> 1225, 324 -> 325, 556 -> 560); under 150 unchanged (`lib/auto/pricing.ts`). Applied in prepare, in review edits
  and authoritatively on the server at publish (it then sends the rounded number; sheet NOTE "price rounded A → B (input x2)").
  The review shows a "rounded ↑ from A" badge.
- AI limit toasts: on a 429 the AI client tells a DAILY quota (TPD/RPD, "per day") from a per-minute limit and reads Groq's
  "try again in 7m12s"; /api/ai/prepare returns every model's shared state; /auto shows one toast per model that ran out and a
  red one when ALL are out (`lib/auto/aiNotices.ts`, once per day per browser tab).
- Credentials (manual delivery message the buyer receives) = an editable template on /auto, default
  "thank you for your purchase\n\ndelivery takes anywhere from 5 min up to [delivery time] ❤️"; `[delivery time]` is filled on the
  server from the delivery setting ("1 hour", "2 days"); max 500 chars (`lib/auto/credentials.ts`).
- Screenshots only on imgur -> its own flag `imgur_images` (red "imgur" badge + notice), NOT `no_images`, and the game's default
  image is NOT used for them (real screenshots exist; the employee adds other image links).
- USER 2026-12-17: offers already created on GameBoost (draft or listed) stay EDITABLE on /auto; edits are tracked per row
  (rows.ts gbChanges / gbFieldsOf) and sent with "Update on GameBoost" (blue box; PATCH /api/gameboost/offers/:id with only the
  changed fields, description with the seller tag, final rounded price; gameboostPatchOf). "List now" sends pending edits first.
  Live case: Dota 2 offer 78914396 had a reddit POST link as its image -> GameBoost created it but refused to list ("At least one
  gallery image is required"). lib/auto/imageLinks.ts imagePageProblem flags page links (reddit, imgur.com/a, postimg.cc,
  youtube, steam...) in the review, at publish (server) and when saving a default image (also refused if the link answers
  text/html).
- LIVE 2027-01-01: Dota 2 offers #11677332/#11677335/#11677338/#11677340 were created + listed on GameBoost, but the sheet write
  failed ("created on GameBoost but NOT written to the sheet"); the real Google reason was thrown away. The user says the tab
  has free rows, so the likely cause is Google's ~60 WRITES/minute quota: the AI client wrote its token count to LS_STATE after
  EVERY AI call (busy Dota batch). Now the count is written at most once a minute per instance (cooldowns still at once;
  provider.ts persist(e, "count")). Also writeRowsAt calls ensureRows (adds >= 500 rows if a write would go past the last row); POST /api/offers' answer carries the Google reason; the row shows it
  (sheetReason) with result.sheetMissing, and a red "Write to sheet" button in the blue box re-sends those rows through
  /api/auto/publish (findExisting finds them on GameBoost by title -> only the sheet row is added; "duplicate" = already in
  the sheet). Quota (429) is also possible; the reason now says which.
- Publishing 20 offers in one request hit Vercel's time limit (HTTP 504). POST /api/offers writes the sheet only AFTER all creates,
  so a timeout can leave offers on GameBoost with no sheet row. Fix: the page publishes 3 offers per request (maxDuration 300), and
  /api/auto/publish first looks each title up on GameBoost: if it already exists it is NOT created again and its missing sheet row
  is appended (NOTE "recovered after an interrupted publish"). So pressing Publish again after a timeout is safe.

## Cleaning (rules first, then AI)
- Rules (`lib/cleaning`): banned terms cut their clause; a sentence with contacts, links, seller advertising, SELLER POLICY
  (auto-issued data, no returns/refunds, record a video, ask before buying, not responsible...) or a STORE INTRODUCTION
  (hello/welcome/my shop/thank you for choosing...) is dropped whole; FAQ blocks (heading -> blank line) and Q:/A: lines are dropped;
  any sentence naming the FunPay seller (`sellerName`, read from the offer page) is dropped.
- AI runs when the text is not English, when GameBoost fields are still missing, OR when the description still has first-person
  seller talk (I/me/my/we/our). PRIMARY RULE (user, 2026-11-23; generic for ANY game, not one game's vocabulary): keep every game
  detail word for word (every in-game name, numbers, lists...), remove only seller /
  shop / policy / delivery talk. For ENGLISH offers the AI may only DELETE whole sentences it lists in ad_sentences, and only if
  they really appear in the text (`removeSentences`); its own title/description wording is never used (live report 82636788:
  it replaced "2 Mythics, 2 Helics" with a summary from the params). Only non-English text uses the AI's translation.
- Titles: emoji runs (✅ 🔥) and 【】/[] also separate parts, so "INSTANT DELIVERY" / "【WARRANTY】" are cut as whole parts; banned
  phrases match longest-first; leftover empty/unmatched brackets and repeated emoji are tidied. Descriptions: sentences where the
  shop speaks as "we/our" ("seller talk") and shop marketing ("here you will find", "great prices", "how does the deal work"...)
  are dropped; lines left without letters ("1.") are dropped. Checked on real Fortnite offer 82035328 (almost all marketing).
- USER 2026-12-03 (live offer 69567283, fixture tests/fixtures/real/69567283.html): a how-to-buy / rules SECTION is dropped
  whole: heading ("How it works", "Safety Rules", "Purchase process", "Instructions", "Warranty", "Правила"...) + the
  numbered/bulleted/emoji lines under it, up to a plain sentence, a "Label: value" game-detail line or another heading.
  New seller-policy sentences: "immediately/automatically receive", "receive your (email) login/password/data", "pay for
  the item", "don't use cheats / share your data...". An "If ... / After ..." part left after a refund clause is cut is
  dropped too ("policy leftover"). Checked on all saved real offers: only 2 more sentences removed, both seller instructions.
- GameBoost list fields: a template can describe "x" and "x.*" (item with options); `normalizeSpecs` merges them into ONE array
  field and `shapeAccountData` never sends "x.*" keys and always sends lists as lists (live 422 "linkable_platforms.0 is invalid").
  Cached game specs use key `gameprofile:v2:<id>`.
- FunPay categories can be "Accounts for Fortnite" as well as "PUBG Mobile Accounts" (both -> game name).
- Yes/no field names (is_/has_/can_/with_...) without options are BOOLEAN (default false, never "Unknown"); types GameBoost reports
  in a 422 ("must be true or false") are written back to the cached game specs (`lib/auto/gameProfileCache.ts`). A row whose
  publish FAILED can be edited (game details are editable; refused fields highlighted) and published again (live 422 2026-11-22:
  "server is invalid", "is_ranked_ready must be true or false"). Allowed values a template doesn't list (e.g. server names) can't
  be known in advance: the employee types GameBoost's value once the 422 names the field.
- FunPay params -> GameBoost fields without AI (`fieldsFromParams`): labels match by subject words ("Email linking" ~
  email_not_linked), negative field names flip yes/no ("Email linked" -> email_not_linked = No), "Any platform" -> all options of a
  multi-choice field or an any/all/cross option; never a guess when two labels match. Checked on real offer 69446008 (Genshin).
- OPTION NAMES (user 2026-12-17: "EU West" must always be "Europe West", and the AI must not fail on such small naming
  differences): ONE matcher, lib/optionMatch.ts matchOption, used for GameBoost fields from FunPay (fieldsFromParams,
  shapeAccountData), the AI's answers (ai/extract validateFields: a near-name is mapped, not rejected), Eldorado list details
  and Eldorado servers. Steps, each must give exactly ONE option (two = no guess): same text; same words after short forms
  (WORD_ABBREVIATIONS: eu=europe, euw, eune, na, oce, lan, las, br, tr, jp, kr, me...; "&"/"and"/"server" ignored); option
  starts with the value; value words inside the option; option words inside the value. VALUE_SYNONYMS for whole values.
  Checked against FunPay's LoL server filter (EU Nordic & East, EU West, Japan, LAN, LAS, North America, Russia, Turkey).
- ELDORADO SERVERS (found 2026-12-17): some games' servers are not details but "trade environments": GET
  /api/library/{gameId}/Account -> tradeEnvironments (LoL: Europe West id 2, Europe Nordic & East 1, ... no Russia). The offer
  sends the lowest chosen one as augmentedGame.tradeEnvironmentId. library.ts serverOptions/matchServer (FunPay "Server" ->
  matchOption); prepare shows a required Server picker in the yellow panel when unmatched; publish refuses without a server.
- Option VALUES with other names (user 2026-12-13): prepare.ts VALUE_SYNONYMS + optionForValue. Genshin "Main character":
  FunPay "Iter" (Итэр; checked on FunPay's Genshin filter: Iter / Lumine) = GameBoost "Aether (male)", "Lumine" = "Lumine
  (female)"; an option also matches when its words START with the value ("Lumine" -> "Lumine(female)"), only if unique.
  Eldorado's Genshin (game 39) has NO main-character detail (checked live), so nothing to map there; Eldorado synonym
  "adventure rank" ~ "AR" added (FunPay param "AR").

## AI capacity (2026-11-19 estimate; limits change, check the Groq console)
- Groq RETIRED llama-3.3-70b-versatile and llama-3.1-8b-instant on 2026-08-16 (live error 2026-11-21: "model does not exist").
  Use `AI_PROVIDERS=groq:openai/gpt-oss-120b,groq:openai/gpt-oss-20b` (Groq's recommended replacements). They are reasoning
  models: the client sends reasoning_effort "low" and max_tokens >= 2500. The limits below were for the llama models.
- One AI call ~1,300 tokens on real offers (range ~870-1,800). AI runs only when text is not English (rare: /en/ pages are translated)
  or GameBoost fields are missing from the FunPay params.
- Groq free (third-party sources, unofficial): llama-3.3-70b ~1,000 req/day, 100k-200k tokens/day, 6k-12k tokens/min;
  llama-3.1-8b ~14,400 req/day, ~500k tokens/day, ~6k tokens/min. Limits are per Groq organization (shared by all employees).
  Gemini 2.5 Flash free tier reportedly cut to ~20 req/day (unconfirmed). => worst case (AI on every offer) ~450 offers/day.

## NOT verified yet
1. Behaviour of FunPay over time / at volume (300/day) from Vercel.
2. AI path only tested against a mock; Groq/Gemini model names and free limits change.
3. Whether the GameBoost required-field probe finds required fields for real games.
4. Whether GameBoost PATCH replaces or merges `image_urls`.

## Rules for every change
- Run `npm test` before every commit; keep new logic pure and injectable so it is testable offline. Add tests with each change.
- Never delete GameBoost offers, unlist, or edit sheet rows without an explicit confirmation step in the UI. Never delete sheet rows.
- Never commit secrets; never log API keys, full credentials or full page contents; protect every new `/api` route with the session check.
- Limits: GameBoost writes 500/min and 10/hour per offer; Google Sheets writes batched; FunPay at most ~1 request per 1.5 s.
- Do not change existing behaviour of `/`, `/manage` and `POST /api/offers` unless the step says so.
- If something is unclear or a result is worse than the acceptance criteria, stop and report. Do not paper over it.
- One branch and one PR per plan step.
