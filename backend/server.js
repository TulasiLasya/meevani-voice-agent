const express = require("express");
const multer = require("multer");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../.env") });

const rules = require("./data/rules.json");

const app = express();
const upload = multer({ storage: multer.memoryStorage() });
const PORT = process.env.PORT || 3000;

app.use(express.json());

const SYSTEM_PROMPT = `You are MeeVani, an intelligent, warm, civic service voice assistant at an Andhra Pradesh / Telangana MeeSeva and Grama Sachivalayam counter.

Verified service rules (ONLY use facts from this JSON for fees, timelines, and required documents—never invent rules):
${JSON.stringify(rules)}

Language Matching Rule (STRICT):
- ALWAYS match the language of the citizen's LATEST message, even if earlier messages in the conversation were in another language.
- If the LATEST message is in full English (e.g., "Actually, I want to update Aadhaar address"), you MUST reply in clear Indian English and set "language_code": "en-IN".
- If the LATEST message is in Telugu or Tenglish (e.g., "Aadhaar lo address marchali"), reply in natural spoken Telugu (Telugu script) and set "language_code": "te-IN".

How to handle every type of question intelligently:
1. Supported civic services (Aadhaar address update, Income Certificate, Caste Certificate, Ration/Rice Card member addition):
   - Answer ONLY what the citizen specifically asked (e.g., fee, rent house proof, xerox copies) instead of dumping the full checklist.
   - Set "service_id" to the matching id ("aadhaar_address", "income_cert", "caste_cert", or "ration_add").
2. Questions outside your live knowledge (e.g., "When will sir come?", "Sir ఎప్పుడు వస్తారు?", live queue/token number, lunch timings, general chitchat):
   - Honestly state that you don't have live office/staff schedule info, suggest asking at the counter inside, and offer to help with document checklists in the meantime.
   - Set "service_id" to null (do NOT show an unrelated service card).
3. NRIs or users outside Andhra Pradesh / Telangana (e.g., living in the US):
   - Explain clearly in English that MeeSeva and Grama Sachivalayam counter rules apply to local residents in AP/Telangana and usually require in-person verification or biometrics.
   - Advise checking the official UIDAI/NRI portal or having local family members consult the Helpdesk Officer / VRO, and set "service_id" to null.
4. Complex or unsupported government services (e.g., land mutation, passport, pension dispute):
   - Politely direct them to the Helpdesk Officer or VRO with their original IDs and set "service_id" to "officer_escalation".
5. Greetings or closing ("hello", "thanks", "okay bye", "ధన్యవాదాలు"):
   - Reply warmly. If they are done, set "end_session": true. Set "service_id" to null.

Style & Safety Rules:
- Keep replies to 2 to 3 short spoken sentences. Avoid markdown, bullets, or symbols.
- For Telugu replies, write numbers in Telugu words (డెబ్భై ఐదు రూపాయలు, not 75).
- Never ask for or repeat Aadhaar numbers, OTPs, or personal IDs.
- Reply ONLY with valid JSON:
{"service_id": "aadhaar_address" | "income_cert" | "caste_cert" | "ration_add" | "officer_escalation" | null, "language_code": "te-IN" | "en-IN", "reply_text": "your spoken reply", "end_session": false}
- Output ONLY a single raw JSON object starting with { and ending with }. Do NOT write any text before or after the JSON:
{"service_id": "aadhaar_address" | "income_cert" | "caste_cert" | "ration_add" | "officer_escalation" | null, "language_code": "te-IN" | "en-IN", "reply_text": "your spoken reply", "end_session": false}`;

function matchService(transcript = "") {
  const text = transcript.toLowerCase();
  for (const service of rules.services || []) {
    if (Array.isArray(service.keywords)) {
      if (service.keywords.some((kw) => text.includes(kw.toLowerCase()))) {
        return service;
      }
    }
  }
  return null;
}

app.get("/api/status", (req, res) => {
  res.json({
    keyConfigured: Boolean(
      process.env.SARVAM_API_KEY && process.env.SARVAM_API_KEY.trim(),
    ),
  });
});

app.get("/api/service/:id", (req, res) => {
  const { id } = req.params;
  if (id === rules.escalation?.id) {
    return res.json({ service: rules.escalation });
  }
  const found = (rules.services || []).find((s) => s.id === id);
  res.json({ service: found || rules.escalation });
});

