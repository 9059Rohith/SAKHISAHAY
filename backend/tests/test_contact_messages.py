async def test_only_verified_mutual_contacts_can_chat(user):
    client, app, _ = user
    repo = app.state.repo
    sender = await repo.find("users", {"email": "test@example.com"})
    await repo.update("users", sender["id"], {"is_verified": True})
    peer = await repo.create(
        "users",
        {
            "full_name": "Demo Contact",
            "email": "peer@example.com",
            "is_active": True,
            "is_verified": True,
        },
    )
    url = "/api/v1/messages/" + peer["id"]
    await repo.create(
        "contacts", {"user_id": sender["id"], "email": peer["email"], "phone": "9876543210"}
    )
    assert (await client.post(url, json={"text": "Hello"})).status_code == 403
    reverse = await repo.create(
        "contacts", {"user_id": peer["id"], "email": sender["email"], "phone": "8765432109"}
    )
    assert (await client.post(url, json={"text": "Hello"})).status_code == 201
    messages = (await client.get(url)).json()["items"]
    assert len(messages) == 1 and messages[0]["mine"] and messages[0]["text"] == "Hello"
    await repo.delete("contacts", reverse["id"], peer["id"])
    assert (await client.get(url)).status_code == 403
