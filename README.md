# MeeVani

MeeVani is designed as a zero-install, QR-activated, voice-first bilingual civic assistant specifically for Andhra Pradesh and Telangana MeeSeva, e-Seva, Grama/Ward Sachivalayam, and Aadhaar Seva Kendra counters. Citizens speak naturally in Telugu, English, or Tenglish and get verified counter, fee, and document guidance without navigating portals or multi-page PDFs.

This repository is a working end-to-end browser prototype covering four high-frequency services — Aadhaar address update, income certificate, integrated caste certificate, and ration/rice card member addition — to validate the voice pipeline. The full service catalog, QR activation, and kiosk features are planned for the hackathon and production rollout.

Live Demo: https://meevani-voice-agent.onrender.com/

## The Problem & Why Voice-First

**The Problem.** Walk-in citizens — especially rural residents, elderly citizens, daily-wage workers, and students — face multi-hour queues and high counter rejection rates because prerequisite rules are not clear upfront. Common failures include arriving with photocopies instead of scannable originals, utility bills older than 90 days, missing Gazetted/Tahsildar attestations, or no Head of Family proof.

**Why Voice Comes First.** Multi-page PDFs and portal dropdowns exclude non-literate and tech-hesitant citizens. In the intended kiosk flow, scanning a gate QR code and speaking naturally in Coastal Andhra, Rayalaseema, or Telangana Telugu (or mixed Tenglish/English) removes the literacy barrier completely. MeeVani speaks instructions aloud first and reveals color-coded status badges for visual confirmation.

---

## Key Features

- **Hands-free voice conversation loop** — The browser records, detects speech, and auto-sends after roughly 1.8 seconds of silence. If no speech is detected within 10 seconds, the session ends cleanly.
- **Telugu / English / Tenglish support** — Sarvam STT runs in `codemix` mode, and the system prompt replies in the language of the citizen's latest turn (`te-IN` or `en-IN`), even when earlier turns used another language.
- **Telugu slang and fuzzy NLP layer** — `backend/nlp.js` normalizes regional slang and Tenglish spellings, then scores intents with whole-word / whole-phrase matching plus edit-distance fuzzy matching for STT typos.
- **3-tier LLM failover** — Gemini models are tried first, then Sarvam's chat model, then local NLP plus `rules.json` with no LLM at all.
- **Rule-grounded checklists** — Fees, timelines, counters, and documents come from `backend/data/rules.json`. The system prompt restricts the LLM to that file, and the service card is rendered directly from it.
- **Live timestamped Q&A thread** — Every citizen and MeeVani turn is shown with a time label. The full thread and all discussed checklists can be downloaded as a UTF-8 `.txt` file (with BOM for Telugu) or printed / saved as PDF.
- **Mobile and Safari audio compatibility** — A single persistent `<audio>` element is reused across turns, `playsInline` is set, `AudioContext` is unlocked inside the user tap, and recording falls back to `audio/mp4` (`.m4a`) when a browser does not support WebM.
- **Zero-PII RAM-only audio handling** — Uploads use `multer.memoryStorage()`; there is no database and no audio is written to disk by the app.
- **Zero-Key / noisy-counter touch cards** — Without `SARVAM_API_KEY`, the app still exposes sample queries and service cards backed by `rules.json` and the pre-generated `frontend/public/audio/*.mp3` clips.

---

## Architecture & Voice Pipeline

```text
Citizen speaks
   │
   ▼
Browser (React + Vite)
  Mic → MediaRecorder → VAD (RMS, ~1.8 s silence)
   │  multipart: audio + last 6 messages (up to 3 turns)
   ▼
POST /api/voice
   │
   ▼
Express (backend/server.js) — multer.memoryStorage()
   │
   ▼
Sarvam STT — saaras:v4 (mode: codemix, language_code: te-IN)
   │
   ▼
backend/nlp.js — slang normalization + whole-word/fuzzy intent
   │
   ▼
3-tier LLM failover
  1) Gemini: gemini-3.5-flash-lite → gemini-3.1-flash-lite
             → gemini-3.6-flash → gemini-3.8-flash
  2) Sarvam: sarvam-105b-conversations
  3) Local: rules.json + NLP reply (no LLM)
   │
   ▼
Sarvam TTS — bulbul:v3 (speaker: priya, 24 kHz)
   │
   ▼
JSON { transcript, replyText, replyLang, service, audioBase64, endSession }
   │
   ▼
Persistent <audio> player + verified checklist card + live Q&A thread
```

