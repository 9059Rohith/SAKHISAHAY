from unittest.mock import AsyncMock

import httpx

from backend.app.services import phone_push


async def test_paired_sos_notification_and_retry(user, monkeypatch):
    client, _app, _ = user
    api = "/api/v1"
    device = {
        "device": "12345678-1234-1234-1234-123456789012",
        "token": "demo-fcm-token-for-the-test-only",
    }
    result = (await client.post(api + "/phones/register", json=device)).json()
    code = result["message"]
    assert len(code) == 16
    await client.patch(api + "/users/me", json={"full_name": "Demo Sender", "phone": "9876543210"})
    contact = {
        "name": "Demo Receiver",
        "phone": "8765432109",
        "relationship": "Family",
        "pairing_code": code,
        "email": "friend@example.com",
    }
    assert (await client.post(api + "/contacts", json=contact)).status_code == 201
    monkeypatch.setattr(phone_push, "access_token", AsyncMock(return_value="test-token"))
    original = httpx.AsyncClient.post
    pushes = []

    async def post(self, url, **kwargs):
        if str(url).startswith("https://fcm.googleapis.com/"):
            pushes.append(kwargs["json"]["message"])
            return httpx.Response(200)
        return await original(self, url, **kwargs)

    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    data = {
        "message": "Pairing test",
        "idempotency_key": "paired-alert-test",
        "share_live": True,
        "coordinates": {"latitude": 12.9, "longitude": 77.5, "accuracy": 10},
    }
    for _ in range(2):
        alert = (await client.post(api + "/alerts", json=data)).json()
        assert list(alert["phone_alerts"].values()) == ["accepted"]
    assert len(pushes) == 1
    push = pushes[0]
    assert push["token"] == device["token"]
    assert (
        push["data"]["phone"] == "9876543210"
        and push["data"]["tracking"] == alert["tracking_token"]
    )
    assert push["data"]["pair"] == code and push["data"]["message"] == "Pairing test"


async def test_verified_email_links_sos_push_mail_and_mutual_contacts(user, monkeypatch):
    from backend.tests.smtp_capture import SMTPCapture

    client, app, _ = user
    repo = app.state.repo
    sender = await repo.find("users", {"email": "test@example.com"})
    receiver = await repo.create(
        "users",
        {
            "email": "amrutha@example.com",
            "full_name": "Amrutha",
            "is_active": True,
            "is_verified": True,
            "phone": "8765432109",
        },
    )
    device = {
        "device": "abcd1234-1234-1234-1234-123456789012",
        "token": "demo-receiver-token-test",
        "by_email": True,
    }
    from backend.app.schemas import PhoneRegistration

    await phone_push.register(repo, app.state.settings, receiver["id"], PhoneRegistration(**device))
    contact = {"name": "Amrutha", "relationship": "Family", "phone": "8765432109"}
    assert (await client.post("/api/v1/contacts", json=contact)).status_code == 422
    contact["email"] = "Amrutha@example.com"
    saved = (await client.post("/api/v1/contacts", json=contact)).json()
    assert (await app.state.features.incoming_contacts(receiver))["items"] == []
    await repo.update("users", sender["id"], {"is_verified": True})
    incoming = (await app.state.features.incoming_contacts(receiver))["items"]
    assert (
        len(incoming) == 1 and incoming[0]["email"] == sender["email"] and not incoming[0]["mutual"]
    )
    await repo.create(
        "contacts", {"user_id": receiver["id"], "email": sender["email"], "phone": "9876543210"}
    )
    assert (await app.state.features.incoming_contacts(receiver))["items"][0]["mutual"]
    monkeypatch.setattr(phone_push, "access_token", AsyncMock(return_value="token"))
    original = httpx.AsyncClient.post
    pushes = []

    async def post(self, url, **kwargs):
        if str(url).startswith("https://fcm.googleapis.com/"):
            pushes.append(kwargs["json"]["message"])
            return httpx.Response(200)
        return await original(self, url, **kwargs)

    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    async with SMTPCapture() as inbox:
        cfg = app.state.settings
        cfg.smtp_host, cfg.smtp_port = "127.0.0.1", inbox.port
        cfg.smtp_security, cfg.email_from = "none", "sender@example.com"
        data = {
            "message": "Test SOS",
            "idempotency_key": "email-account-test",
            "email_contacts": True,
            "share_live": True,
            "coordinates": {"latitude": 12, "longitude": 78},
        }
        for _ in range(2):
            result = (await client.post("/api/v1/alerts", json=data)).json()
            assert result["email_results"][saved["id"]] == "accepted"
        assert len(inbox.messages) == len(pushes) == 1
        assert result["tracking_token"] in inbox.messages[0].get_content()
        assert (
            pushes[0]["data"]["name"] == sender["full_name"]
            and pushes[0]["data"]["tracking"] == result["tracking_token"]
        )
