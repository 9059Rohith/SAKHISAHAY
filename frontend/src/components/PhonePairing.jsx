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
        const result = await api.post("/phones/register", detail.value);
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
  if (!window.SakhiPhone) return null;
  return (
    <section>
      <h2>Receive SOS alerts</h2>
      <p>
        Enable notifications on this phone. Share its pairing code privately
        with the person whose alerts you want to receive.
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
        {busy ? "Connecting�" : "Enable alerts and show code"}
      </button>
      {code && (
        <p>
          Pairing code <strong style={{ userSelect: "all" }}>{code}</strong>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