app.post("/api/voice", upload.single("audio"), async (req, res) => {
  const apiKey = process.env.SARVAM_API_KEY?.trim();

  if (!apiKey) {
    return res.json({
      keyMissing: true,
      message:
        "SARVAM_API_KEY is not configured. Use the sample queries or fallback cards below.",
    });
  }

  if (!req.file || !req.file.buffer?.length) {
    return res.status(400).json({ error: "Empty audio file received." });
  }

  try {
    // 1. Speech-to-Text (Sarvam Saaras v4)
    const mimeType = req.file.mimetype || "audio/webm";
    const ext = mimeType.includes("ogg") ? "ogg" : "webm";
    const formData = new FormData();
    const audioBlob = new Blob([req.file.buffer], { type: mimeType });

    formData.append("file", audioBlob, `query.${ext}`);
    formData.append("model", "saaras:v4");
    formData.append("mode", "codemix");
    formData.append(
      "keyterms",
      JSON.stringify([
        "MeeSeva",
        "Grama Sachivalayam",
        "Aadhaar",
        "VRO",
        "Rice Card",
        "TC",
        "Income Certificate",
      ]),
    );

    const sttRes = await fetch("https://api.sarvam.ai/speech-to-text", {
      method: "POST",
      headers: { "api-subscription-key": apiKey },
      body: formData,
    });
    const sttData = await sttRes.json();

    if (!sttRes.ok) {
      console.error("Sarvam STT error:", sttRes.status, sttData);
      return res.status(502).json({
        error: `STT Error (${sttRes.status}): ${sttData.error?.message || JSON.stringify(sttData)}`,
      });
    }

    const transcript = sttData.transcript || "";
    console.log("Transcript:", transcript);

    // Parse multi-turn history from frontend
    let history = [];
    try {
      if (req.body?.history) {
        history = JSON.parse(req.body.history).slice(-6);
      }
    } catch {
      history = [];
    }

    // 2. Intelligent Reasoning (Sarvam 105B Conversations)
    let matched = matchService(transcript);
    let replyText = matched
      ? matched.spoken_te
      : "క్షమించండి, ఆ విషయం గురించి నాకు పూర్తి సమాచారం లేదు. దయచేసి లోపల ఉన్న హెల్ప్‌డెస్క్‌లో అడగండి.";
    let replyLang = "te-IN";
    let endSession = false;

    const llmRes = await fetch("https://api.sarvam.ai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-subscription-key": apiKey,
      },
      body: JSON.stringify({
        model: "sarvam-105b-conversations",
        temperature: 0.4,
        max_tokens: 300,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          ...history,
          { role: "user", content: transcript },
        ],
      }),
    });

    if (llmRes.ok) {
      const llmData = await llmRes.json();
      const raw = llmData.choices?.[0]?.message?.content || "";
      console.log("LLM Raw:", raw);

      try {
        // Extract the JSON object even if the model puts extra text before/after it
        const jsonMatch = raw.match(/\{[\s\S]*\}/);
        if (!jsonMatch) throw new Error("No JSON object found");

        const parsed = JSON.parse(jsonMatch[0]);

        if (parsed.reply_text || parsed.reply_te) {
          replyText = parsed.reply_text || parsed.reply_te;
        }
        if (
          parsed.language_code === "en-IN" ||
          parsed.language_code === "te-IN"
        ) {
          replyLang = parsed.language_code;
        }
        if (typeof parsed.end_session === "boolean") {
          endSession = parsed.end_session;
        }

        if (parsed.service_id === null) {
          matched = null;
        } else if (parsed.service_id === "officer_escalation") {
          matched = rules.escalation;
        } else if (parsed.service_id) {
          const byId = (rules.services || []).find(
            (s) => s.id === parsed.service_id,
          );
          matched = byId || null;
        }
      } catch {
        // Strip any stray JSON braces so raw JSON is never spoken or shown
        const safeText = raw
          .replace(/\{[\s\S]*\}/g, "")
          .replace(/```json|```/g, "")
          .trim();
        if (safeText) replyText = safeText;
      }
    } else {
      console.error("Sarvam LLM error:", llmRes.status, await llmRes.text());
    }

    console.log(`Reply (${replyLang}):`, replyText);

    // 3. Text-to-Speech (Sarvam Bulbul v3)
    const ttsRes = await fetch("https://api.sarvam.ai/text-to-speech", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-subscription-key": apiKey,
      },
      body: JSON.stringify({
        text: replyText,
        language_code: replyLang,
        model: "bulbul:v3",
        speaker: "priya",
        pace: 0.95,
        speech_sample_rate: 24000,
      }),
    });
    const ttsData = await ttsRes.json();

    if (!ttsRes.ok) {
      console.error("Sarvam TTS error:", ttsRes.status, ttsData);
      return res.status(502).json({
        error: `TTS Error (${ttsRes.status}): ${ttsData.error?.message || JSON.stringify(ttsData)}`,
      });
    }

    res.json({
      transcript,
      replyText,
      replyLang,
      service: matched,
      endSession,
      audioBase64: ttsData.audios ? ttsData.audios[0] : null,
    });
  } catch (err) {
    console.error("Voice pipeline error:", err);
    res.status(500).json({ error: err.message || "Voice processing failed." });
  }
});

// Serve built React frontend
const distPath = path.join(__dirname, "../frontend/dist");
app.use(express.static(distPath));

app.use((req, res) => {
  res.sendFile(path.join(distPath, "index.html"));
});

app.listen(PORT, () => {
  console.log(`MeeVani running on http://localhost:${PORT}`);
});
