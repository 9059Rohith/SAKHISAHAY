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
