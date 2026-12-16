import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import PageShell from "../components/PageShell";
import { api, errorText } from "../lib/api";

function Conversation({ peer }) {
  const [messages, setMessages] = useState([]),
    [draft, setDraft] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [revision, refresh] = useState(0);
  useEffect(() => {
    let active = true,
      timer;
    async function read() {
      try {
        const data = await api.get("/messages/" + peer.id);
        if (active) {
          setMessages(data.items);
          setError("");
        }
      } catch (e) {
        if (active) setError(errorText(e));
      } finally {
        if (active) timer = setTimeout(read, 4000);
      }
    }
    read();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [peer.id, revision]);
  async function send(e) {
    e.preventDefault();
    if (busy || !draft.trim()) return;
    setBusy(true);
    try {
      await api.post("/messages/" + peer.id, { text: draft.trim() });
      setDraft("");
      refresh((v) => v + 1);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="glass-panel">
      <h2>{peer.name}</h2>
      {peer.phone && (
        <a className="night-button secondary" href={`tel:+91${peer.phone}`}>
          Call {peer.name}
        </a>
      )}
      <div role="log" aria-label="Conversation" className="contact-thread">
        {messages.map((m) => (
          <p key={m.id} className={m.mine ? "outgoing" : ""}>
            <strong>{m.mine ? "You" : peer.name}</strong>
            {m.text}
          </p>
        ))}
      </div>
      <form onSubmit={send} className="night-form">
        {!draft && (
          <button
            type="button"
            className="night-button secondary"
            onClick={() => setDraft("I arrived safely.")}
          >
            Draft a safe-arrival check-in
          </button>
        )}
        <label>
          Message
          <textarea
            required
            maxLength={1000}
            value={draft}
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
          />
        </label>
        <button className="night-button" disabled={busy || !draft.trim()}>
          Send message
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
export default function Messages() {
  const [contacts, setContacts] = useState(null),
    [selected, select] = useState(""),
    [error, setError] = useState("");
  useEffect(() => {
    api.get("/contacts/incoming").then(
      (data) => setContacts(data.items.filter((c) => c.mutual)),
      (e) => setError(errorText(e)),
    );
  }, []);
  const peer = contacts?.find((c) => c.id === selected) || contacts?.[0];
  return (
    <PageShell title="Contact chat">
      {error && <p role="alert">{error}</p>}
      {peer ? (
        <>
          <label className="night-form">
            Contact
            <select value={peer.id} onChange={(e) => select(e.target.value)}>
              {contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <Conversation key={peer.id} peer={peer} />
        </>
      ) : contacts ? (
        <p>
          Verify both accounts and save each other in{" "}
          <Link to="/emergency-contacts">Emergency Contacts</Link> to start
          chatting.
        </p>
      ) : (
        !error && <p>Loading contacts...</p>
      )}
    </PageShell>
  );
}
