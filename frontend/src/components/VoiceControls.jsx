import { useEffect, useRef, useState } from "react";

export default function VoiceControls({
  language,
  disabled,
  reply,
  onTranscript,
}) {
  const native =
    window.SakhiPhone &&
    navigator.userAgent.includes("SakhiSahayAndroid/1.2.2");
  const Recognition =
    window.SpeechRecognition || window.webkitSpeechRecognition;
  const recognizer = useRef(null),
    append = useRef(onTranscript);
  append.current = onTranscript;
  const [listening, setListening] = useState(false),
    [status, setStatus] = useState("");
  const kn = language === "kn";
  useEffect(() => {
    function receive({ detail }) {
      if (detail.event === "dictation") {
        setListening(false);
        if (detail.value) append.current(detail.value);
      }
      if (detail.event === "voiceError") {
        setListening(false);
        setStatus(detail.value);
      }
    }
    window.addEventListener("sakhiphone", receive);
    return () => {
      window.removeEventListener("sakhiphone", receive);
      if (recognizer.current) {
        recognizer.current.onresult = null;
        recognizer.current.onend = null;
        recognizer.current.onerror = null;
        recognizer.current.abort();
      }
      if (native) window.SakhiPhone.postMessage("stopSpeech");
      else window.speechSynthesis?.cancel();
    };
  }, [native]);
  function dictate() {
    setStatus("");
    setListening(true);
    if (native) {
      window.SakhiPhone.postMessage("dictate:" + language);
      return;
    }
    try {
      const r = new Recognition();
      recognizer.current = r;
      r.lang = kn ? "kn-IN" : "en-IN";
      r.onresult = (e) => append.current(e.results[0][0].transcript);
      r.onend = () => setListening(false);
      r.onerror = () => {
        setListening(false);
        setStatus(
          kn
            ? "ಮೈಕ್ರೊಫೋನ್ ಲಭ್ಯವಿಲ್ಲ. ಟೈಪ್ ಮಾಡಿ."
            : "Dictation unavailable. Check microphone permission or type your message.",
        );
      };
      r.start();
    } catch {
      setListening(false);
      setStatus("Dictation unavailable.");
    }
  }
  function read() {
    setStatus("");
    if (native) {
      window.SakhiPhone.postMessage(
        "speak:" + reply.language + ":" + reply.text,
      );
      return;
    }
    const speech = new SpeechSynthesisUtterance(reply.text);
    speech.lang = reply.language === "kn" ? "kn-IN" : "en-IN";
    speech.onerror = (e) => {
      if (!["interrupted", "canceled"].includes(e.error))
        setStatus("Voice playback unavailable.");
    };
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(speech);
  }
  return (
    <section
      className="chatbot-suggestions"
      aria-label={kn ? "ಧ್ವನಿ" : "Voice"}
    >
      <div className="chatbot-suggestions-list">
        {(native || Recognition) && (
          <button
            className="chatbot-chip"
            type="button"
            disabled={disabled || listening}
            onClick={dictate}
          >
            {listening
              ? kn
                ? "ಆಲಿಸುತ್ತಿದೆ…"
                : "Listening…"
              : kn
                ? "ಧ್ವನಿಯಿಂದ ಬರೆಯಿರಿ"
                : "Dictate message"}
          </button>
        )}
        {reply && (native || window.speechSynthesis) && (
          <>
            <button className="chatbot-chip" type="button" onClick={read}>
              {kn ? "ಉತ್ತರವನ್ನು ಕೇಳಿ" : "Read latest reply"}
            </button>
            <button
              className="chatbot-chip"
              type="button"
              onClick={() =>
                native
                  ? window.SakhiPhone.postMessage("stopSpeech")
                  : window.speechSynthesis.cancel()
              }
            >
              {kn ? "ನಿಲ್ಲಿಸಿ" : "Stop playback"}
            </button>
          </>
        )}
      </div>
      {status && <p role="status">{status}</p>}
    </section>
  );
}
