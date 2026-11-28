const express = require("express");
const cors = require("cors");
const multer = require("multer");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../.env") });

const rules = require("./data/rules.json");
const app = express();
const upload = multer({ storage: multer.memoryStorage() });

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "../frontend/dist")));

app.get("/api/status", (req, res) => {
  res.json({ keyConfigured: Boolean(process.env.SARVAM_API_KEY) });
});

function matchService(transcript) {
  const text = (transcript || "").toLowerCase();
  for (const service of rules.services) {
    if (service.keywords.some((kw) => text.includes(kw.toLowerCase()))) {
      return service;
    }
  }
  return rules.escalation;
}

app.post("/api/voice", upload.single("audio"), async (req, res) => {
  const apiKey = process.env.SARVAM_API_KEY;
  if (!apiKey) {
    return res.status(200).json({
      keyMissing: true,
      message:
        "SARVAM_API_KEY not set. Add it in .env or tap a service card below.",
    });
  }

  try {
    // 1. Speech-to-Text
    const formData = new FormData();
    const audioBlob = new Blob([req.file.buffer], { type: req.file.mimetype || "audio/webm" });
    formData.append("file", audioBlob, "query.webm");
    formData.append("model", "saaras:v4");
    formData.append("mode", "codemix");

    const sttRes = await fetch("https://api.sarvam.ai/speech-to-text", {
      method: "POST",
      headers: { "api-subscription-key": apiKey },
      body: formData
    });
    const sttData = await sttRes.json();

    if (!sttRes.ok) {
      console.error("Sarvam STT error:", sttRes.status, sttData);
      return res.status(502).json({
        error: `STT Error (${sttRes.status}): ${sttData.error?.message || JSON.stringify(sttData)}`
      });
    }

    const transcript = sttData.transcript || "";
    console.log("Transcript:", transcript);

    // 2. Match against rules.json
    const matched = matchService(transcript);

    // 3. Text-to-Speech (Telugu-compatible voice)
    const ttsRes = await fetch("https://api.sarvam.ai/text-to-speech", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-subscription-key": apiKey
      },
      body: JSON.stringify({
        text: matched.spoken_te,
        language_code: "te-IN",
        model: "bulbul:v3",
        speaker: "priya",
        pace: 0.95,
        speech_sample_rate: 24000
      })
    });
    const ttsData = await ttsRes.json();

    if (!ttsRes.ok) {
      console.error("Sarvam TTS error:", ttsRes.status, ttsData);
      return res.status(502).json({
        error: `TTS Error (${ttsRes.status}): ${ttsData.error?.message || JSON.stringify(ttsData)}`
      });
    }

    res.json({
      transcript,
      service: matched,
      audioBase64: ttsData.audios ? ttsData.audios[0] : null
    });
  } catch (err) {
    console.error("Voice pipeline error:", err);
    res.status(500).json({ error: err.message || "Voice processing failed." });
  }
});
app.get("/api/service/:id", (req, res) => {
  const found =
    rules.services.find((s) => s.id === req.params.id) || rules.escalation;
  res.json({ service: found });
});

app.use("{*path}", (req, res) => {
  res.sendFile(path.join(__dirname, "../frontend/dist/index.html"));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () =>
  console.log(`MeeVani running on http://localhost:${PORT}`),
);
