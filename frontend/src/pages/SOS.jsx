import { requestId } from "../lib/requestId";
import { useEffect, useRef, useState } from "react";
import { consumeSos } from "../lib/sosIntent";
import { Link, useLocation } from "react-router-dom";
import PageShell, { Feedback, Pagination } from "../components/PageShell";
import { Icon } from "../components/Icons";
import { useAuth } from "../lib/auth";
import { api, errorText } from "../lib/api";

function mobile(contact) {
  return /^[6-9]\d{9}$/.test(contact?.phone || "")
    ? "91" + contact.phone
    : null;
}

function emergencyText(alert) {
  if (!alert) return "I need help. Please call me as soon as possible.";
  const parts = [
    alert.sender_name,
    alert.message,
    new Date(alert.created_at).toLocaleString(),
  ];
  if (alert.sender_phone) parts.push("Call back: +91" + alert.sender_phone);
  if (alert.coordinates) {
    const coords =
      alert.coordinates.latitude + "," + alert.coordinates.longitude;
    parts.push("Location: " + coords, "https://maps.google.com/?q=" + coords);
  }
  if (alert.tracking_token)
    parts.push(
      "Live location: " + location.origin + "/share/" + alert.tracking_token,
    );
  return parts.filter(Boolean).join("\n");
}

function ConfirmSOS({ onCancel, onConfirm, busy }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="night-dialog"
      aria-labelledby="sos-confirm-title"
      onCancel={(e) => {
        if (busy) e.preventDefault();
        else onCancel();
      }}
    >
      <h2 id="sos-confirm-title">Create an SOS alert?</h2>
      <p>
        Confirm to email your saved contacts with email addresses and open a
        WhatsApp draft for your selected contact. Review the draft and press
        Send. SMS and call buttons will also be ready.
      </p>
      <p style={{ marginTop: 15 }}>
        Emergency services are not automatically notified. In immediate danger,{" "}
        <a className="inline-link" href="tel:112">
          call 112 now
        </a>
        .
      </p>
      <div className="action-row" style={{ marginTop: 25 }}>
        <button
          disabled={busy}
          className="night-button secondary"
          onClick={onCancel}
        >
          Cancel
        </button>
        <button disabled={busy} className="night-button" onClick={onConfirm}>
          {busy ? "Saving alert…" : "Create alert"}
        </button>
      </div>
    </dialog>
  );
}

