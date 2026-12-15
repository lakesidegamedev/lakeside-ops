"""Record an exact-head release decision from the staff Discord gateway."""

import asyncio
import json
import os
import tempfile
import time


def record_click(directory, custom_id, channel, card, developer):
    parts = custom_id.split(":")
    if len(parts) != 3:
        return "This approval card is invalid."
    _, number, head = parts
    if (not number.isascii() or not number.isdecimal() or len(number) > 10 or
            len(head) != 40 or any(character not in "0123456789abcdef" for character in head)):
        return "This approval card is invalid."

    try:
        entry = json.loads((directory / f"{number}.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return "This approval is still being registered or is no longer available."
    now = time.time_ns() // 1_000_000
    if (entry.get("done") or entry.get("phase") != "ready" or entry.get("card") != card or
            entry.get("head") != head or entry.get("channel") != channel or now >= entry["deadline"]):
        return "This approval is no longer current. Check the card for the latest status."
    if developer == entry["requester"]:
        return "A second developer needs to approve this Andy-authored change."

    document = {"card": card, "channel": channel, "developer": developer, "at": now}
    with tempfile.NamedTemporaryFile(mode="w", dir=directory, encoding="utf-8") as pending:
        json.dump(document, pending)
        pending.flush()
        os.fsync(pending.fileno())
        try:
            os.link(pending.name, directory / f"{number}-{head}.click")
        except FileExistsError:
            return "Approval is already recorded. Andy is following the release here."
    return "Approval recorded. Andy will update this card as the release goes live."


async def handle_release_button(interaction, custom_id, directory, bot_id, authorized):
    if not authorized:
        await interaction.response.send_message("Developer role required.", ephemeral=True)
        return
    message = interaction.message
    if message is None or message.author.id != bot_id:
        await interaction.response.send_message("Use Andy's original approval card.", ephemeral=True)
        return

    await interaction.response.defer(ephemeral=True, thinking=True)
    try:
        result = await asyncio.to_thread(
            record_click, directory, custom_id, str(interaction.channel_id), str(message.id), str(interaction.user.id)
        )
    except (OSError, ValueError, KeyError):
        result = "Andy could not record approval. Try the button again."
    await interaction.followup.send(result, ephemeral=True)
