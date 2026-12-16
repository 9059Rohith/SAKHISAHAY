import asyncio
import hashlib
import hmac
import json
import re
from datetime import timedelta
from email.message import EmailMessage

import httpx

from ..core.exceptions import AppError
from ..core.security import now, random_token, token_hash
from ..repositories import object_id
from .mail import Mailer


class FeatureService:
    """Owner-scoped safety records and external AI adapter."""

    def __init__(self, repo, settings):
        self.repo = repo
        self.settings = settings

    async def incoming_contacts(self, user):
        if not user.get("is_verified"):
            return {"items": [], "verification_required": True}
        collection = self.repo.db.contacts
        address = {"$regex": "^" + re.escape(user["email"]) + "$", "$options": "i"}
        owners = await collection.distinct("user_id", {"email": address})
        ids = [object_id(owner) for owner in owners if owner != user["id"]]
        saved = {
            str(email).lower()
            for email in await collection.distinct("email", {"user_id": user["id"]})
        }
        users = self.repo.db.users.find(
            {"_id": {"$in": ids}, "is_active": True, "is_verified": True},
            {"full_name": 1, "email": 1, "phone": 1},
        )
        items = [
            {
                "id": str(person["_id"]),
                "name": person["full_name"],
                "email": person["email"],
                "phone": person.get("phone"),
                "mutual": person["email"].lower() in saved,
            }
            async for person in users
        ]
        return {
            "items": sorted(items, key=lambda row: row["name"].lower()),
            "verification_required": False,
        }

    async def create(self, collection, user_id, data):
        values = data.model_dump()
        if collection == "reports":
            values.update(status="recorded", version=1)
        result = await self.repo.create(collection, {**values, "user_id": user_id})
        await self.repo.audit(user_id, "create", collection, result["id"])
        return result

    async def update(self, collection, id, user_id, data):
        values = data.model_dump()
        version = values.pop("version", None)
        if version is not None:
            values["version"] = version + 1
        result = await self.repo.update(collection, id, values, user_id, version)
        if not result:
            existing = await self.repo.get(collection, id, user_id)
            if existing and version is not None:
                raise AppError(
                    409, "VERSION_CONFLICT", "This record changed. Reload it before saving."
                )
            raise AppError(404, "NOT_FOUND", "Record not found")
        await self.repo.audit(user_id, "update", collection, id)
        return result

    async def delete(self, collection, id, user_id):
        if not await self.repo.delete(collection, id, user_id):
            raise AppError(404, "NOT_FOUND", "Record not found")
        await self.repo.audit(user_id, "delete", collection, id)
        return {"message": "Record deleted"}

    async def new_share(self, user_id, data):
        token = random_token()
        result = await self.repo.create(
            "location_shares",
            {
                **data.model_dump(),
                "user_id": user_id,
                "token_hash": token_hash(token),
                "expires_at": now() + timedelta(hours=1),
                "revoked": False,
            },
        )
        return {**result, "token": token}

    async def update_share(self, id, user_id, data):
        share = await self.repo.get("location_shares", id, user_id)
        if not share or share["revoked"] or share["expires_at"] <= now():
            raise AppError(404, "SHARE_EXPIRED", "Sharing has stopped or expired")
        return await self.repo.update("location_shares", id, data.model_dump(), user_id)

    async def revoke_share(self, id, user_id):
        if not await self.repo.update("location_shares", id, {"revoked": True}, user_id):
            raise AppError(404, "NOT_FOUND", "Share not found")
        return {"message": "Location sharing stopped. The link no longer works."}

    async def public_share(self, token):
        if len(token) > 100:
            raise AppError(404, "NOT_FOUND", "Share not found or expired")
        if token.startswith("sos-"):
            match = re.fullmatch(r"sos-([a-f0-9]{24})-([a-f0-9]{64})", token)
            if not match or not hmac.compare_digest(token, self.tracking_token(match[1])):
                raise AppError(404, "NOT_FOUND", "Location sharing has stopped or expired")
            alert = await self.repo.find(
                "alerts",
                {
                    "_id": object_id(match[1]),
                    "status": "active",
                    "tracking_expires": {"$gt": now()},
                },
            )
            if not alert:
                raise AppError(404, "NOT_FOUND", "Location sharing has stopped or expired")
            return {
                **alert["coordinates"],
                "sender_name": alert["sender_name"],
                "activated_at": alert["created_at"],
                "updated_at": alert["position_at"],
                "expires_at": alert["tracking_expires"],
            }
        share = await self.repo.find(
            "location_shares",
            {"token_hash": token_hash(token), "revoked": False, "expires_at": {"$gt": now()}},
        )
        if not share:
            raise AppError(404, "NOT_FOUND", "Share not found, stopped or expired")
        return share

    def tracking_token(self, alert_id):
        signature = hmac.new(
            self.settings.secret_key.encode(), f"sos:{alert_id}".encode(), hashlib.sha256
        ).hexdigest()
        return f"sos-{alert_id}-{signature}"

    async def alert_position(self, alert_id, user_id, data):
        stamp = now()
        result = await self.repo.update_where(
            "alerts",
            {
                "_id": object_id(alert_id),
                "user_id": user_id,
                "status": "active",
                "tracking_expires": {"$gt": stamp},
            },
            {"coordinates": data.model_dump(), "position_at": stamp},
        )
        if not result:
            raise AppError(404, "TRACKING_STOPPED", "Location sharing has stopped or expired")
        return {"message": "Updated"}

    async def alert(self, user, data):
        user_id = user["id"]
        stamp = now()
        result = await self.repo.create_once(
            "alerts",
            {"user_id": user_id, "idempotency_key": data.idempotency_key},
            {
                **data.model_dump(),
                "status": "active",
                "sender_name": user["full_name"],
                "sender_phone": user.get("phone"),
                "position_at": stamp,
                "tracking_expires": (
                    stamp + timedelta(hours=1) if data.share_live and data.coordinates else None
                ),
            },
        )
        contacts = await self.repo.list("contacts", user_id, page_size=100)
        for page in range(2, contacts["pages"] + 1):
            batch = await self.repo.list("contacts", user_id, page=page, page_size=100)
            contacts["items"].extend(batch["items"])
        if (
            result.get("tracking_expires")
            and result["tracking_expires"] > stamp
            and result["status"] == "active"
        ):
            result["tracking_token"] = self.tracking_token(result["id"])
        await self.repo.audit(user_id, "sos_saved", "alerts", result["id"])
        return {**result, "contacts": contacts["items"], "available_channels": self.channels()}

    def channels(self):
        cfg = self.settings
        channels = ["email"] if Mailer(cfg).available else []
        if cfg.twilio_auth:
            if cfg.twilio_sms_from:
                channels.append("sms")
            if cfg.twilio_whatsapp_from and cfg.twilio_whatsapp_content_sid:
                channels.append("whatsapp")
        return channels

    async def notify(self, user, alert_id, contact_id, channel):
        alert = await self.repo.get("alerts", alert_id, user["id"])
        contact = await self.repo.get("contacts", contact_id, user["id"])
        if not contact or not alert or alert["status"] != "active":
            raise AppError(404, "NOT_FOUND", "Active alert or contact unavailable")
        if channel not in self.channels() or (channel == "email" and not contact.get("email")):
            raise AppError(409, "UNAVAILABLE", "Use the contact's messaging app for this channel.")
        key = f"{contact_id}_{channel}"
        existing = alert.get("dispatch", {}).get(key)
        if existing:
            return {"message": existing}
        if self.settings.rate_limit_enabled:
            await self.repo.rate_limit("notify:" + user["id"], 20, 3600)
        field = f"dispatch.{key}"
        query = {"_id": object_id(alert_id), "user_id": user["id"], "status": "active"}
        claimed = await self.repo.update_where(
            "alerts", {**query, field: {"$exists": False}}, {field: "pending"}
        )
        if not claimed:
            latest = await self.repo.get("alerts", alert_id, user["id"])
            return {
                "message": (
                    latest.get("dispatch", {}).get(key, "unavailable") if latest else "unavailable"
                )
            }
        coords = alert.get("coordinates")
        location = (
            f"https://www.openstreetmap.org/?mlat={coords['latitude']}&mlon={coords['longitude']}"
            if coords
            else "Location unavailable"
        )
        body = f"{user['full_name']} sent a SakhiSahay SOS. Please contact them immediately. {location}"
        if channel == "email":
            body += f"\n{alert['message']}\nActivated: {alert['created_at'].isoformat()}"
            if alert.get("sender_phone"):
                body += f"\nCall back: +91{alert['sender_phone']}"
            if alert.get("tracking_expires") and alert["tracking_expires"] > now():
                body += f"\nLive location: {self.settings.frontend_url.rstrip('/')}/share/{self.tracking_token(alert_id)}"
        cfg = self.settings
        status = "accepted"
        try:
            async with asyncio.timeout(12):
                if channel == "email":
                    message = EmailMessage()
                    message["Subject"] = "SakhiSahay SOS"
                    message["From"] = cfg.email_from
                    message["To"] = contact["email"]
                    message.set_content(body)
                    await Mailer(cfg).send_message(message, attempts=1)
                else:
                    phone = "+91" + contact["phone"]
                    payload = {"From": cfg.twilio_sms_from, "To": phone, "Body": body}
                    if channel == "whatsapp":
                        payload = {
                            "From": "whatsapp:" + cfg.twilio_whatsapp_from,
                            "To": "whatsapp:" + phone,
                            "ContentSid": cfg.twilio_whatsapp_content_sid,
                            "ContentVariables": json.dumps({"1": user["full_name"], "2": location}),
                        }
                    url = f"https://api.twilio.com/2010-04-01/Accounts/{cfg.twilio_account_sid}/Messages.json"
                    async with httpx.AsyncClient(timeout=10) as client:
                        response = await client.post(url, data=payload, auth=cfg.twilio_auth)
                        response.raise_for_status()
        except (AppError, httpx.HTTPError, TimeoutError, ValueError):
            status = "unconfirmed"
        await self.repo.update("alerts", alert_id, {field: status}, user["id"])
        return {"message": status}

    async def resolve(self, user_id, id):
        result = await self.repo.update("alerts", id, {"status": "resolved"}, user_id)
        if not result:
            raise AppError(404, "NOT_FOUND", "Alert not found")
        return result

    async def generate_reply(self, message, language, history):
        if not self.settings.openai_api_key:
            raise AppError(
                503,
                "AI_UNAVAILABLE",
                "The AI assistant is not configured. You can still use contacts, reports and SOS.",
            )
        system = (
            "You are SAKHISAHAY, a calm, supportive safety information assistant for women in India. "
            "Give brief, practical, nonjudgmental guidance. In immediate danger suggest calling 112 and moving to a safer public place if possible. "
            "Never claim you contacted anyone, tracked location, filed a police report or dispatched assistance. "
            "Do not provide definitive legal or medical advice. Encourage professional support when appropriate. "
            "Do not ask for precise location, passwords or identifying information. "
            + ("Respond in Kannada." if language == "kn" else "Respond in English.")
        )
        messages = [{"role": "system", "content": system}]
        messages.extend({"role": m["role"], "content": m["text"]} for m in reversed(history))
        messages.append({"role": "user", "content": message})
        try:
            async with httpx.AsyncClient(timeout=35) as client:
                response = await client.post(
                    "https://api.openai.com/v1/chat/completions",
                    headers={"Authorization": "Bearer " + self.settings.openai_api_key},
                    json={
                        "model": self.settings.openai_model,
                        "messages": messages,
                        "max_completion_tokens": 650,
                        "store": False,
                    },
                )
            if response.status_code != 200:
                raise AppError(
                    503,
                    "AI_UNAVAILABLE",
                    "The AI provider is unavailable or its billing limit was reached. Please try again later.",
                )
            text = response.json()["choices"][0]["message"]["content"]
            if not text:
                raise ValueError("empty AI content")
            return text
        except (httpx.HTTPError, KeyError, IndexError, ValueError):
            raise AppError(
                503, "AI_UNAVAILABLE", "The AI assistant could not respond. Please try again."
            ) from None

    async def chat(self, user_id, data):
        history = await self.repo.list("chat_messages", user_id, page_size=12)
        reply = await self.generate_reply(data.message, data.language, history["items"])
        user_message = await self.repo.create(
            "chat_messages",
            {"user_id": user_id, "role": "user", "text": data.message, "language": data.language},
        )
        assistant_message = await self.repo.create(
            "chat_messages",
            {"user_id": user_id, "role": "assistant", "text": reply, "language": data.language},
        )
        return {"user": user_message, "assistant": assistant_message}