The frontend sends `historyRef.current.slice(-6)` with each request, so the server receives the last 6 messages — up to 3 user/assistant turns — not 6 full turns.

**How the 3-tier failover works.** Tier 1 tries each Gemini model in order with a 10-second timeout. It moves to the next model on any non-OK response (except 401/403), a timeout, or an unparseable response, and stops early on 401/403 because the key itself is invalid. Tier 2 calls Sarvam's `sarvam-105b-conversations` chat endpoint. Tier 3 returns no LLM result, so `server.js` uses the local NLP match and `rules.json` (`spoken_te`) or a safe helpdesk fallback. Gemini replies are constrained to a JSON schema with `service_id`, `language_code`, `reply_text`, and `end_session`.

**How Zero-Key mode works.** If `SARVAM_API_KEY` is missing, `/api/voice` returns `keyMissing: true` and `/api/status` reports `keyConfigured: false`. The UI shows a Zero-Key banner. Sample queries and touch cards still call `/api/service/:id`, which reads local `rules.json`, and play the pre-generated Telugu MP3s. `GEMINI_API_KEY` is independent: with Sarvam configured but no Gemini key, Tier 1 is skipped and the request goes to the Sarvam LLM, then to local rules.

### API Routes

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/status` | Reports whether `SARVAM_API_KEY` is configured. |
| `GET` | `/api/service/:id` | Returns a service from `rules.json`, falling back to the escalation entry. |
| `POST` | `/api/voice` | Accepts multipart audio plus conversation history; runs STT, NLP, LLM failover, and TTS. |

---

## Supported Civic Services

All rows below are derived from `backend/data/rules.json`.

| Service | Desk / Counter | Official Fee | Key Note |
| --- | --- | --- | --- |
| Aadhaar Address Update | Aadhaar Seva Kendra / Grama Sachivalayam / MeeSeva | ₹75 (Official UIDAI Fee) | Originals are scanned and returned; xerox is not accepted. Utility and bank proofs must be under 3 months old. Driving licence and PAN are not accepted as address proof. |
| Income Certificate | Grama / Ward Sachivalayam (AP) or MeeSeva Centre (TS) | ₹35–₹45 (7–10 Working Days) | For students and scholarships, the certificate is issued in the parent's or guardian's name. SLA is 7–10 working days after VRO / Tahsildar verification. |
| Integrated Caste Certificate (Caste, Nativity & DOB) | Grama / Ward Sachivalayam (AP) or MeeSeva Centre (TS) — VRO / MRO | ₹35–₹45 (7–30 Working Days) | Father's or paternal family caste certificate is required; mother's side alone is generally not accepted. 10th SSC memo or school TC works for DOB. |
| Ration / Rice Card Member Addition | Grama / Ward Sachivalayam (AP) or MeeSeva Centre (TS) — Civil Supplies | ₹24 (AP) / ₹45 (TS) — 15 to 30 Working Days | New member must not be active on another ration / rice card. Aadhaar biometric eKYC is mandatory except for newborns. Spouse addition needs marriage proof and deletion from the parents' card first. |
| Consult Helpdesk Officer / VRO (`officer_escalation`) | Grama Sachivalayam Helpdesk / MRO Office | Varies by Department | For unsupported or complex services. Requires in-person verification; carry original Aadhaar, ration / rice card, and supporting records. |

## Prototype vs. Full Product Roadmap

The current prototype implements the four services above end to end. Adding new services only requires extending the verified rules/knowledge layer — no model retraining. That means adding verified entries to `backend/data/rules.json` and matching intent terms to `backend/nlp.js`; audio clips and touch cards are optional extras.

**Planned AP & Telangana Service Expansion**
- Birth & Death Certificates
- Social Security Pensions (old-age / widow / disability)
- Voter ID (EPIC)
- Land & Revenue Records (Adangal/Pahani, 1B, Land Mutation, EC)
- Residence / EWS / Family Member Certificates
- Marriage Registration

**Planned Hackathon & Production Upgrades**
- Guided branching clarifications (e.g., own-document vs. Head of Family flow) and explicit low-confidence confirmation prompts.
- One-tap WhatsApp checklist sharing and a downloadable visual verification slip, extending the current `.txt` and Print/PDF exports.
- Enhanced noisy-counter WebRTC audio suppression and spoken noisy-environment fallback prompts.
- A scalable verified knowledge base synced with official AP/Telangana Government Orders (GOs), plus per-IP rate limiting, TTS audio caching, and a text-chat fallback for cost resilience.
- Additional AP/Telangana language support (such as Urdu alongside Telugu and English).

---

## Tech Stack

- **Frontend:** React 19.3, React DOM 19.3, Vite 8.4, `@vitejs/plugin-react` 6.3, oxlint 1.94, plain CSS.
- **Backend:** Node.js (Docker uses `node:20-slim`), Express 5.3, Multer 2.5 (`memoryStorage`), dotenv 18.
- **Speech & AI:** Sarvam STT `saaras:v4` (codemix), Sarvam TTS `bulbul:v3`, Sarvam LLM `sarvam-105b-conversations`, Google Gemini `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-3.6-flash`, and `gemini-3.8-flash`.
- **DevOps / Deployment:** Docker (`node:20-slim`), Docker Compose with host networking, Render-ready root `Dockerfile`.

---

## Project Structure

```text
meevani-voice-agent/
├── README.md
├── Dockerfile
├── docker-compose.yml
├── .dockerignore
├── .gitignore
├── backend/
│   ├── server.js
│   ├── nlp.js
│   ├── generate-audio.js
│   ├── package.json
│   ├── package-lock.json
│   └── data/
│       └── rules.json
└── frontend/
    ├── index.html
    ├── package.json
    ├── package-lock.json
    ├── vite.config.js
    ├── .oxlintrc.json
    ├── .gitignore
    ├── README.md
    ├── public/
    │   ├── favicon.svg
    │   ├── icons.svg
    │   └── audio/
    │       ├── aadhaar_address.mp3
    │       ├── caste_cert.mp3
    │       ├── greeting.mp3
    │       ├── income_cert.mp3
    │       ├── officer_escalation.mp3
    │       └── ration_add.mp3
    └── src/
        ├── App.jsx
        ├── App.css
        ├── main.jsx
        ├── index.css
        └── assets/
            ├── hero.png
            ├── react.svg
            └── vite.svg
