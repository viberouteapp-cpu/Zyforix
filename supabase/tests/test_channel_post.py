"""Admin console: posting to the Zyforix Telegram channel through the bot."""
from conftest import STUB

ADM = {"X-Admin-Token": "adm"}


def test_channel_check_and_post(client):
    assert client.post("/api/admin/telegram/channel/check", json={"channel": "@ZyforixGame"}).status_code in (401, 403)
    r = client.post("/api/admin/telegram/channel/check", headers=ADM, json={"channel": "https://t.me/ZyforixGame"}).json()
    assert r["ok"] is True and r["channel"] == "@ZyforixGame" and r["title"] == "ZyforixGame" and r["bot"] == "@ZyforixGameBot"
    bad = lambda body: client.post("/api/admin/telegram/channel/post", headers=ADM, json=body)
    assert bad({"channel": "not a channel", "text": "hi"}).status_code == 422
    assert bad({"channel": "@ZyforixGame", "text": "  "}).status_code == 422
    assert bad({"channel": "@ZyforixGame", "text": "x" * 1100, "image_url": "https://zyforix.com/brand/og-image-v2.png"}).status_code == 422
    assert bad({"channel": "@ZyforixGame", "text": "hi", "button_text": "Play", "button_url": "javascript:alert(1)"}).status_code == 422
    STUB["tg"].clear()
    r = client.post("/api/admin/telegram/channel/post", headers=ADM, json={"channel": "@ZyforixGame", "text": "Zyforix is out!",
        "image_url": "https://zyforix.com/brand/og-image-v2.png", "button_text": "▶ Play Zyforix", "button_url": "https://t.me/ZyforixGameBot"}).json()
    assert r["ok"] and r["link"] == "https://t.me/ZyforixGame/43"
    method, body = STUB["tg"][-1]
    assert method == "sendPhoto" and body["chat_id"] == "@ZyforixGame" and body["caption"] == "Zyforix is out!"
    assert body["reply_markup"]["inline_keyboard"][0][0] == {"text": "▶ Play Zyforix", "url": "https://t.me/ZyforixGameBot"}
    audit = client.get("/api/admin/audit", headers=ADM).json()
    assert any("channel/post" in (a["action"] or "") for a in audit)
