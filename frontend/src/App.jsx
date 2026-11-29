import { useEffect, useRef, useState } from "react";
import "./App.css";

const FALLBACK_CARDS = [
  { id: "aadhaar_address", label: "Aadhaar Address Update" },
  { id: "income_cert", label: "Income Certificate" },
  { id: "caste_cert", label: "Caste Certificate" },
  { id: "ration_add", label: "Ration Card Member Add" },
];

const SAMPLE_QUERIES = [
  "Aadhaar lo address marchali",
  "Current bill tho aadhaar",
  "Income certificate scholarship",
  "Caste certificate TC ledu",
  "Ration card lo peru add cheyali",
];

export default function App() {
  const [keyConfigured, setKeyConfigured] = useState(true);
  const [conversationActive, setConversationActive] = useState(false);
  const [status, setStatus] = useState("IDLE"); // IDLE | GREETING | RECORDING | PROCESSING | SPEAKING
  const [messages, setMessages] = useState([]); // Full live Q&A thread
  const [service, setService] = useState(null); // Latest matched service card
  const [discussedServices, setDiscussedServices] = useState([]); // All unique services noted in session
  const [showBadges, setShowBadges] = useState(false);
  const [notice, setNotice] = useState("");

  const activeRef = useRef(false);
  const historyRef = useRef([]);
  const recorderRef = useRef(null);
  const chunksRef = useRef([]);
  const audioRef = useRef(null);
  const streamRef = useRef(null);
  const audioCtxRef = useRef(null);
  const sourceRef = useRef(null);
  const rafRef = useRef(null);

  useEffect(() => {
    fetch("/api/status")
      .then((res) => res.json())
      .then((data) => setKeyConfigured(Boolean(data.keyConfigured)))
      .catch(() => setKeyConfigured(false));

    return () => endConversation();
  }, []);

  function getTimeLabel() {
    return new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  // Reuse one persistent Audio element so iOS Safari keeps autoplay unlocked across turns
  function getPlayer() {
    if (!audioRef.current) {
      const player = new Audio();
      player.playsInline = true;
      audioRef.current = player;
    }
    return audioRef.current;
  }

  function recordService(svc) {
    if (!svc || !svc.id) return;
    setDiscussedServices((prev) =>
      prev.some((item) => item.id === svc.id) ? prev : [...prev, svc],
    );
  }

  function stopMicStream() {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (sourceRef.current) {
      try {
        sourceRef.current.disconnect();
      } catch {
        // Ignore already-disconnected node
      }
      sourceRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }

  function cleanupAudioAndMic() {
    if (recorderRef.current && recorderRef.current.state === "recording") {
      recorderRef.current.onstop = null;
      recorderRef.current.stop();
    }
    recorderRef.current = null;

    stopMicStream();

    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }

    if (audioRef.current) {
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.pause();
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
      setNotice(
        "Live conversation requires SARVAM_API_KEY. Use the sample queries or cards below.",
      );
      return;
    }

    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setNotice(
        "Voice recording isn't supported in this browser. Open in Chrome or Safari, or tap a card below.",
      );
      return;
    }

    cleanupAudioAndMic();
    activeRef.current = true;
    historyRef.current = [];
    setConversationActive(true);
    setMessages([
      {
        role: "assistant",
        content:
          "నమస్కారం! మీవాణికి స్వాగతం. మీసేవ సేవల గురించి మీకు ఎలా సహాయం చేయగలను? Feel free to ask in Telugu or English.",
        time: getTimeLabel(),
      },
    ]);
    setService(null);
    setDiscussedServices([]);
    setShowBadges(false);
    setNotice("");
    setStatus("GREETING");

    // Create and unlock AudioContext directly inside the user tap (required on iOS Safari)
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (AudioContextClass) {
      audioCtxRef.current = new AudioContextClass();
      if (audioCtxRef.current.state === "suspended") {
        audioCtxRef.current.resume().catch(() => {});
      }
    }

    // Play greeting on the persistent player to unlock audio playback for all follow-up turns
    const player = getPlayer();
    player.src = "/audio/greeting.mp3";
    player.currentTime = 0;
    player.onended = () => {
      if (activeRef.current) startListening();
    };
    player.onerror = () => {
      if (activeRef.current) startListening();
    };
    player.play().catch(() => {
      if (activeRef.current) startListening();
    });
  }

  async function startListening() {
    if (!activeRef.current) return;

    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setNotice(
        "Voice recording isn't supported in this browser. Open in Chrome or Safari, or tap a card below.",
      );
      endConversation();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!activeRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;

      const preferredMime = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/mp4",
        "audio/ogg;codecs=opus",
        "audio/ogg",
      ].find(
        (type) =>
          typeof MediaRecorder.isTypeSupported === "function" &&
          MediaRecorder.isTypeSupported(type),
      );

      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      // Reuse unlocked AudioContext for auto-silence detection (~1.8s pause after speaking)
      const AudioContextClass =
        window.AudioContext || window.webkitAudioContext;
      if (!audioCtxRef.current && AudioContextClass) {
        audioCtxRef.current = new AudioContextClass();
      }
      const audioCtx = audioCtxRef.current;
      if (audioCtx && audioCtx.state === "suspended") {
        await audioCtx.resume().catch(() => {});
      }

      let analyser = null;
      let dataArray = null;
      if (audioCtx) {
        const source = audioCtx.createMediaStreamSource(stream);
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 1024;
        source.connect(analyser);
        sourceRef.current = source;
        dataArray = new Uint8Array(analyser.fftSize);
      }

      let hasSpoken = false;
      let silenceStart = null;
      const startedAt = Date.now();

      function detectSilence() {
        if (!activeRef.current || recorder.state !== "recording" || !analyser) {
          return;
        }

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
          setNotice(
            "No voice detected. Tap Start Talk whenever you are ready.",
          );
          return;
        }

        rafRef.current = requestAnimationFrame(detectSilence);
      }

      recorder.onstop = async () => {
        // Release mic and analyser node, but keep audioCtxRef open for the next turn
        stopMicStream();

        if (!activeRef.current) return;

        const actualType = recorder.mimeType || preferredMime || "audio/webm";
        const ext = actualType.includes("mp4")
          ? "m4a"
          : actualType.includes("ogg")
            ? "ogg"
            : "webm";
        const audioBlob = new Blob(chunksRef.current, { type: actualType });

        if (audioBlob.size < 1000) {
          if (activeRef.current) startListening();
          return;
        }

        setStatus("PROCESSING");
        const formData = new FormData();
        formData.append("audio", audioBlob, `query.${ext}`);
        formData.append(
          "history",
          JSON.stringify(historyRef.current.slice(-6)),
        );

        try {
          const res = await fetch("/api/voice", {
            method: "POST",
            body: formData,
          });
          const data = await res.json();

          if (!activeRef.current) return;

          if (!res.ok || data.error || data.keyMissing) {
            setNotice(data.error || data.message || "Voice processing failed.");
            endConversation();
            return;
          }

          const now = getTimeLabel();
          const newTurns = [];
          if (data.transcript) {
            newTurns.push({
              role: "user",
              content: data.transcript,
              time: now,
            });
          }
          if (data.replyText) {
            newTurns.push({
              role: "assistant",
              content: data.replyText,
              time: now,
              serviceTitle: data.service?.title || null,
            });
          }

          if (newTurns.length > 0) {
            setMessages((prev) => [...prev, ...newTurns]);
          }

          if (data.transcript || data.replyText) {
            historyRef.current = [
              ...historyRef.current.slice(-6),
              { role: "user", content: data.transcript || "" },
              { role: "assistant", content: data.replyText || "" },
            ];
          }

          if (data.service) {
            setService(data.service);
            recordService(data.service);
            setShowBadges(false);
          }

          const afterSpeech = () => {
            if (data.endSession || !activeRef.current) {
              endConversation();
            } else {
              startListening();
            }
          };

          if (data.audioBase64) {
            setStatus("SPEAKING");
            const player = getPlayer();
            player.src = "data:audio/wav;base64," + data.audioBase64;
            player.currentTime = 0;
            player.onended = afterSpeech;
            player.onerror = afterSpeech;
            player.play().catch(afterSpeech);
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
      if (analyser) {
        rafRef.current = requestAnimationFrame(detectSilence);
      }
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
    setShowBadges(false);
    setStatus("SPEAKING");

    // Trigger playback immediately inside the user tap so mobile browsers allow audio
    const player = getPlayer();
    player.src = `/audio/${serviceId}.mp3`;
    player.currentTime = 0;
    player.onended = () => setStatus("IDLE");
    player.onerror = () => {
      setNotice(
        `Audio clip missing (/audio/${serviceId}.mp3). Run "node backend/generate-audio.js".`,
      );
      setShowBadges(true);
      setStatus("IDLE");
    };
    player.play().catch(() => {
      setShowBadges(true);
      setStatus("IDLE");
    });

    try {
      const res = await fetch(`/api/service/${serviceId}`);
      const data = await res.json();
      const svc = data.service;
      setService(svc);
      recordService(svc);

      const now = getTimeLabel();
      const fallbackTurns = [];
      if (spokenText) {
        fallbackTurns.push({ role: "user", content: spokenText, time: now });
      }
      if (svc?.spoken_te) {
        fallbackTurns.push({
          role: "assistant",
          content: svc.spoken_te,
          time: now,
          serviceTitle: svc.title,
        });
      }
      if (fallbackTurns.length > 0) {
        setMessages((prev) => [...prev, ...fallbackTurns]);
      }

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

  // Downloads all verified service checklists + full Q&A transcript as a UTF-8 .txt file
  function downloadNotes() {
    const lines = [];
    const dateStr = new Date().toLocaleString();

    lines.push("====================================================");
    lines.push("  MeeVani — MeeSeva / Grama Sachivalayam Checklist  ");
    lines.push("====================================================");
    lines.push(`Generated: ${dateStr}`);
    lines.push(
      "Zero-PII Reminder: Never write or share OTPs or ID numbers publicly.",
    );
    lines.push("");

    const servicesToSave =
      discussedServices.length > 0
        ? discussedServices
        : service
          ? [service]
          : [];

    if (servicesToSave.length > 0) {
      lines.push("----------------------------------------------------");
      lines.push("NECESSARY THINGS TO NOTE (VERIFIED CHECKLISTS)");
      lines.push("----------------------------------------------------");

      servicesToSave.forEach((svc, index) => {
        lines.push(`${index + 1}. ${svc.title}`);
        if (svc.counter) lines.push(`   Desk / Counter : ${svc.counter}`);
        if (svc.fee) lines.push(`   Official Fee   : ${svc.fee}`);

        if (svc.badges?.length) {
          lines.push("   Important Rules:");
          svc.badges.forEach((b) => lines.push(`     - ${b.text}`));
        }

        if (svc.acceptable_proofs?.length) {
          lines.push("   Mandatory Original Proofs:");
          svc.acceptable_proofs.forEach((p) => lines.push(`     [ ] ${p}`));
        }
        lines.push("");
      });
    }

    if (messages.length > 0) {
      lines.push("----------------------------------------------------");
      lines.push("FULL CONVERSATION (Q&A)");
      lines.push("----------------------------------------------------");
      messages.forEach((m) => {
        const speaker = m.role === "user" ? "Citizen" : "MeeVani";
        const timeTag = m.time ? ` [${m.time}]` : "";
        lines.push(`${speaker}${timeTag}: ${m.content}`);
        lines.push("");
      });
    }

    // Add UTF-8 BOM (\uFEFF) so Telugu renders cleanly on Windows & mobile viewers
    const blob = new Blob(["\uFEFF" + lines.join("\n")], {
      type: "text/plain;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const stamp = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.download = `MeeVani-Checklist-${stamp}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function clearConversation() {
    endConversation();
    historyRef.current = [];
    setMessages([]);
    setService(null);
    setDiscussedServices([]);
    setShowBadges(false);
    setNotice("");
  }

  const hasDownloadableContent =
    messages.length > 0 || discussedServices.length > 0 || Boolean(service);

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
          <strong>Zero-Key Mode:</strong> Server is running without an API key.
          Tap the quick sample queries or touch cards below to test.
        </div>
      )}

      {notice && <div className="banner">{notice}</div>}

      <div className="mic-section">
        <button
          onClick={handleMainButtonClick}
          disabled={
            status === "PROCESSING" ||
            status === "GREETING" ||
            status === "SPEAKING"
          }
          className={`mic-button ${status === "RECORDING" ? "recording" : ""}`}
        >
          {status === "GREETING" ? (
            <span>Greeting...</span>
          ) : status === "RECORDING" ? (
            <>
              <span>Listening...</span>
              <small style={{ fontSize: 11, fontWeight: "normal" }}>
                Tap to Send
              </small>
            </>
          ) : status === "PROCESSING" ? (
            <span>Thinking...</span>
          ) : status === "SPEAKING" ? (
            <span>Speaking...</span>
          ) : (
            <>
              <span>Start Talk</span>
              <small style={{ fontSize: 11, fontWeight: "normal" }}>
                మాట్లాడండి
              </small>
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
                cursor: "pointer",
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
          <button
            key={idx}
            className="pill-button"
            onClick={() => simulateQuery(q)}
          >
            "{q}"
          </button>
        ))}
      </div>

      {/* Action Bar: Download Checklist & Print */}
      {hasDownloadableContent && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 8,
            justifyContent: "space-between",
            alignItems: "center",
            margin: "16px 0 10px",
          }}
        >
          <strong style={{ fontSize: 14, color: "#1e293b" }}>
            Live Conversation ({messages.length})
          </strong>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              onClick={downloadNotes}
              style={{
                padding: "7px 14px",
                borderRadius: 8,
                border: "none",
                background: "#16a34a",
                color: "#fff",
                fontWeight: 600,
                fontSize: 13,
                cursor: "pointer",
              }}
            >
              ⬇ Download Notes (.txt)
            </button>
            <button
              onClick={() => window.print()}
              style={{
                padding: "7px 12px",
                borderRadius: 8,
                border: "1px solid #cbd5e1",
                background: "#fff",
                color: "#334155",
                fontWeight: 600,
                fontSize: 13,
                cursor: "pointer",
              }}
            >
              🖨 Print / PDF
            </button>
            {!conversationActive && (
              <button
                onClick={clearConversation}
                style={{
                  padding: "7px 12px",
                  borderRadius: 8,
                  border: "1px solid #fecaca",
                  background: "#fff",
                  color: "#dc2626",
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: "pointer",
                }}
              >
                Clear
              </button>
            )}
          </div>
        </div>
      )}

      {/* Full Live Conversation History (Start to End) */}
      {messages.length > 0 && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 10,
            marginBottom: 18,
          }}
        >
          {messages.map((msg, idx) => {
            const isBot = msg.role === "assistant";
            return (
              <div
                key={idx}
                className="transcript-box"
                style={{
                  margin: 0,
                  background: isBot ? "#eef6ff" : "#f8fafc",
                  borderColor: isBot ? "#bfdbfe" : "#e2e8f0",
                  borderLeftWidth: 4,
                  borderLeftColor: isBot ? "#2563eb" : "#475569",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: 4,
                    fontSize: 12,
                    color: "#64748b",
                  }}
                >
                  <strong
                    style={{
                      color: isBot ? "#1d4ed8" : "#0f172a",
                      fontSize: 13,
                    }}
                  >
                    {isBot ? "MeeVani" : "Citizen"}
                  </strong>
                  <span>{msg.time}</span>
                </div>
                <div style={{ lineHeight: 1.5, color: "#0f172a" }}>
                  {msg.content}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Verified Service Checklist Card */}
      {service && showBadges && (
        <div className="service-card">
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "flex-start",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <h2 style={{ margin: 0 }}>{service.title}</h2>
            <button
              onClick={downloadNotes}
              style={{
                padding: "6px 12px",
                borderRadius: 8,
                border: "1px solid #16a34a",
                background: "#f0fdf4",
                color: "#15803d",
                fontWeight: 600,
                fontSize: 12,
                cursor: "pointer",
              }}
            >
              ⬇ Save Checklist
            </button>
          </div>

          <div className="meta-row" style={{ marginTop: 10 }}>
            <span>
              <strong>Desk:</strong> {service.counter}
            </span>
            <span>
              <strong>Fee:</strong> {service.fee}
            </span>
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
        <div className="fallback-title">
          Noisy counter area? Tap to check prerequisites:
        </div>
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