```

---

## Getting Started

### Prerequisites

- Node.js 20 or newer (the Docker image uses `node:20-slim`)
- npm
- Docker and Docker Compose (optional)
- A Sarvam API key for the live voice loop and for regenerating audio

### Environment Variables

Create your local environment file from the example:

```bash
cp .env.example .env
```

| Variable | Required | Purpose |
| --- | --- | --- |
| `SARVAM_API_KEY` | Required for live voice | Used for Sarvam STT, TTS, the Sarvam LLM fallback, and `generate-audio.js`. Without it, the app runs in Zero-Key mode. |
| `GEMINI_API_KEY` | Optional (recommended) | Enables the Tier 1 Gemini failover chain. Without it, requests use the Sarvam LLM and then local rules. |
| `PORT` | Optional (default `3000`) | Port the Express server listens on. Render injects this automatically. |

### Run with Docker

```bash
docker compose up --build
```

Run detached and stop later:

```bash
docker compose up -d --build
docker compose down
```

`docker-compose.yml` uses `network_mode: host`, not a `ports:` mapping. It sets `PORT=3000`, so the app is reachable at `http://localhost:3000` directly. It also sets DNS `127.0.0.53` and `NODE_OPTIONS=--dns-result-order=ipv4first`, and reads `SARVAM_API_KEY` / `GEMINI_API_KEY` from your shell or the root `.env` via `${VAR:-}` interpolation.

Because this relies on Linux host networking (`network_mode: host` and `127.0.0.53`), macOS and Windows users should run the container with the `docker build` + `docker run -p 3000:3000` commands below instead.

To build and run the root `Dockerfile` directly:

```bash
docker build -t meevani .
docker run --rm --env-file .env -p 3000:3000 meevani
```

### Run Locally (without Docker)

```bash
# 1) Backend dependencies
cd backend
npm install

# 2) Frontend production build
cd ../frontend
npm install
npm run build

# 3) Start Express (serves frontend/dist and the /api routes)
cd ../backend
npm start
```

