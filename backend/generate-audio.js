const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../.env") });

const rules = require("./data/rules.json");
const outDir = path.join(__dirname, "../frontend/public/audio");
fs.mkdirSync(outDir, { recursive: true });

async function generateClip(id, text) {
  const res = await fetch("https://api.sarvam.ai/text-to-speech", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "api-subscription-key": process.env.SARVAM_API_KEY
    },
    body: JSON.stringify({
      text,
      language_code: "te-IN",
      model: "bulbul:v3",
      speaker: "priya",
      pace: 0.95,
      speech_sample_rate: 24000,
      output_audio_codec: "mp3"
    })
  });
  
  const data = await res.json();
  if (!data.audios?.[0]) {
    console.error(`Failed for ${id}:`, data);
    return;
  }

  const buffer = Buffer.from(data.audios[0], "base64");
  fs.writeFileSync(path.join(outDir, `${id}.mp3`), buffer);
  console.log(`Saved frontend/public/audio/${id}.mp3`);
}

async function main() {
  if (!process.env.SARVAM_API_KEY) {
    console.error("Add SARVAM_API_KEY to your root .env file first.");
    process.exit(1);
  }
  const items = [...rules.services, rules.escalation];
  for (const item of items) {
    await generateClip(item.id, item.spoken_te);
  }
}

main();