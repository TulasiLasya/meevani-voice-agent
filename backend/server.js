const express = require("express");
const multer = require("multer");
const path = require("path");
const { detectIntentNLP } = require("./nlp");
require("dotenv").config({ path: path.join(__dirname, "../.env") });

const rules = require("./data/rules.json");

const app = express();
const upload = multer({ storage: multer.memoryStorage() });
const PORT = process.env.PORT || 3000;

app.use(express.json());

// Ordered failover chain for Gemini API (tries next on 503/429/5xx/timeout)
const GEMINI_FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.6-flash",
  "gemini-3.8-flash",
];

const SYSTEM_PROMPT = `You are MeeVani, an intelligent, warm, civic service voice assistant at an Andhra Pradesh / Telangana MeeSeva and Grama Sachivalayam counter.

Verified service rules (ONLY use facts from this JSON for fees, timelines, and required documents—never invent rules):
${JSON.stringify(rules)}

Language Matching Rule (STRICT):
- ALWAYS match the language of the citizen's LATEST message, even if earlier messages in the conversation were in another language.
- If the LATEST message is in full English (e.g., "Actually, I want to update Aadhaar address"), reply in clear Indian English and set language_code to "en-IN".
- If the LATEST message is in Telugu or Tenglish (e.g., "Aadhaar lo address marchali"), reply in natural spoken Telugu (Telugu script) and set language_code to "te-IN".
- Understand all Telugu regional dialects and rural slangs (Telangana, Coastal Andhra, Rayalaseema) such as "తెల్ల కార్డు / బియ్యం కార్డు" (Ration Card), "ఆదాయం పత్రం" (Income Certificate), "కులం కాగితం" (Caste Certificate), and "చిరునామా మార్పు" (Aadhaar Address Update).

How to handle every type of question intelligently:
1. Supported civic services (Aadhaar address update, Income Certificate, Caste Certificate, Ration/Rice Card member addition):
   - Answer ONLY what the citizen specifically asked (e.g., fee, rent house proof, xerox copies) instead of dumping the full checklist.
   - Set service_id to the matching id ("aadhaar_address", "income_cert", "caste_cert", or "ration_add").
2. Questions outside your live knowledge (e.g., "When will sir come?", "Sir ఎప్పుడు వస్తారు?", live queue/token number, lunch timings, general chitchat):
   - Honestly state that you don't have live office/staff schedule info, suggest asking at the counter inside, and offer to help with document checklists in the meantime.
   - Set service_id to "none" (do NOT show an unrelated service card).
3. NRIs or users outside Andhra Pradesh / Telangana (e.g., living in the US):
   - Explain clearly in their language that MeeSeva and Grama Sachivalayam counter rules apply to local residents in AP/Telangana and usually require in-person verification or biometrics.
   - Advise checking the official UIDAI/NRI portal or having local family members consult the Helpdesk Officer / VRO, and set service_id to "none".
4. Complex or unsupported government services (e.g., Voter ID, land mutation, passport, pension):
   - Politely direct them to the Helpdesk Officer or VRO with their original IDs and set service_id to "officer_escalation".
5. Greetings or closing ("hello", "thanks", "okay bye", "ధన్యవాదాలు", "సరే ఉంటా", "సరే ఇంకా ఉంటా", "వెళ్తున్నాను"):
   - Reply warmly. If they are saying goodbye or done, set end_session to true. Set service_id to "none".

Style & Safety Rules:
- Keep replies to 2 to 3 short spoken sentences. Avoid markdown, bullets, or symbols.
- For Telugu replies, write numbers in Telugu words (డెబ్భై ఐదు రూపాయలు, not 75).
- Never ask for or repeat Aadhaar numbers, OTPs, or personal IDs.
- Output ONLY valid JSON matching: {"service_id": "aadhaar_address" | "income_cert" | "caste_cert" | "ration_add" | "officer_escalation" | "none", "language_code": "te-IN" | "en-IN", "reply_text": "your spoken reply", "end_session": false}`;

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    service_id: {
      type: "STRING",
      enum: [
        "aadhaar_address",
        "income_cert",
        "caste_cert",
        "ration_add",
        "officer_escalation",
        "none",
      ],
    },
    language_code: {
      type: "STRING",
      enum: ["te-IN", "en-IN"],
    },
    reply_text: { type: "STRING" },
    end_session: { type: "BOOLEAN" },
  },
  required: ["service_id", "language_code", "reply_text", "end_session"],
};

