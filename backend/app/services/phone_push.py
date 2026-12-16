"""Native SOS notifications. Vercel exchanges its production identity for FCM access."""

import asyncio
import hashlib
import hmac
import logging
import os
import time

import httpx

from ..core.exceptions import AppError
from ..core.security import now, token_hash
from ..repositories import object_id

PROJECT = "sakhisahay-sos-mobile-9059"
SENDER = f"sos-notifier@{PROJECT}.iam.gserviceaccount.com"
AUDIENCE = "//iam.googleapis.com/projects/151572459907/locations/global/workloadIdentityPools/sakhi-vercel/providers/production"
SCOPE = "https://www.googleapis.com/auth/cloud-platform"
_cached = ("", 0.0)


async def register(repo, settings, user_id, data):
    # A phone's code changes when a different account signs into that installation.
    code = (
        hmac.new(
            settings.secret_key.encode(),
            f"receiver:{user_id}:{data.device}".encode(),
            hashlib.sha256,
        )
        .hexdigest()[:16]
        .upper()
    )
    await repo.db.phone_receivers.update_one(
        {"_id": token_hash(data.device)},
        {
            "$set": {
                "user_id": user_id,
                "pair_hash": token_hash(code),
                "token": data.token,
                "by_email": data.by_email,
                "updated_at": now(),
            }
        },
        upsert=True,
    )
    return {"message": code}


async def access_token(client, identity):
    global _cached
    if time.monotonic() < _cached[1]:
        return _cached[0]
    identity = identity or os.getenv("VERCEL_OIDC_TOKEN")
    if not identity:
        raise ValueError("Missing deployment identity")
    response = await client.post(
        "https://sts.googleapis.com/v1/token",
        json={
            "audience": AUDIENCE,
            "grantType": "urn:ietf:params:oauth:grant-type:token-exchange",
            "requestedTokenType": "urn:ietf:params:oauth:token-type:access_token",
            "subjectTokenType": "urn:ietf:params:oauth:token-type:jwt",
            "subjectToken": identity,
            "scope": SCOPE,
        },
    )
    response.raise_for_status()
    response = await client.post(
        f"https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/{SENDER}:generateAccessToken",
        headers={"Authorization": "Bearer " + response.json()["access_token"]},
        json={"scope": ["https://www.googleapis.com/auth/firebase.messaging"], "lifetime": "600s"},
    )
    response.raise_for_status()
    token = response.json()["accessToken"]
    _cached = (token, time.monotonic() + 540)
    return token


async def dispatch(repo, alert, user_id, identity):
    if alert["status"] != "active":
        return alert
    targets = {
        token_hash(c["pairing_code"]): c["pairing_code"]
        for c in alert["contacts"]
        if c.get("pairing_code")
    }
    addresses = {c["email"].lower() for c in alert["contacts"] if c.get("email")}
    sender = await repo.get("users", user_id)
    if addresses and sender and sender.get("is_verified"):
        recipient_ids = [
            str(row["_id"])
            async for row in repo.db.users.find(
                {"email": {"$in": list(addresses)}, "is_verified": True, "is_active": True},
                {"_id": 1},
            )
        ]
        async for phone in repo.db.phone_receivers.find(
            {"user_id": {"$in": recipient_ids}, "by_email": True}, {"pair_hash": 1}
        ):
            targets.setdefault(phone["pair_hash"], None)
    if not targets:
        return alert
    statuses = dict(alert.get("phone_alerts", {}))

    async def send(pair_hash, client, auth):
        field = pair_hash[:32]
        if field in statuses:
            return
        receiver = await repo.db.phone_receivers.find_one({"pair_hash": pair_hash})
        if not receiver:
            statuses[field] = "unpaired"
            return
        claimed = await repo.update_where(
            "alerts",
            {
                "_id": object_id(alert["id"]),
                "user_id": user_id,
                "status": "active",
                "phone_alerts." + field: {"$exists": False},
            },
            {"phone_alerts." + field: "pending"},
        )
        if not claimed:
            return
        data = {
            "pair": targets[pair_hash] or "",
            "pair_hash": pair_hash,
            "id": alert["id"],
            "name": alert.get("sender_name") or "Your trusted contact",
            "phone": alert.get("sender_phone") or "",
            "tracking": alert.get("tracking_token") or "",
            "message": alert["message"][:500],
        }
        status = "unconfirmed"
        try:
            response = await client.post(
                f"https://fcm.googleapis.com/v1/projects/{PROJECT}/messages:send",
                headers={"Authorization": "Bearer " + auth},
                json={
                    "message": {
                        "token": receiver["token"],
                        "data": data,
                        "android": {
                            "priority": "high",
                            "ttl": "300s",
                            "restricted_package_name": "in.sakhisahay.sos",
                        },
                    }
                },
            )
            if response.is_success:
                status = "accepted"
            elif response.status_code == 404:
                status = "unpaired"
        except httpx.HTTPError:
            pass
        await repo.update("alerts", alert["id"], {"phone_alerts." + field: status}, user_id)
        statuses[field] = status

    try:
        if not all(code[:32] in statuses for code in targets):
            await repo.rate_limit("phone-sos:" + user_id, 20, 3600)
            async with asyncio.timeout(8), httpx.AsyncClient(timeout=4) as client:
                auth = await access_token(client, identity)
                await asyncio.gather(*(send(code, client, auth) for code in targets))
    except (httpx.HTTPError, TimeoutError, ValueError, KeyError, AppError):
        for code in targets:
            statuses.setdefault(code[:32], "unconfirmed")
    return {**alert, "phone_alerts": statuses}


# Exercise the actual production identity and FCM project without sending a notification.
_probe = (False, 0.0)
_probe_lock = asyncio.Lock()


async def readiness(identity):
    global _probe
    async with _probe_lock:
        if time.monotonic() >= _probe[1]:
            ok = False
            try:
                async with httpx.AsyncClient(timeout=4) as client:
                    auth = await access_token(client, identity)
                    response = await client.post(
                        f"https://fcm.googleapis.com/v1/projects/{PROJECT}/messages:send",
                        headers={"Authorization": "Bearer " + auth},
                        json={
                            "validate_only": True,
                            "message": {
                                "topic": "sakhisahay-readiness",
                                "data": {"probe": "ready"},
                            },
                        },
                    )
                    response.raise_for_status()
                    ok = True
            except httpx.HTTPStatusError as exc:
                logging.getLogger(__name__).warning(
                    "Android push readiness: %s returned %d",
                    exc.request.url.host,
                    exc.response.status_code,
                )
            except (httpx.HTTPError, ValueError, KeyError):
                logging.getLogger(__name__).warning("Android push identity unavailable")
            _probe = (ok, time.monotonic() + (300 if ok else 15))
    if not _probe[0]:
        raise AppError(503, "PUSH_UNAVAILABLE", "Android push is temporarily unavailable")
    return {"message": "ready"}
