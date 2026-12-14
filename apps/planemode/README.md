# PlaneMode

A PWA that runs a small LLM entirely in the browser via WebGPU. Download it once, switch on
airplane mode, keep chatting.

**Live at [labs.abdash.net/planemode](https://labs.abdash.net/planemode/)**

## Try it in 30 seconds — well, more like ten minutes

This is the one demo that asks something of you: a model download of about 0.7 GB. There
is no way around it, and pretending otherwise would be the wrong product.

1. Open it. It checks your hardware and tells you the download size **before** you commit.
2. Let the model download. Close the tab halfway if you like — it resumes.
3. When it's ready, **turn on airplane mode**.
4. Keep chatting.

The badge that reads *Offline verified* only lights after a reply has been generated
start-to-finish with no network. It will not light on a warm-up generation, and it will
not light if connectivity returned mid-reply.

Needs a WebGPU-capable browser — recent Chrome or Edge. Anything else gets an honest
explainer rather than a broken page.

## What it proves

On-device inference, and the discipline to keep it that way. There is no account, no
telemetry, and no request to any server after the weights are cached — verifiable in your
own network tab.

## There is no backend

No Postgres schema, no Edge Function, no storage allocation, no quota, no LLM spend, no telemetry.
PlaneMode is a static bundle on Cloudflare Pages and nothing else.

**No login, ever.** The shared anonymous session exists on this origin, but nothing in this app
reads it. There is no `@labs/platform` import anywhere in `src/`, and the root is not wrapped in
`AuthGate`. An app whose thesis is "no server is involved" cannot ask you to sign in.

## Pinned model builds

Resolved by reading `prebuiltAppConfig.model_list` out of the published package.

| Tier    | Model id                                | Download | `vram_required_MB` | Context |
| ------- | --------------------------------------- | -------- | ------------------ | ------- |
| `small` | `Llama-3.2-1B-Instruct-q4f32_1-MLC`     | 0.70 GB  | 1128.82            | 4096    |
| `mid`   | `Llama-3.2-3B-Instruct-q4f32_1-MLC`     | 1.82 GB  | 2951.51            | 4096    |

- **`@mlc-ai/web-llm` version: `0.2.84`** (resolved 2026-08-01; latest on the registry at the time).
- Pinned **without a caret**. `model_lib` URLs embed the package version —
  `…/binary-mlc-llm-libs/main/web-llm-models/v0_2_84/base/Llama-3.2-1B-Instruct-q4f32_1_cs1k-webgpu.wasm`
  — so a minor bump changes the wasm URLs and invalidates every already-downloaded copy. Bumping is
  a deliberate act, not a `npm update` side effect.
- Download figures are the summed HuggingFace repo file sizes
  (`GET https://huggingface.co/api/models/mlc-ai/<id>?blobs=true`), not the VRAM figure. They are
  what `DownloadProgress` shows, because that is the number a visitor is actually waiting on.
- Both tiers are **`q4f32_1`, not `q4f16_1`**. The f16 builds are smaller and faster but require the
  WebGPU `shader-f16` feature. An app promising "it just works after one download" should not gate
  itself on an optional GPU feature. Switching to f16 is a future opt-in, not a default.
- Same model family for both tiers on purpose: one chat template, one tokenizer, one set of
  behaviours to reason about when a visitor switches tier.

### Abliterated models

Two more models are offered under the standard ones, in a group of their own. An abliterated model
is an open model with its refusals removed: the direction in its activations that carries a refusal
is found and projected out of the weights, and what is left answers what the original declines. It
is no better informed, and nothing checks what it says. The picker says so before either is chosen,
and neither is ever preselected or recommended.

| Tier                | Model id                             | Download | `vram_required_MB` | Context |
| ------------------- | ------------------------------------ | -------- | ------------------ | ------- |
| `small-abliterated` | `Qwen3-0.6B-abliterated-q4f32_1-MLC` | 0.35 GB  | 1924.98            | 4096    |
| `mid-abliterated`   | `Qwen3-1.7B-abliterated-q4f32_1-MLC` | 0.98 GB  | 2635.44            | 4096    |

- **Whose they are.** The abliterations are [mlabonne](https://huggingface.co/mlabonne)'s
  (`Qwen3-0.6B-abliterated`, `Qwen3-1.7B-abliterated`). The browser builds are the
  [TC-Mini](https://huggingface.co/truthcoder/TC-Mini) project's, Apache-2.0. Nothing here was
  converted or re-hosted by this repository.
- **Not in WebLLM's list.** WebLLM is given its own list with these two after it
  (`lib/builds.ts`). Each is the weights from TC-Mini, run by the library WebLLM ships for the
  model they were made from (`Qwen3-0.6B-q4f32_1-MLC`, `Qwen3-1.7B-q4f32_1-MLC`), whose record
  also supplies the context window and the memory figure. `lib/builds.test.ts` holds both to the
  list of the WebLLM that is installed.
- **Pinned to a commit.** The weights are read at commit `edeedc5` of the repository, not at
  `main`: a repository can be changed by its owner, a commit cannot. If the repository is ever
  deleted, these two stop downloading and the standard models are unaffected.
- **Qwen3, not Llama 3.2.** There is no abliterated Llama 3.2 published as a 32-bit build, and the
  rule above (no `shader-f16`) matters more than keeping one family. The cost is a second chat
  template and tokenizer, which WebLLM reads from each build's own configuration.
- **It is asked not to think aloud.** Qwen3 writes out its reasoning before it answers unless told
  not to. The worker sends `enable_thinking: false` for these two, so a reply starts at once.
  WebLLM does that by writing an empty `<think></think>` pair at the front of the reply, which
  then streams back as its first piece, so the worker takes it off again (`lib/thinking.ts`)
  before anything is shown.
- **Download figures** are the bytes WebLLM fetches (configuration, tokenizer, tensor index and
  shards, summed from the repository's file listing at that commit).

### Any other model

Under those two groups, closed until it is asked for, is the rest: a model of the visitor's own
choosing. Nothing in it is ever preselected or recommended, and it says plainly that nobody here
has tried these on the visitor's hardware.

**Every other model WebLLM lists**, searched by name. `src/lib/catalogue.json` has all 131 of its
language models (the embedding and vision models are left out), each with what the picker has to
say before anything is fetched: the size of the download, the graphics memory WebLLM says it
wants, and whether it is a 16-bit build.

- The catalogue is a file because WebLLM's own list does not have download sizes, and because
  asking WebLLM for its list means sending a first-time visitor six megabytes of library before
  they have agreed to anything. `node scripts/make-catalogue.mjs` writes it, from the installed
  WebLLM and from each repository's file listing on Hugging Face. **Run it again after changing the
  WebLLM version**: `lib/catalogue.test.ts` holds the file to the installed list and fails until
  it has been.
- A 16-bit build (`q4f16`, `q0f16`) needs the WebGPU feature `shader-f16`. `detectCapability()`
  reports whether the GPU offers it, and a build that needs it on a GPU that does not is listed,
  greyed, with the reason, and cannot be started: it would download in full and then fail.
  (WebLLM flags only some of its 16-bit builds as needing the feature, so the build's name is what
  is gone by.)
- A model that is one of the four above is not listed twice. `modelById()` in `lib/models.ts` is
  the one place an id is turned into a model, whichever of the three kinds it is.

**Any model on Hugging Face that one of those libraries can run**, by its address
(`lib/custom.ts`). A compiled model library runs any weights whose tensors have exactly the names,
types and shapes it was compiled for: the model as published, and every fine-tune or abliteration
of it packed the same way. So the catalogue carries a fingerprint of each model's tensors
(`fits`), and an address is looked up like this:

1. The address is read (`owner/name`, or the page's URL with or without a branch and a folder).
   Only `huggingface.co` is accepted, and no part of a path may begin with a dot.
2. Hugging Face is asked for the commit the repository is at, its file listing, its
   `mlc-chat-config.json` and its `tensor-cache.json`: four small requests, from the visitor's
   browser, when they press the button.
3. The tensors are fingerprinted (`lib/fingerprint.ts`, held to the generator's by its test) and
   matched against the catalogue. A match is the WebLLM model whose library runs it, and whose
   record supplies the context window and the memory figure.
4. The download is sized from the listing, and every file the index names has to be there.

It is refused, with the reason in words, when the address is not one, when there is no such
public model, when it is gated, when it is not packed for WebLLM or was packed for an older one
(`ndarray-cache.json`), when no library fits it, and when the repository is missing files its own
index lists. None of that costs a byte of weights.

- A model that is found is pinned to the commit it was looked up at, like the abliterated two, and
  remembered in `localStorage` (the last four), so that a return visit knows what is on disk.
  What is remembered is the repository, the commit, the folder, the size and the base model, and
  nothing else: the rest is worked out again, and what is read back is checked as a claim.
- The worker cannot read what the page remembers, so the page tells it: `load` and `probe` carry
  the build (`BuildOf` in `lib/engine-protocol.ts`). `withOwnBuilds()` leaves out any build whose
  weights are not on `https://huggingface.co`, at the last step before WebLLM is told where to
  fetch from.
- The fingerprint goes by the tensors and not by what the configuration says the model is. That
  part is written by hand, and TC-Mini's two smaller folders carry the configuration of its 4B.

**Thinking aloud.** Every reply has a leading block of reasoning taken off before it is shown
(`lib/thinking.ts`), whatever the model: one that reasons without being asked opens its reply that
way, and one that does not has nothing there to take off. Only Qwen3, and anything made from it,
is also asked not to reason (`asksNotToThink()`), because asking is done by writing tags into the
reply, which a model that does not reason that way has never seen.

**Not checked.** The catalogue is WebLLM's list as published. Loaded here, in full: the standard
small model, the two abliterated builds, SmolLM2 360M from the list, and one model by its address.
None of the others was loaded, and on a machine with no GPU only one model was ever made to
answer, after half an hour.

### Weights come from the HuggingFace CDN, never self-hosted

WebLLM's default `prebuiltAppConfig` behaviour is correct here and is deliberately left alone: the
abliterated builds are added to its list, and nothing in it is replaced.
Cloudflare Pages caps individual files at 25 MiB, so bundling multi-gigabyte weights is impossible
regardless of intent — and self-serving them would be worse: fifty downloads of the mid tier is
90 GB of transfer. The Workbox precache glob is an allowlist of shell assets
(`js,css,html,svg,png,woff2`) with an explicit ignore list for `wasm`/`bin`/`params`, so the service
worker never tries to precache a model.

## The service worker scope is the sharpest edge here

Seven apps share `labs.abdash.net`. A service worker registered at the origin root would control
every one of them and serve them PlaneMode's cached shell. Three layers guard against that:

1. `src/sw-register.ts` registers with an explicit `{ scope: '/planemode/' }`, and the constants are
   hard-coded rather than derived from `import.meta.env.BASE_URL` so a build misconfiguration cannot
   widen them. Asserted by `src/sw-register.test.ts`.
2. If the browser ever resolves a scope wider than `/planemode/` — a stray `Service-Worker-Allowed`
   header, say — the registration is torn down immediately and `registerServiceWorker()` returns
   `null`.
3. `navigateFallbackDenylist: [/^\/(?!planemode\/)/]` in `vite.config.ts`. Even if the worker were
   somehow consulted for a sibling path, it refuses to answer for it.

The PWA manifest path-qualifies **both** `start_url` and `scope` to `/planemode/`. Without that,
install-to-homescreen resolves to the origin root and the installed app opens the wrong page.

## The first run is the product

A visitor is being asked to download most of a gigabyte before they see anything work. Every one of
these exists because it is a reason someone would otherwise close the tab.

- **The size is stated before the commitment**, on the landing copy, on every picker option and on
  the button itself.
- **Free space is checked first.** `detectCapability()` reports `freeBytes` from
  `navigator.storage.estimate()`, and `fitsInFreeSpace()` grades each tier `fits` / `tight` /
  `too-small` / `unknown`. A tier that cannot fit is called out and its button is disabled — 1.5 GB
  free and a 1.82 GB download is twenty minutes ending in a failure. `unknown` is a real answer:
  browsers that will not estimate get no guess made on their behalf.
- **Progress is per stage, and only one stage is called a download.** WebLLM runs fetch → load into
  GPU → compile shaders and restarts its `0..1` fraction for each, so a single bar wired to
  `report.progress` fills up three times. `parseLoadProgress()` reads WebLLM's own sentence into a
  named stage plus its own byte count. The middle stage reads from local disk; calling that a
  download would tell a returning visitor they are paying for the model twice.
- **Closing the tab at 60% is recoverable and says so.** The chosen tier is written to
  `localStorage` when the download *starts*, not when it finishes. On the next visit that trace is
  the difference between "Download 1.82 GB and start" — a lie — and "you started this before; it
  picks up where it stopped".
- **A finished download is never re-offered.** Boot probes the cache through the worker
  (`hasModelInCache`, no weights loaded) and, when the remembered tier is fully present, goes
  straight to loading it. That is the airplane test: reopen, and it is simply there.
- **A failure at 90% lands on a failure screen, not in the chat.** The previous code set the ready
  phase unconditionally after `loadModel`, so a dead download dropped the visitor into a composer
  that could not answer. Now the app has an explicit `failed` phase with *Try again* and *Choose a
  different model*.

## Runtime failure modes

| Situation | Behaviour |
| --- | --- |
| WebGPU present, `requestAdapter()` throws or returns null | Unsupported screen with the actual reason |
| Worker never boots (missing chunk, stale build) | `onerror` is turned into an error event, so the load promise settles instead of hanging on "Starting…" |
| First generation throws after a clean load | Warm-up failure routes to the `failed` screen — a model that cannot produce one token is not ready |
| GPU device lost / OOM mid-generation | Worker drops the engine so the retry is a genuine reload, and the UI offers *Reload the model* |
| Context window exceeded | Oldest turns trimmed with a visible notice, reset per reply |
| IndexedDB full or refused | Save failure is surfaced in the transcript; the reply still shows, the visitor is told it will not survive a reload |
| IndexedDB open fails once | The memoised connection promise is cleared, so the next call retries rather than the page never having history again |
| Stop pressed mid-token | Partial reply is kept; a stop before the first token cannot earn the offline badge |
| Two tabs open at once | A Web Lock decides. The second tab explains itself instead of taking the GPU down with both |

## Persistent storage and exclusivity

`src/lib/persist.ts` holds the two things this app asks the browser for before downloading a
gigabyte.

`navigator.storage.persist()` is requested in `loadModel()` **before** a single byte is fetched.
Without it the browser treats gigabytes of weights as evictable, and the next offline launch
silently finds nothing cached — the whole premise, quietly broken. `StorageManager.persist()` is
`[Exposed=Window]`, so it is called from the main thread rather than inside the engine worker, where
it does not exist.

`acquireEngineLock()` claims an exclusive Web Lock held for the lifetime of the page. Both fail
soft: a browser with neither still works, it is just less protected.

## The offline-verified badge earns it

`verified` is the demo's money moment, so it is the claim most worth attacking. A generation flips
it only after clearing every one of these:

1. the tracker was told the generation started (an unannounced or duplicated `done` proves nothing);
2. it started while offline;
3. it produced **at least one token** — a stop before the first token ends the request cleanly and
   generated no reply;
4. the connection did not return at any point in flight, tracked by an epoch counter rather than a
   flag, so a drop-reconnect-drop inside one generation is caught;
5. it was still offline when it finished.

The **warm-up generation deliberately does not count**. It runs automatically on every load, so
letting it verify would mean an offline reload lit the badge before the visitor typed anything —
true, but indistinguishable from a badge that is simply hard-coded. `run(..., track)` in
`lib/engine.ts` is what separates the two.

## Layout

```
src/
  sw-register.ts        scope-locked registration            (sw-register.test.ts)
  lib/hardware.ts       WebGPU, memory and free-space checks (hardware.test.ts)
  lib/tiers.ts          pinned builds, sizes, tier memory    (tiers.test.ts)
  lib/builds.ts         the builds WebLLM does not list      (builds.test.ts, against the installed WebLLM)
  lib/catalogue.ts      every model WebLLM lists, and search (catalogue.test.ts, against the installed WebLLM)
  lib/catalogue.json    made by scripts/make-catalogue.mjs
  lib/custom.ts         a model from its address             (custom.test.ts)
  lib/fingerprint.ts    which library a model's weights fit  (fingerprint.test.ts, against the generator)
  lib/models.ts         any id to a model                    (models.test.ts)
  lib/thinking.ts       a reply without its thinking tags    (thinking.test.ts)
  lib/history.ts        IndexedDB, export, wipe              (history.test.ts)
  lib/offline.ts        offline-verified tracker             (offline.test.ts)
  lib/persist.ts        persistent storage + engine lock     (persist.test.ts)
  lib/engine-protocol.ts  worker contract, progress and error parsing (engine-protocol.test.ts)
  lib/engine.ts         main-thread proxy for the worker         (engine.test.ts)
  worker/engine.worker.ts the only file that imports @mlc-ai/web-llm
  components/           FirstRun · DownloadProgress · ModelPicker · StoragePanel · OfflineBadge · Unsupported
```

One deliberate split from the plan's file list: **`lib/engine-protocol.ts`**. It holds the worker
message contract *and* the two pure functions worth testing — `parseLoadProgress()` and
`describeEngineError()` — in a module free of any `@mlc-ai/web-llm` import, so `lib/engine.ts`, the
components and the tests can all use them without dragging the library into the main bundle.

A second split, `hooks/useOfflineVerified.ts`, has been **removed**. It was a nine-line
`useSyncExternalStore` binding with exactly one consumer and no test of its own, justified by
keeping `lib/offline.ts` React-free — which is true, and is unaffected by where the hook lives. It
now sits in `components/OfflineBadge.tsx`, the only file that ever called it.

## Wipe really wipes

`wipeAll()` clears the conversation store **and** WebLLM's caches — `webllm/model`, `webllm/wasm`
and `webllm/config` — in both Cache Storage and IndexedDB, since which backend is in use depends on
the browser. Those three names are removed individually rather than sweeping the origin, because six
sibling apps keep their own offline shells in the same Cache Storage.

Conversations are kilobytes; the model is gigabytes. A wipe that skipped the weights would report
success while leaving 1.8 GB on disk.

## Tests

```
npx vitest run --root apps/planemode
```

`vitest.config.ts` is kept separate from `vite.config.ts` on purpose: the tests do not need
`vite-plugin-pwa`, and keeping them apart means a PWA-plugin problem cannot take the unit tests down
with it.

## Still to do

- Run the airplane test literally on a mid-range laptop and record it. `Unsupported.tsx` has a
  `DEMO_VIDEO` constant, left `null` on purpose: a `<video>` pointing at a file that is not there
  yet renders a dead black rectangle on the one screen a visitor sees when nothing else works. Set
  it when the recording lands in `public/`.
- Deploy, then confirm in DevTools that the scope reads `/planemode/` and that loading `/recto/`
  shows **no** controlling service worker.
- Measure first token (< 5 s after load) and sustained throughput (>= 8 tok/s on the default tier).
- Phase 2: Translate and Summarize modes, iOS install polish.