function parseLLMOutput(raw, fallbackMatched) {
  if (!raw || !raw.trim()) return null;

  try {
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error("No JSON object found");
    const parsed = JSON.parse(jsonMatch[0]);

    const replyText = (parsed.reply_text || parsed.reply_te || "").trim();
    if (!replyText) return null;

    let matched = fallbackMatched;
    if (parsed.service_id === null || parsed.service_id === "none") {
      matched = null;
    } else if (parsed.service_id === "officer_escalation") {
      matched = rules.escalation;
    } else if (parsed.service_id) {
      matched =
        (rules.services || []).find((s) => s.id === parsed.service_id) || null;
    }

    return {
      replyText,
      replyLang:
        parsed.language_code === "en-IN" || parsed.language_code === "te-IN"
          ? parsed.language_code
          : /[\u0C00-\u0C7F]/.test(replyText)
            ? "te-IN"
            : "en-IN",
      endSession:
        typeof parsed.end_session === "boolean" ? parsed.end_session : false,
      matched,
    };
  } catch {
    // Strip stray JSON/fences so raw JSON is never spoken or shown
    const safeText = raw
      .replace(/\{[\s\S]*\}/g, "")
      .replace(/```json|```/g, "")
      .trim();
    if (!safeText) return null;

    return {
      replyText: safeText,
      replyLang: /[\u0C00-\u0C7F]/.test(safeText) ? "te-IN" : "en-IN",
      endSession: false,
      matched: fallbackMatched,
    };
  }
}

async function generateReplyWithFallback({
  geminiKey,
  sarvamKey,
  history,
  userPrompt,
  fallbackMatched,
}) {
  // Tier 1: Try each Gemini model in order
  if (geminiKey) {
    const geminiContents = [
      ...history.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      })),
      { role: "user", parts: [{ text: userPrompt }] },
    ];

    for (const model of GEMINI_FALLBACK_MODELS) {
      try {
        const llmRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": geminiKey,
            },
            signal: AbortSignal.timeout(10000),
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
              contents: geminiContents,
              generationConfig: {
                temperature: 0.3,
                maxOutputTokens: 1024,
                responseMimeType: "application/json",
                responseSchema: RESPONSE_SCHEMA,
              },
            }),
          },
        );

        if (llmRes.ok) {
          const llmData = await llmRes.json();
          const raw = llmData.candidates?.[0]?.content?.parts?.[0]?.text || "";
          const parsed = parseLLMOutput(raw, fallbackMatched);
          if (parsed) {
            console.log(`LLM Success [${model}]:`, raw);
            return parsed;
          }
          console.warn(
            `Empty/unparseable response from ${model}, trying next model...`,
          );
          continue;
        }

        const errText = await llmRes.text();
        console.warn(`Gemini [${model}] failed (${llmRes.status}):`, errText);

        // Stop trying other Gemini models if the API key itself is invalid
        if (llmRes.status === 401 || llmRes.status === 403) break;
      } catch (err) {
        console.warn(
          `Gemini [${model}] request error (${err.message}), trying next model...`,
        );
      }
    }
  } else {
    console.warn("GEMINI_API_KEY missing — falling back to Sarvam LLM.");
  }

  // Tier 2: Cross-provider fallback to Sarvam LLM
  if (sarvamKey) {
    try {
      const sarvamRes = await fetch(
        "https://api.sarvam.ai/v1/chat/completions",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "api-subscription-key": sarvamKey,
          },
          signal: AbortSignal.timeout(10000),
          body: JSON.stringify({
            model: "sarvam-105b-conversations",
            temperature: 0.3,
            max_tokens: 400,
            messages: [
              { role: "system", content: SYSTEM_PROMPT },
              ...history,
              { role: "user", content: userPrompt },
            ],
          }),
        },
      );

      if (sarvamRes.ok) {
        const sarvamData = await sarvamRes.json();
        const raw = sarvamData.choices?.[0]?.message?.content || "";
        const parsed = parseLLMOutput(raw, fallbackMatched);
        if (parsed) {
          console.log("LLM Success [sarvam-105b-conversations fallback]:", raw);
          return parsed;
        }
      } else {
        console.warn(
          "Sarvam LLM fallback error:",
          sarvamRes.status,
          await sarvamRes.text(),
        );
      }
    } catch (err) {
      console.warn("Sarvam LLM fallback request error:", err.message);
    }
  }

  // Tier 3: Signal caller to use local NLP + rules.json fallback
  return null;
}

