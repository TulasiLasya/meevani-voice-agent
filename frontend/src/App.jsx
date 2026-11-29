import { useEffect, useRef, useState } from "react";
import "./App.css";

const FALLBACK_CARDS = [
  { id: "aadhaar_address", label: "Aadhaar Address Update" },
  { id: "income_cert", label: "Income Certificate" },
  { id: "caste_cert", label: "Caste Certificate" },
  { id: "ration_add", label: "Ration Card Member Add" }
];

const SAMPLE_QUERIES = [
  "Aadhaar lo address marchali",
  "Current bill tho aadhaar",
  "Income certificate scholarship",
  "Caste certificate TC ledu",
  "Ration card lo peru add cheyali"
];

export default function App() {
  const [keyConfigured, setKeyConfigured] = useState(true);
  const [status, setStatus] = useState("IDLE"); // IDLE | RECORDING | PROCESSING | SPEAKING
  const [transcript, setTranscript] = useState("");
  const [service, setService] = useState(null);
  const [showBadges, setShowBadges] = useState(false);
  const [notice, setNotice] = useState("");

  const recorderRef = useRef(null);
  const chunksRef = useRef([]);
  const audioRef = useRef(null);

  useEffect(() => {
    fetch("/api/status")
      .then((res) => res.json())
      .then((data) => setKeyConfigured(Boolean(data.keyConfigured)))
      .catch(() => setKeyConfigured(false));
  }, []);

  function stopCurrentAudio() {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
  }

  async function toggleRecording() {
    if (status === "RECORDING") {
      recorderRef.current.stop();
      setStatus("PROCESSING");
      return;
    }

    stopCurrentAudio();
    setNotice("");
    setService(null);
    setShowBadges(false);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferredMime = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/ogg;codecs=opus",
        "audio/ogg"
      ].find((type) => MediaRecorder.isTypeSupported(type));

      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      chunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());

        const actualType = recorder.mimeType || preferredMime || "audio/webm";
        const ext = actualType.includes("ogg") ? "ogg" : "webm";
        const audioBlob = new Blob(chunksRef.current, { type: actualType });

        if (audioBlob.size === 0) {
          setNotice("No audio captured. Speak for 2–3 seconds before clicking Stop.");
          setStatus("IDLE");
          return;
        }

        const formData = new FormData();
        formData.append("audio", audioBlob, `query.${ext}`);

        try {
          const res = await fetch("/api/voice", { method: "POST", body: formData });
          const data = await res.json();

          if (data.keyMissing) {
            setNotice(data.message);
            setStatus("IDLE");
            return;
          }

          if (!res.ok || data.error) {
            setNotice(data.error || "Voice processing failed.");
            setStatus("IDLE");
            return;
          }

          setTranscript(data.transcript || "");
          setService(data.service);

          // Live Mode: Play Sarvam TTS audio first, then animate badges
          if (data.audioBase64) {
            setStatus("SPEAKING");
            const audio = new Audio("data:audio/wav;base64," + data.audioBase64);
            audioRef.current = audio;
            audio.onended = () => setStatus("IDLE");
            audio.onerror = () => {
              setNotice("Failed to play returned audio.");
              setShowBadges(true);
              setStatus("IDLE");
            };
            audio.play().catch(() => {
              setShowBadges(true);
              setStatus("IDLE");
            });
            setTimeout(() => setShowBadges(true), 800);
          } else {
            setShowBadges(true);
            setStatus("IDLE");
          }
        } catch {
          setNotice("Failed to communicate with voice server.");
          setStatus("IDLE");
        }
      };

      recorderRef.current = recorder;
      recorder.start();
      setStatus("RECORDING");
    } catch {
      setNotice("Microphone access unavailable or denied. Tap a card below.");
      setStatus("IDLE");
    }
  }

  async function selectService(serviceId, spokenText = "") {
    stopCurrentAudio();
    setNotice("");
    setTranscript(spokenText);
    setShowBadges(false);

    try {
      const res = await fetch(`/api/service/${serviceId}`);
      const data = await res.json();
      setService(data.service);

      // Zero-Key / Fallback Mode: Play pre-generated Sarvam MP3
      setStatus("SPEAKING");
      const audio = new Audio(`/audio/${serviceId}.mp3`);
      audioRef.current = audio;
      audio.onended = () => setStatus("IDLE");
      audio.onerror = () => {
        setNotice(`Audio clip missing (/audio/${serviceId}.mp3). Run "node backend/generate-audio.js".`);
        setShowBadges(true);
        setStatus("IDLE");
      };
      audio.play().catch(() => {
        setShowBadges(true);
        setStatus("IDLE");
      });
      setTimeout(() => setShowBadges(true), 800);
    } catch {
      setNotice("Could not load service rules.");
      setStatus("IDLE");
    }
  }

  function simulateQuery(text) {
    const lower = text.toLowerCase();
    if (lower.includes("aadhaar") || lower.includes("current bill")) {
      selectService("aadhaar_address", text);
    } else if (lower.includes("income")) {
      selectService("income_cert", text);
    } else if (lower.includes("caste")) {
      selectService("caste_cert", text);
    } else if (lower.includes("ration")) {
      selectService("ration_add", text);
    } else {
      selectService("officer_escalation", text);
    }
  }

  return (
    <div className="container">
      <header>
        <h1>
          MeeVani <span className="badge-tag">MeeSeva / Sachivalayam</span>
        </h1>
        <p>Voice-First Civic Service Assistant (Telugu &amp; English)</p>
      </header>

      {!keyConfigured && (
        <div className="banner">
          <strong>Zero-Key Mode:</strong> Server is running without an API key. You can tap the quick sample queries or touch cards below to test.
        </div>
      )}

      {notice && <div className="banner">{notice}</div>}

      <div className="mic-section">
        <button
          onClick={toggleRecording}
          disabled={status === "PROCESSING"}
          className={`mic-button ${status === "RECORDING" ? "recording" : ""}`}
        >
          {status === "RECORDING" ? (
            <>
              <span>Stop</span>
              <small style={{ fontSize: 11, fontWeight: "normal" }}>Listening...</small>
            </>
          ) : status === "PROCESSING" ? (
            <span>Analyzing...</span>
          ) : status === "SPEAKING" ? (
            <span>Speaking...</span>
          ) : (
            <>
              <span>Tap to Speak</span>
              <small style={{ fontSize: 11, fontWeight: "normal" }}>మాట్లాడండి</small>
            </>
          )}
        </button>
        <p className="mic-subtext">
          Zero-PII Safe: Never speak your ID numbers or OTPs out loud.
        </p>
      </div>

      <div className="pills-container">
        {SAMPLE_QUERIES.map((q, idx) => (
          <button key={idx} className="pill-button" onClick={() => simulateQuery(q)}>
            "{q}"
          </button>
        ))}
      </div>

      {transcript && (
        <div className="transcript-box">
          <strong>Citizen Spoke:</strong> {transcript}
        </div>
      )}

      {service && showBadges && (
        <div className="service-card">
          <h2>{service.title}</h2>
          <div className="meta-row">
            <span><strong>Desk:</strong> {service.counter}</span>
            <span><strong>Fee:</strong> {service.fee}</span>
          </div>

          <div className="badge-list">
            {service.badges?.map((badge, idx) => (
              <div key={idx} className={`badge-item badge-${badge.type}`}>
                {badge.type === "green" && "✓ "}
                {badge.type === "orange" && "⚠ "}
                {badge.type === "blue" && "ℹ "}
                {badge.type === "amber" && "★ "}
                {badge.text}
              </div>
            ))}
          </div>

          <div className="proofs-title">Mandatory Original Proofs</div>
          <ul className="proofs-list">
            {service.acceptable_proofs?.map((proof, idx) => (
              <li key={idx}>{proof}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="fallback-section">
        <div className="fallback-title">Noisy counter area? Tap to check prerequisites:</div>
        <div className="fallback-grid">
          {FALLBACK_CARDS.map((card) => (
            <button
              key={card.id}
              className="card-button"
              onClick={() => selectService(card.id)}
            >
              {card.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}