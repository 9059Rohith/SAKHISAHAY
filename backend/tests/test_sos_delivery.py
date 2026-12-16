import json
from unittest.mock import AsyncMock

import httpx
import pytest

from backend.tests.smtp_capture import SMTPCapture


@pytest.mark.parametrize("channel", ["sms", "whatsapp", "email"])
async def test_sos_dispatch_once(user, monkeypatch, channel):
    client, app, _ = user
    cfg = app.state.settings
    cfg.twilio_account_sid = "test"
    cfg.twilio_api_key_sid = "SKtest"
    cfg.twilio_api_key_secret = "test-secret"
    cfg.twilio_sms_from = "+10000000000"
    cfg.twilio_whatsapp_from = "+10000000000"
    cfg.twilio_whatsapp_content_sid = "HXtest"
    contact = (
        await client.post(
            "/api/v1/contacts",
            json={
                "name": "Trusted Friend",
                "relationship": "Friend",
                "phone": "9876543210",
                "email": "friend@example.com",
            },
        )
    ).json()
    alert = (
        await client.post(
            "/api/v1/alerts", json={"message": "Help", "idempotency_key": "notify-once-123"}
        )
    ).json()
    url = f"/api/v1/alerts/{alert['id']}/contacts/{contact['id']}/{channel}"
    async with SMTPCapture() as inbox:
        cfg.smtp_host, cfg.smtp_port = "127.0.0.1", inbox.port
        cfg.smtp_security, cfg.email_from = "none", "sender@example.com"
        mock = AsyncMock(
            return_value=httpx.Response(201, request=httpx.Request("POST", "https://example.com"))
        )
        original = httpx.AsyncClient.post

        async def post(self, url, **kwargs):
            if str(url).startswith("https://api.twilio.com/"):
                return await mock(url, **kwargs)
            return await original(self, url, **kwargs)

        monkeypatch.setattr(httpx.AsyncClient, "post", post)
        for _ in range(2):
            assert (await client.post(url)).json() == {"message": "accepted"}
        if channel == "email":
            assert len(inbox.messages) == 1
            assert inbox.messages[0]["To"] == "friend@example.com"
        else:
            mock.assert_awaited_once()
            assert mock.call_args.kwargs["auth"] == ("SKtest", "test-secret")
            payload = mock.call_args.kwargs["data"]
            if channel == "sms":
                assert payload["To"] == "+919876543210" and "SOS" in payload["Body"]
            else:
                assert payload["To"] == "whatsapp:+919876543210"
                assert payload["ContentSid"] == "HXtest"
                assert json.loads(payload["ContentVariables"])["2"] == "Location unavailable"


async def test_provider_timeout_is_unconfirmed_and_retry_does_not_resend(user, monkeypatch):
    client, app, _ = user
    contact = (
        await client.post(
            "/api/v1/contacts",
            json={
                "name": "Trusted Friend",
                "phone": "9876543210",
                "email": "friend@example.com",
                "relationship": "Friend",
            },
        )
    ).json()
    alert = (
        await client.post(
            "/api/v1/alerts", json={"message": "Help", "idempotency_key": "timeout-test-key"}
        )
    ).json()
    url = f"/api/v1/alerts/{alert['id']}/contacts/{contact['id']}/sms"
    assert (await client.post(url)).status_code == 409
    cfg = app.state.settings
    cfg.twilio_account_sid, cfg.twilio_auth_token, cfg.twilio_sms_from = (
        "test",
        "test",
        "+10000000000",
    )
    original = httpx.AsyncClient.post
    failure = AsyncMock(side_effect=httpx.ReadTimeout("provider timed out"))

    async def post(self, path, **kwargs):
        if str(path).startswith("https://api.twilio.com/"):
            return await failure()
        return await original(self, path, **kwargs)

    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    for _ in range(2):
        assert (await client.post(url)).json() == {"message": "unconfirmed"}
    failure.assert_awaited_once()