async function synthesizeSpeech(apiKey, text, languageCode) {
  const ttsRes = await fetch("https://api.sarvam.ai/text-to-speech", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "api-subscription-key": apiKey,
    },
    body: JSON.stringify({
      text,
      language_code: languageCode,
      model: "bulbul:v3",
      speaker: "priya",
      pace: 0.95,
      speech_sample_rate: 24000,
    }),
  });
  const ttsData = await ttsRes.json();

  if (!ttsRes.ok) {
    throw new Error(
      `TTS Error (${ttsRes.status}): ${ttsData.error?.message || JSON.stringify(ttsData)}`,
    );
  }
  return ttsData.audios ? ttsData.audios[0] : null;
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
  const mimeType = req.file.mimetype || "audio/webm";
  const ext =
    mimeType.includes("mp4") || mimeType.includes("m4a")
      ? "m4a"
      : mimeType.includes("ogg")
        ? "ogg"
        : "webm";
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
    // 1. Speech-to-Text (Sarvam Saaras v4 — no narrow keyterms bias)
    const mimeType = req.file.mimetype || "audio/webm";
    const ext = mimeType.includes("ogg") ? "ogg" : "webm";
    const formData = new FormData();
    const audioBlob = new Blob([req.file.buffer], { type: mimeType });

    formData.append("file", audioBlob, `query.${ext}`);
    formData.append("model", "saaras:v4");
    formData.append("mode", "codemix");
    formData.append("language_code", "te-IN");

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

    const transcript = (sttData.transcript || "").trim();
    console.log("Transcript:", transcript);

    if (!transcript) {
      const replyText =
        "క్షమించండి, నాకు స్పష్టంగా వినిపించలేదు. దయచేసి మళ్ళీ చెప్పండి.";
      const audioBase64 = await synthesizeSpeech(apiKey, replyText, "te-IN");
      return res.json({
        transcript: "",
        replyText,
        replyLang: "te-IN",
        service: null,
        endSession: false,
        audioBase64,
      });
    }

    // 2. Fast-path for short goodbyes / thank-yous
    const isGoodbye =
      /^(ok(ay)?[,\s]*)?(thank(s|\s+you)|bye|goodbye|that'?s\s+all|done)[.!]?$/i.test(
        transcript,
      ) ||
      /(ధన్యవాదాలు|సరే\s*ఉంటా|సరే\s*ఇంకా\s*ఉంటా|సరే\s*అయితే\s*bye|వెళ్తున్నాను)/i.test(
        transcript,
      );

    if (isGoodbye) {
      const isTelugu = /[\u0C00-\u0C7F]/.test(transcript);
      const replyLang = isTelugu ? "te-IN" : "en-IN";
      const replyText = isTelugu
        ? "ధన్యవాదాలు! మీకు మళ్ళీ సహాయం కావాలంటే నన్ను అడగండి. శుభదినం!"
        : "You're welcome! Feel free to ask anytime. Have a great day!";

      const audioBase64 = await synthesizeSpeech(apiKey, replyText, replyLang);
      return res.json({
        transcript,
        replyText,
        replyLang,
        service: null,
        endSession: true,
        audioBase64,
      });
    }

    // 3. Lightweight NLP slang/fuzzy detection
    const nlpResult = detectIntentNLP(transcript);
    console.log("NLP Detection:", nlpResult);

    let matched =
      nlpResult.serviceId && nlpResult.confidence >= 2
        ? (rules.services || []).find((s) => s.id === nlpResult.serviceId) ||
          null
        : null;

    // Parse & sanitize multi-turn history from frontend
    let history = [];
    try {
      if (req.body?.history) {
        history = JSON.parse(req.body.history)
          .filter((m) => m && typeof m.content === "string" && m.content.trim())
          .slice(-6);
      }
    } catch {
      history = [];
    }

    // 4. Intelligent Reasoning with Multi-Model Failover
    const geminiKey = process.env.GEMINI_API_KEY?.trim();
    const isTeluguInput = /[\u0C00-\u0C7F]/.test(transcript);
    let replyLang = isTeluguInput ? "te-IN" : "en-IN";
    let replyText = matched
      ? matched.spoken_te
      : isTeluguInput
        ? "క్షమించండి, ఆ విషయం గురించి నాకు పూర్తి సమాచారం లేదు. దయచేసి లోపల ఉన్న హెల్ప్‌డెస్క్‌లో అడగండి."
        : "Sorry, I don't have full details on that right now. Please check with the helpdesk officer inside.";
    let endSession = false;

    const userPrompt =
      nlpResult.serviceId && nlpResult.confidence >= 2
        ? `${transcript}\n[NLP Hint (optional, ignore if conversation context differs): service=${nlpResult.serviceId}]`
        : transcript;

    const llmResult = await generateReplyWithFallback({
      geminiKey,
      sarvamKey: apiKey,
      history,
      userPrompt,
      fallbackMatched: matched,
    });

    if (llmResult) {
      replyText = llmResult.replyText;
      replyLang = llmResult.replyLang;
      endSession = llmResult.endSession;
      matched = llmResult.matched;
    }

    // Never send Telugu script to TTS with en-IN
    if (/[\u0C00-\u0C7F]/.test(replyText)) {
      replyLang = "te-IN";
    }

    console.log(`Reply (${replyLang}):`, replyText);

    // 5. Text-to-Speech (Sarvam Bulbul v3)
    const audioBase64 = await synthesizeSpeech(apiKey, replyText, replyLang);

    res.json({
      transcript,
      replyText,
      replyLang,
      service: matched,
      endSession,
      audioBase64,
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
