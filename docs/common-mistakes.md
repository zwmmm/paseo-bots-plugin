# Common mistakes

## Exposing a union at the root of a tool input schema

A provider can validate every tool before processing the first prompt. A single incompatible input schema can block the whole session, even when the user never calls that tool. Both Zod unions and discriminated unions can produce this problem when converted to JSON Schema.

For every new or changed tool, inspect the serialized input schema. Use an object at the root without top-level `oneOf`, `anyOf` or `allOf`. Keep action-specific requirements and mutually exclusive fields in the runtime parser. Check that valid inputs still work and invalid combinations fail before execution.

Run `node --experimental-strip-types --test tests/agent-scope.test.mjs tests/mail-review.test.mjs` to check built-in tool schemas and mailbox validation. [Issue #164](https://github.com/zwmmm/paseo-bots-plugin/issues/164) covers the Kiro ACP failure involving `mailbox_manage` and `mail_mark_read`.

## Treating one archived host chat as the permanent home of Bot-level work

Paseo can archive a Bot's registered main chat, for example after `/clear`, and the next chat is created only when the user sends its first message. Saving a schedule report with the old chat ID and marking the run as known loses the card: reopening only replays reports for the opened chat, and a crash between writing the report and appending it can also lose or duplicate the card.

Keep Bot-owned results on the Bot with an explicit `undelivered` marker. Write the marker before attempting the timeline append, clear it only after the append is confirmed, and check the target timeline for the card's ID first so a crash cannot duplicate it. Append pending cards oldest first whenever a chat becomes the main chat, including when a newly created eligible chat takes over an archived or missing main chat. Never move cards already delivered to an older chat, and do not replay report files written by older versions without the marker. New tabs must not take over while the main chat is alive, and ineligible session types must never become the main chat.

A result that waits must also be visible. Every path that keeps a card for later, including the event worker's retry loop, must mark the Bot unread. Set the badge on the saved transition to "unavailable", not on each retry, or it returns after the user has viewed it. Leave the event delivery marker untouched while waiting, or delivery to the next chat cannot set its badge. In end-to-end checks, clear badges left by earlier turns first, or the check passes without the waiting card. Regression coverage is in `tests/result-cards.test.mjs`; run `node --experimental-strip-types --test tests/result-cards.test.mjs`.

## Scanning a whole timeline once per item

`missingTimelineItems` pages back through a chat until it finds every requested ID. Calling it inside a loop multiplies that cost: 30 pending cards over a 5-page timeline took about 179 reads, and opening the chat waited for them. Pass all IDs that share a timeline in one call. A batch can fail after it has found some items, so record matches as pages arrive when a partial answer matters. Otherwise a card already shown in the old chat is delivered again. Count reads in a test with many items and several pages, as in the batched lookup and partly readable cases in `tests/result-cards.test.mjs`.

## Waiting on the plugin queue in a create hook for a plugin-created session

`open()` runs inside the plugin's `serialized` queue and may await `agent.create`, which fires `agent.create.after`. Paseo 0.22.4 does not wait for that hook, but a host that does would deadlock the open call if the hook awaited `serialized` for the session being created. Check `openingBots` and the pending chat creation record before queueing work in `agent.create.after`. The regression check is the plugin-created main chat case in `tests/result-cards.test.mjs`.
