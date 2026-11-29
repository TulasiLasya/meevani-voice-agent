const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../.env") });

const rules = require("./data/rules.json");

const apiKey = process.env.SARVAM_API_KEY?.trim();
if (!apiKey) {
  console.error("Error: SARVAM_API_KEY is missing in .env");
  process.exit(1);
}

const outDir = path.join(__dirname, "../frontend/public/audio");
fs.mkdirSync(outDir, { recursive: true });

async function generateClip(id, text, languageCode = "te-IN") {
  console.log(`Generating ${id}.mp3...`);
  const res = await fetch("https://api.sarvam.ai/text-to-speech", {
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
      output_audio_codec: "mp3",
    }),
  });

  const data = await res.json();
  if (!res.ok || !data.audios?.[0]) {
    console.error(`Failed for ${id}:`, res.status, data);
    return;
  }

  const audioBuffer = Buffer.from(data.audios[0], "base64");
  fs.writeFileSync(path.join(outDir, `${id}.mp3`), audioBuffer);
  console.log(`Saved ${id}.mp3`);
}

async function main() {
  // Bilingual instant greeting clip
  await generateClip(
    "greeting",
    "నమస్కారం! మీవాణికి స్వాగతం. మీసేవ సేవల గురించి మీకు ఎలా సహాయం చేయగలను? Feel free to ask in Telugu or English.",
    "te-IN",
  );

  const items = [...(rules.services || []), rules.escalation].filter(Boolean);
  for (const item of items) {
    if (item.id && item.spoken_te) {
      await generateClip(item.id, item.spoken_te, "te-IN");
    }
  }
  console.log("All audio clips generated.");
}

main().catch(console.error);
