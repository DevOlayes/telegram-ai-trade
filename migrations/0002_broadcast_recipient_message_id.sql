-- Store the Telegram message ID returned for each successful broadcast delivery.
-- Together with telegram_id, this allows a specific recipient message to be recalled later.
ALTER TABLE broadcast_recipients ADD COLUMN telegram_message_id INTEGER;
