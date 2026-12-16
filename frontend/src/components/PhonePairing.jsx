import { useState, useEffect } from "react";
import { api, errorText } from "../lib/api";

export default function PhonePairing() {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    async function receive({ detail }) {
      try {
        if (detail.event === "error") throw new Error(detail.value);
        if (detail.event !== "registration") return;
        const result = await api.post("/phones/register", {
          ...detail.value,
          by_email: /SakhiSahayAndroid\/1\.[12]\b/.test(navigator.userAgent),
        });
        if (active) {
          window.SakhiPhone.postMessage("paired:" + result.message);
          setCode(result.message);
        }
      } catch (e) {
        if (active) setError(errorText(e));
      } finally {
        if (active) setBusy(false);
      }
    }
    window.addEventListener("sakhiphone", receive);
    return () => {
      active = false;
      window.removeEventListener("sakhiphone", receive);
    };
  }, []);
  if (!window.SakhiPhone)
    return navigator.userAgent.includes("SakhiSahayAndroid/") ? (
      <p role="status">
        Update Android System WebView and reopen SakhiSahay to enable phone
        alerts.
      </p>
    ) : null;
  return (
    <section>
      <h2>Receive SOS alerts</h2>
      <p>
        Enable notifications to receive SOS alerts from verified contacts who
        save your verified account email. Older app versions also need the
        pairing code.
      </p>
      <button
        className="night-button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError("");
          window.SakhiPhone.postMessage("register");
        }}
      >
        {busy ? "Connecting..." : "Enable phone alerts"}
      </button>
      {code && (
        <p>
          Phone alerts enabled. Optional pairing code{" "}
          <strong style={{ userSelect: "all" }}>{code}</strong>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