export default function SOS() {
  const [confirm, setConfirm] = useState(false),
    [includeLocation, setIncludeLocation] = useState(true),
    [busy, setBusy] = useState(false);
  const [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [alert, setAlert] = useState(null),
    [contacts, setContacts] = useState([]);
  const [history, setHistory] = useState({ items: [], pages: 0 }),
    [page, setPage] = useState(1);
  const { user } = useAuth();
  const [selected, setSelected] = useState("");
  const [fallback, setFallback] = useState(null);
  const [tracking, setTracking] = useState("");
  const [stopped, setStopped] = useState(false);
  const [emailResults, setEmailResults] = useState({});
  const primary =
    contacts.find((c) => c.id === selected && mobile(c)) ||
    contacts.find(mobile);
  const creating = useRef(false);
  const key = useRef(requestId());
  useEffect(() => {
    let active = true;
    Promise.all([
      api.get("/contacts?page_size=100"),
      api.get(`/alerts?page=${page}&page_size=10`),
    ])
      .then(([c, a]) => {
        if (active) {
          setContacts(c.items);
          setHistory(a);
        }
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [page]);
  const create = async () => {
    if (busy || creating.current) return;
    creating.current = true;
    const popup =
      primary && !window.SakhiPhone
        ? window.open("about:blank", "_blank")
        : null;
    if (popup) {
      popup.opener = null;
      popup.document.title = "Preparing WhatsApp message";
      popup.document.body.textContent =
        "Preparing your SOS message. Return to SakhiSahay for SMS, calls and location updates.";
    }
    setBusy(true);
    setError("");
    setMessage("");
    let coordinates = null;
    if (includeLocation && navigator.geolocation) {
      coordinates = await new Promise((resolve) => {
        const guard = setTimeout(() => resolve(null), 8000);
        const finish = (value) => {
          clearTimeout(guard);
          resolve(value);
        };
        try {
          navigator.geolocation.getCurrentPosition(
            ({ coords }) =>
              finish({
                latitude: coords.latitude,
                longitude: coords.longitude,
                accuracy: coords.accuracy,
              }),
            () => finish(null),
            { enableHighAccuracy: true, timeout: 7000, maximumAge: 15000 },
          );
        } catch {
          finish(null);
        }
      });
    }
    try {
      const draft = {
        sender_name: user.full_name,
        sender_phone: user.phone,
        coordinates,
        created_at: new Date().toISOString(),
        message: "I need help. Please call me immediately.",
      };
      setFallback(draft);
      const r = await api.post("/alerts", {
        message:
          "I need help. Please contact me or come to my location if it is safe.",
        coordinates,
        share_live: includeLocation && Boolean(coordinates),
        email_contacts: true,
        idempotency_key: key.current,
      });
      setStopped(false);
      setEmailResults(
        Object.fromEntries(
          Object.entries(r.email_results || {}).map(([id, status]) => [
            r.id + id,
            status,
          ]),
        ),
      );
      setAlert(r);
      const target =
        r.contacts.find((c) => c.id === primary?.id && mobile(c)) ||
        r.contacts.find(mobile);
      if (popup && target)
        popup.location.replace(
          "https://wa.me/" +
            mobile(target) +
            "?text=" +
            encodeURIComponent(emergencyText(r)),
        );
      else popup?.close();
      if (!r.email_results && r.available_channels?.includes("email")) {
        for (const c of r.contacts.filter((c) => c.email)) {
          void api.post(`/alerts/${r.id}/contacts/${c.id}/email`).then(
            (response) =>
              setEmailResults((prev) => ({
                ...prev,
                [r.id + c.id]: response.message,
              })),
            () =>
              setEmailResults((prev) => ({
                ...prev,
                [r.id + c.id]: "unconfirmed",
              })),
          );
        }
      }
      setContacts(r.contacts);
      setConfirm(false);
      setHistory((previous) => ({
        ...previous,
        items: [r, ...previous.items.filter((a) => a.id !== r.id)].slice(0, 10),
      }));
      setMessage(
        `SOS saved. ${Object.values(r.phone_alerts || {}).length ? "Android push: " + Object.values(r.phone_alerts).join(", ") + ". " : ""}Use the contact buttons for SMS, calls or WhatsApp.${includeLocation && !coordinates ? " Location was unavailable and has not been included." : ""}`,
      );
    } catch (e) {
      popup?.close();
      setConfirm(false);
      setError(
        errorText(e) +
          " You can still call or open an SMS draft for a loaded contact.",
      );
    } finally {
      creating.current = false;
      setBusy(false);
    }
  };
  const route = useLocation();
  useEffect(() => {
    if (consumeSos() && !alert) void create();
  }, [route.key, alert, create]);
  const resolve = async (id) => {
    setBusy(true);
    setError("");
    if (alert?.id === id) {
      setStopped(true);
      setTracking("GPS stopped on this device. Resolving alert…");
    }
    try {
      await api.patch(`/alerts/${id}/resolve`);
      if (alert?.id === id) {
        setFallback(null);
        setTracking("");
        setAlert(null);
        key.current = requestId();
      }
      setHistory(await api.get(`/alerts?page=${page}&page_size=10`));
      setMessage("Alert marked resolved.");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const alertText = emergencyText(alert || fallback);
  const trackingId = alert?.tracking_token && alert.id;
  const expires = alert?.tracking_expires;
  useEffect(() => {
    if (!trackingId || stopped || !navigator.geolocation) return;
    let active = true,
      sending = false,
      latest = null;
    let watch;
    const stop = () => {
      active = false;
      if (watch !== undefined) navigator.geolocation.clearWatch(watch);
    };
    const remaining = Date.parse(expires) - Date.now();
    if (!(remaining > 0)) {
      setTracking("Location sharing expired.");
      return;
    }
    const timer = setTimeout(() => {
      stop();
      setTracking("Location sharing expired.");
    }, remaining);
    async function upload() {
      if (sending) return;
      sending = true;
      while (active && latest) {
        const coordinates = latest;
        latest = null;
        try {
          await api.patch(`/alerts/${trackingId}/position`, coordinates);
          if (active)
            setTracking("Live location updated. Keep this SOS page open.");
        } catch (e) {
          if (active)
            setTracking(
              e.status === 404
                ? "Location sharing has stopped."
                : "Location update failed. Contacts see the last saved position.",
            );
          if (e.status === 404) stop();
        }
      }
      sending = false;
    }
    setTracking(
      "Sharing this device’s location for up to one hour. Keep this page open.",
    );
    watch = navigator.geolocation.watchPosition(
      ({ coords }) => {
        if (!active) return;
        latest = {
          latitude: coords.latitude,
          longitude: coords.longitude,
          accuracy: coords.accuracy,
        };
        void upload();
      },
      () => {
        if (active)
          setTracking(
            "GPS is unavailable. Contacts see the last saved position.",
          );
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
    );
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [trackingId, expires, stopped]);
  const notify = async (contact, channel) => {
    setBusy(true);
    setError("");
    try {
      const { message: status } = await api.post(
        `/alerts/${alert.id}/contacts/${contact.id}/${channel}`,
      );
      setAlert((previous) => ({
        ...previous,
        dispatch: {
          ...previous.dispatch,
          [`${contact.id}_${channel}`]: status,
        },
      }));
      setMessage(
        status === "accepted"
          ? `Provider accepted the ${channel} alert for ${contact.name}.`
          : `Delivery is ${status}. You can also contact ${contact.name} directly.`,
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const share = async () => {
    try {
      if (navigator.share)
        await navigator.share({ title: "SakhiSahay SOS", text: alertText });
      else {
        await navigator.clipboard.writeText(alertText);
        setMessage("Alert message copied. Send it to someone you trust.");
      }
    } catch (e) {
      if (e.name !== "AbortError")
        setError(
          "Sharing could not open. Copy the displayed message manually.",
        );
    }
  };
  return (
    <PageShell
      title="Here when you need it"
      lead="Take a breath. Reach someone you trust, or call emergency services directly."
    >
      <div className="emergency-callout">
        <Icon name="siren" size={29} />
        <div>
          <strong>In immediate danger?</strong>
          <p>Call India’s emergency number. Do not wait for this app.</p>
        </div>
        <a href="tel:112" className="night-button">
          Call 112
        </a>
      </div>
      <Feedback error={error} message={message} />
      <div className="two-columns">
        <section className="glass-panel sos-control">
          <h2>Emergency SOS</h2>
          {contacts.some(mobile) && (
            <label>
              Primary contact for this SOS
              <select
                value={primary?.id || ""}
                onChange={(e) => setSelected(e.target.value)}
                disabled={Boolean(alert) || busy}
              >
                {contacts.filter(mobile).map((c) => (
                  <option value={c.id} key={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            className="real-sos-button"
            aria-label="Create SOS alert"
            disabled={busy || Boolean(alert)}
            onClick={() => setConfirm(true)}
          >
            <Icon name="siren" size={48} />
            <span>SOS</span>
          </button>
          <label className="recovery-confirm">
            <input
              type="checkbox"
              checked={includeLocation}
              onChange={(e) => setIncludeLocation(e.target.checked)}
            />{" "}
            Share this device’s live location for up to one hour while this SOS
            page stays open. Anyone with the link can view it.
          </label>
          <p className="small-note">
            Choose “Open” to review a message in your own app. A “Send” button
            submits the alert through a configured provider.
          </p>
          {alert && (
            <div style={{ marginTop: 20 }}>
              <h3>Alert ready to share</h3>
              <p style={{ whiteSpace: "pre-line" }}>{alertText}</p>
              <p role="status">{tracking}</p>
              {alert.tracking_token && !stopped && (
                <a
                  className="inline-link"
                  href={`/share/${alert.tracking_token}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  View shared location map
                </a>
              )}
              {primary && (
                <a className="night-button" href={`tel:+${mobile(primary)}`}>
                  Call emergency contact · {primary.name}
                </a>
              )}
              <div className="action-row" style={{ marginTop: 18 }}>
                <button className="night-button" onClick={share}>
                  Share alert message
                </button>
                <button
                  className="night-button secondary"
                  disabled={busy}
                  onClick={() => resolve(alert.id)}
                >
                  Mark resolved
                </button>
              </div>
            </div>
          )}
        </section>
        <section className="glass-panel">
          <h2>Your safety circle</h2>
          {contacts.length ? (
            contacts.map((c) => (
              <div className="record-item" key={c.id}>
                <h3>{c.name}</h3>
                <p className="small-note">
                  {c.relationship} · +91 {c.phone}
                </p>
                <div className="action-row">
                  {mobile(c) ? (
                    <>
                      <a
                        className="night-button secondary"
                        href={`tel:+91${c.phone}`}
                      >
                        Call {c.name}
                      </a>
                      <a
                        className="night-button"
                        href={`sms:+91${c.phone}?body=${encodeURIComponent(alertText)}`}
                      >
                        Open SMS
                      </a>
                      <a
                        className="night-button secondary"
                        href={`https://wa.me/91${c.phone}?text=${encodeURIComponent(alertText)}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open WhatsApp
                      </a>
                    </>
                  ) : (
                    <p>
                      Update this contact’s mobile number to call or message
                      them.
                    </p>
                  )}
                  {c.email && (
                    <a
                      className="night-button secondary"
                      href={`mailto:${encodeURIComponent(c.email)}?subject=SakhiSahay%20SOS&body=${encodeURIComponent(alertText)}`}
                    >
                      Open email
                    </a>
                  )}
                  {alert?.available_channels
                    ?.filter((ch) => ch === "email" && c.email)
                    .map((ch) => {
                      const status =
                        (ch === "email" && emailResults[alert.id + c.id]) ||
                        alert.dispatch?.[`${c.id}_${ch}`];
                      const label = {
                        whatsapp: "WhatsApp",
                        sms: "SMS",
                        email: "email",
                      }[ch];
                      return (
                        <button
                          key={ch}
                          disabled={busy || Boolean(status)}
                          className="night-button"
                          onClick={() => notify(c, ch)}
                        >
                          {status ? `${label} · ${status}` : `Send ${label}`}
                        </button>
                      );
                    })}
                </div>
              </div>
            ))
          ) : (
            <>
              <p>Add the people you trust so they are easy to reach.</p>
              <Link
                to="/emergency-contacts"
                className="night-button"
                style={{ marginTop: 18 }}
              >
                Add trusted contacts
              </Link>
            </>
          )}
          <Link to="/location" className="inline-link">
            Share a live location link →
          </Link>
        </section>
      </div>
      <section className="glass-panel">
        <h2>Your SOS history</h2>
        {history.items.length ? (
          history.items.map((a) => (
            <article className="record-item" key={a.id}>
              <p>
                <strong>
                  {a.status === "active" ? "Active alert" : "Resolved alert"}
                </strong>{" "}
                · {new Date(a.created_at).toLocaleString()}
              </p>
              <p className="small-note">{a.message}</p>
              {a.status === "active" && (
                <button
                  className="night-button secondary"
                  disabled={busy}
                  onClick={() => resolve(a.id)}
                >
                  Mark resolved
                </button>
              )}
            </article>
          ))
        ) : (
          <p>No alerts yet. Saved alerts will appear here.</p>
        )}
        <Pagination page={page} pages={history.pages} setPage={setPage} />
      </section>
      {confirm && (
        <ConfirmSOS
          busy={busy}
          onCancel={() => setConfirm(false)}
          onConfirm={create}
        />
      )}
    </PageShell>
  );
}
