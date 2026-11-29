const express = require("express");
const multer = require("multer");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../.env") });

const rules = require("./data/rules.json");
const app = express();
const upload = multer({ storage: multer.memoryStorage() });
const PORT = process.env.PORT || 3000;

app.use(express.json());

function matchService(transcript = "") {
  const text = transcript.toLowerCase();

  for (const service of rules.services || []) {
    if (Array.isArray(service.keywords)) {
      const hit = service.keywords.some((kw) =>
        text.includes(kw.toLowerCase()),
      );
      if (hit) return service;
    }
  }

  return rules.escalation;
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
    console.log("Received audio:", req.file.size, "bytes,", req.file.mimetype);
    require("fs").writeFileSync(
      path.join(__dirname, "last_recording.webm"),
      req.file.buffer,
    );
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

    // 2. Deterministic rule matching
    const matched = matchService(transcript);

    // 3. Text-to-Speech (Sarvam Bulbul v3 - Telugu voice)
    const ttsRes = await fetch("https://api.sarvam.ai/text-to-speech", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-subscription-key": apiKey,
      },
      body: JSON.stringify({
        text: matched.spoken_te,
        language_code: "te-IN",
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
      service: matched,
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

// Express v5-safe SPA fallback
app.use((req, res) => {
  res.sendFile(path.join(distPath, "index.html"));
});

app.listen(PORT, () => {
  console.log(`MeeVani running on http://localhost:${PORT}`);
});
