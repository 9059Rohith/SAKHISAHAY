from datetime import timedelta

from backend.app.core.security import now

P = "/api/v1"
FIX = {"latitude": 12.97, "longitude": 77.59, "accuracy": 7}


async def test_live_alert_session(user):
    client, app, _ = user
    await client.patch(P + "/users/me", json={"full_name": "Demo User", "phone": "8765432109"})
    data = {
        "message": "Test alert",
        "coordinates": FIX,
        "share_live": True,
        "idempotency_key": "live-tracking-demo",
    }
    first = (await client.post(P + "/alerts", json=data)).json()
    again = (await client.post(P + "/alerts", json=data)).json()
    assert first["id"] == again["id"] and first["tracking_token"] == again["tracking_token"]
    assert first["sender_phone"] == "8765432109"
    public = P + "/location-shares/public/" + first["tracking_token"]
    position = P + "/alerts/" + first["id"] + "/position"
    assert (await client.get(public + "x")).status_code == 404
    assert (await client.patch(position, json={**FIX, "latitude": 13})).status_code == 200
    from httpx import ASGITransport, AsyncClient

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as guest:
        view = (await guest.get(public)).json()
        assert (
            view["latitude"] == 13 and view["accuracy"] == 7 and view["sender_name"] == "Demo User"
        )
        assert "sender_phone" not in view and "user_id" not in view
        assert (await guest.patch(position, json=FIX)).status_code in (401, 403)
    assert (await client.patch(P + "/alerts/" + first["id"] + "/resolve")).status_code == 200
    assert (await client.get(public)).status_code == 404
    assert (await client.patch(position, json=FIX)).status_code == 404
    data["idempotency_key"] = "another-live-session"
    second = (await client.post(P + "/alerts", json=data)).json()
    await app.state.repo.update(
        "alerts", second["id"], {"tracking_expires": now() - timedelta(seconds=1)}
    )
    assert (
        await client.get(P + "/location-shares/public/" + second["tracking_token"])
    ).status_code == 404


async def test_no_link_without_consent_or_fix(user):
    client, _, _ = user
    for i, (consent, fix) in enumerate([(False, FIX), (True, None)]):
        record = (
            await client.post(
                P + "/alerts",
                json={
                    "message": "Help",
                    "idempotency_key": f"disabled-location-{i}",
                    "share_live": consent,
                    "coordinates": fix,
                },
            )
        ).json()
        assert record["tracking_token"] is None