Open `http://localhost:3000`.

For UI-only work you can run `cd frontend && npm run dev`, but `vite.config.js` has no `/api` proxy configured. Use the production build served by Express for the full voice flow.

### Regenerating Offline Audio

Run this from the project root after editing `backend/data/rules.json` or the greeting text:

```bash
node backend/generate-audio.js
```

The script uses `SARVAM_API_KEY` from the root `.env` and writes `greeting.mp3` plus one clip per service and `officer_escalation.mp3` into `frontend/public/audio/`. The service text comes from each service's `spoken_te` field. Rebuild the frontend afterward (`cd frontend && npm run build`) or rebuild the Docker image so `frontend/dist/audio/` picks up the new files.

The greeting string is defined in `backend/generate-audio.js` and is also mirrored as the initial chat message in `frontend/src/App.jsx`. Update both if you change the wording.

---

## Deployment (Render / Docker)

1. Push the repository to GitHub.
2. In Render, create a **New Web Service** and connect the repository.
3. Choose **Docker** as the runtime. Use the default Dockerfile path (`./Dockerfile`) and leave the root directory empty.
4. Add environment variables in the Render dashboard: `SARVAM_API_KEY` (required for live voice) and `GEMINI_API_KEY` (optional but recommended). Do not set `PORT`; Render injects it, and `server.js` reads `process.env.PORT`.
5. Deploy. Render serves the app over HTTPS, which is required for browser microphone access (`getUserMedia`).
6. Keep `frontend/public/audio/*.mp3` committed. The Docker build copies `frontend/public/` into `frontend/dist/`, so the offline clips ship with the image.
7. `GET /api/status` is a simple health check that reports whether the Sarvam key is configured.

The `EXPOSE 3000` line in the `Dockerfile` is metadata only; on Render, Express binds to the injected `PORT`.

---

## Expected Impact & Risk Mitigation

**Scope note:** The figures below are target outcomes for full deployment. They have not been measured in this prototype.

**Scale & Beneficiaries.** Across Andhra Pradesh and Telangana, more than 15,000 MeeSeva, e-Seva, and Grama/Ward Sachivalayam centers are estimated to serve 300,000–500,000 citizens daily. At full deployment, MeeVani can help citizens avoid lost wages and repeat trips while reducing counter congestion for operators.

**Target Deployment Metrics**
- Reduce document-insufficiency counter rejections by at least 60% within 90 days.
- Cut repeat visits for the same service by 50%.
- Achieve >70% completion rate from QR scan to final checklist.
- Reduce average counter processing time by 25% via pre-verified document packets.

**Key Operational Risks & Mitigations**
- *High ambient counter noise:* Mitigated today via VAD silence detection and noisy-counter touch fallback cards with offline `.mp3` clips; planned client-side noise suppression will add further resilience.
- *Public QR tampering ("quishing"):* Mitigated via strict Zero-PII design (never collecting ID numbers or OTPs) and, at physical deployment, tamper-resistant verified government domain signage.

---

## Privacy & Safety Design

- **RAM-only audio:** `server.js` configures Multer with `multer.memoryStorage()`, so uploaded audio stays in memory for the request and is not written to disk by the app.
- **No database or audio persistence:** There is no database, no server-side session store, and no user audio files are saved. Conversation history lives in browser memory (`historyRef`); `historyRef.current.slice(-6)` sends the last 6 messages (up to 3 user/assistant turns), not 6 full turns.
- **Prompt-level Zero-PII rules:** The system prompt instructs the model never to ask for or repeat Aadhaar numbers, OTPs, or personal IDs. The UI warns citizens not to speak ID numbers or OTPs, and the downloaded checklist includes the same reminder.
- **Client-side exports only:** The `.txt` checklist and Print/PDF output are generated in the browser; nothing is uploaded to a storage service.
- **Third-party processing:** Audio is sent to Sarvam for STT/TTS, and text is sent to Gemini or Sarvam for LLM replies. Treat those providers' data policies as part of your deployment.
- **Logs can contain PII:** `server.js` prints the transcript and reply to stdout with `console.log`. Treat server logs as sensitive and redact or disable them before production use.
- **Secrets stay out of git and images:** `.env` is listed in both `.gitignore` and `.dockerignore`; API keys are supplied through environment variables.
