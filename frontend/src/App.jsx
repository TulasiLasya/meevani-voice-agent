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
  const [conversationActive, setConversationActive] = useState(false);
  const [status, setStatus] = useState("IDLE"); // IDLE | GREETING | RECORDING | PROCESSING | SPEAKING
  const [transcript, setTranscript] = useState("");
  const [replyText, setReplyText] = useState("");
  const [service, setService] = useState(null);
  const [showBadges, setShowBadges] = useState(false);
  const [notice, setNotice] = useState("");

  const activeRef = useRef(false);
  const historyRef = useRef([]);
  const recorderRef = useRef(null);
  const chunksRef = useRef([]);
  const audioRef = useRef(null);
  const streamRef = useRef(null);
  const audioCtxRef = useRef(null);
  const rafRef = useRef(null);

  useEffect(() => {
    fetch("/api/status")
      .then((res) => res.json())
      .then((data) => setKeyConfigured(Boolean(data.keyConfigured)))
      .catch(() => setKeyConfigured(false));

    return () => endConversation();
  }, []);

  function cleanupAudioAndMic() {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state === "recording") {
      recorderRef.current.onstop = null;
      recorderRef.current.stop();
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
  }

  function endConversation() {
    activeRef.current = false;
    setConversationActive(false);
    cleanupAudioAndMic();
    setStatus("IDLE");
  }

  function startConversation() {
    if (!keyConfigured) {
      setNotice("Live conversation requires SARVAM_API_KEY. Use the sample queries or cards below.");
      return;
    }

    cleanupAudioAndMic();
    activeRef.current = true;
    historyRef.current = [];
    setConversationActive(true);
    setTranscript("");
    setReplyText("నమస్కారం! నేను మీవాణి. Hello! I am MeeVani. You can ask me in Telugu or English.");
    setService(null);
    setShowBadges(false);
    setNotice("");
    setStatus("GREETING");

    const greeting = new Audio("/audio/greeting.mp3");
    audioRef.current = greeting;
    greeting.onended = () => {
      if (activeRef.current) startListening();
    };
    greeting.onerror = () => {
      if (activeRef.current) startListening();
    };
    greeting.play().catch(() => {
      if (activeRef.current) startListening();
    });
  }

  async function startListening() {
    if (!activeRef.current) return;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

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

      // Auto-silence detection (1.8s pause after speaking)
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      const audioCtx = new AudioContextClass();
      audioCtxRef.current = audioCtx;
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);

      const dataArray = new Uint8Array(analyser.fftSize);
      let hasSpoken = false;
      let silenceStart = null;
      const startedAt = Date.now();

      function detectSilence() {
        if (!activeRef.current || recorder.state !== "recording") return;

        analyser.getByteTimeDomainData(dataArray);
        let sum = 0;
        for (let i = 0; i < dataArray.length; i++) {
          const v = (dataArray[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / dataArray.length);

        if (rms > 0.025) {
          hasSpoken = true;
          silenceStart = null;
        } else if (hasSpoken) {
          if (!silenceStart) silenceStart = Date.now();
          if (Date.now() - silenceStart > 1800) {
            stopListeningAndSend();
            return;
          }
        } else if (Date.now() - startedAt > 10000) {
          endConversation();
          setNotice("No voice detected. Tap Start Talk whenever you are ready.");
          return;
        }

        rafRef.current = requestAnimationFrame(detectSilence);
      }

      recorder.onstop = async () => {
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        if (audioCtxRef.current) audioCtxRef.current.close().catch(() => {});
        if (streamRef.current) {
          streamRef.current.getTracks().forEach((t) => t.stop());
          streamRef.current = null;
        }

        if (!activeRef.current) return;

        const actualType = recorder.mimeType || preferredMime || "audio/webm";
        const ext = actualType.includes("ogg") ? "ogg" : "webm";
        const audioBlob = new Blob(chunksRef.current, { type: actualType });

        if (audioBlob.size < 1000) {
          if (activeRef.current) startListening();
          return;
        }

        setStatus("PROCESSING");
        const formData = new FormData();
        formData.append("audio", audioBlob, `query.${ext}`);
        formData.append("history", JSON.stringify(historyRef.current.slice(-6)));

        try {
          const res = await fetch("/api/voice", { method: "POST", body: formData });
          const data = await res.json();

          if (!activeRef.current) return;

          if (!res.ok || data.error || data.keyMissing) {
            setNotice(data.error || data.message || "Voice processing failed.");
            endConversation();
            return;
          }

          setTranscript(data.transcript || "");
          setReplyText(data.replyText || "");
          setService(data.service || null);
          setShowBadges(false);

          historyRef.current = [
            ...historyRef.current.slice(-6),
            { role: "user", content: data.transcript || "" },
            { role: "assistant", content: data.replyText || "" }
          ];

          const afterSpeech = () => {
            if (data.endSession || !activeRef.current) {
              endConversation();
            } else {
              startListening();
            }
          };

          if (data.audioBase64) {
            setStatus("SPEAKING");
            const audio = new Audio("data:audio/wav;base64," + data.audioBase64);
            audioRef.current = audio;
            audio.onended = afterSpeech;
            audio.onerror = afterSpeech;
            audio.play().catch(afterSpeech);
            if (data.service) setTimeout(() => setShowBadges(true), 800);
          } else {
            if (data.service) setShowBadges(true);
            afterSpeech();
          }
        } catch {
          setNotice("Failed to communicate with voice server.");
          endConversation();
        }
      };

      recorderRef.current = recorder;
      recorder.start();
      setStatus("RECORDING");
      rafRef.current = requestAnimationFrame(detectSilence);
    } catch {
      setNotice("Microphone access unavailable or denied. Tap a card below.");
      endConversation();
    }
  }

  function stopListeningAndSend() {
    if (recorderRef.current && recorderRef.current.state === "recording") {
      recorderRef.current.stop();
    }
  }

  function handleMainButtonClick() {
    if (!conversationActive) {
      startConversation();
    } else if (status === "RECORDING") {
      stopListeningAndSend();
    }
  }

  async function selectService(serviceId, spokenText = "") {
    endConversation();
    setNotice("");
    setTranscript(spokenText);
    setReplyText("");
    setShowBadges(false);

    try {
      const res = await fetch(`/api/service/${serviceId}`);
      const data = await res.json();
      setService(data.service);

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
          <strong>Zero-Key Mode:</strong> Server is running without an API key. Tap the quick sample queries or touch cards below to test.
        </div>
      )}

      {notice && <div className="banner">{notice}</div>}

      <div className="mic-section">
        <button
          onClick={handleMainButtonClick}
          disabled={status === "PROCESSING" || status === "GREETING" || status === "SPEAKING"}
          className={`mic-button ${status === "RECORDING" ? "recording" : ""}`}
        >
          {status === "GREETING" ? (
            <span>Greeting...</span>
          ) : status === "RECORDING" ? (
            <>
              <span>Listening...</span>
              <small style={{ fontSize: 11, fontWeight: "normal" }}>Tap to Send</small>
            </>
          ) : status === "PROCESSING" ? (
            <span>Thinking...</span>
          ) : status === "SPEAKING" ? (
            <span>Speaking...</span>
          ) : (
            <>
              <span>Start Talk</span>
              <small style={{ fontSize: 11, fontWeight: "normal" }}>మాట్లాడండి</small>
            </>
          )}
        </button>

        {conversationActive && (
          <div style={{ marginTop: 12 }}>
            <button
              onClick={endConversation}
              style={{
                padding: "8px 16px",
                borderRadius: 20,
                border: "1px solid #ef4444",
                background: "#fff",
                color: "#ef4444",
                fontWeight: 600,
                cursor: "pointer"
              }}
            >
              End Conversation
            </button>
          </div>
        )}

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
          <strong>Citizen:</strong> {transcript}
        </div>
      )}

      {replyText && (
        <div className="transcript-box" style={{ background: "#eef6ff", borderColor: "#bfdbfe" }}>
          <strong>MeeVani:</strong> {replyText}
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