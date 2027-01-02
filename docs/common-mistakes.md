# Common mistakes

## Launching a test command through an unquoted interpreter path

An executable path containing spaces is split in a Unix shebang. A worker with a restricted environment may also have no Node executable on its search path. Either case can make CLI discovery or a failure classification test exercise the wrong error. Use [the command fixture](../tests/fixtures/commands.mjs) to launch the same Node binary with a quoted path and forward arguments and signals. Run `node --test tests/connect-providers.test.mjs tests/doubao-worker.test.mjs tests/minutes.test.mjs` with Node installed under a directory containing a space.

## Blocking sidebar navigation on session maintenance

Waiting for an open RPC, receipt restoration or a roster refresh before navigation makes a working click look lost. Match the live foreground Agent against the host, owner and bound ID for both Bots and Teams. Open the matching chat immediately and refresh in the background. If the binding is missing or stale, show loading while the host resolves it. A late response must never take focus from a subsequent selection. A cached ID alone does not guarantee immediate navigation. An intermediate plugin screen or a saved-tab read can still delay the switch. Check for native sidebar navigation, restore the last tab ahead of time and navigate directly on an accepted press. Navigating on pointer down can interrupt long-press sorting. Run the [sidebar tests](../tests/sidebar.test.mjs) with delayed opens and mismatched owners. In Web, measure click to workspace navigation separately from the first visible message.

## Repeated reads and stale list snapshots

Reading one shared file per owner repeats parsing and can combine different revisions in one response. Read once per request and group by owner. Keep private fields out of the response. Take the final Bot snapshot after asynchronous project discovery, before restoring chats. A snapshot taken earlier can restore a deleted chat binding. Check [mailbox usage](../tests/event-tasks.test.mjs) and [initialization](../tests/store.test.mjs). In a controlled host, remove a Bot while the first project list is pending, then release it. Both local and aggregate lists must omit the removed Bot.

Apply the same rule to connection revisions and Team recovery. Check credentials and revision against the same saved record. Group pending IDs per chat, read each history page once per lookup and commit the batch against current state. Run [connection tests](../tests/connect.test.mjs) and [Team tests](../tests/teams.test.mjs) with queued, completed and missing IDs.

## Treating a partial history as proof of non-delivery

A reset, stale cursor, repeated page or failed request can hide an existing message. Stop at the broken boundary. Preserve receipts verified on newer pages and leave unresolved IDs for retry. Before appending a batch again, check stable row IDs. Run [schedule report tests](../tests/schedule-reports.test.mjs) and [Team recovery](../tests/teams.test.mjs). Interrupt an append after the host saves it and confirm that two restarts produce one copy.

## Retaining idle queue keys

Per-Bot and per-chat queues can outlive their owners. Resolve the key when submitting work, including through a previously saved runner. Release the key after the last operation settles, even on rejection. Queue two tasks through old and new runners, reject the first and verify FIFO order. Repeat with temporary object keys and check that garbage collection releases them after completion.

## Removing a new draft after a successful rename

A successful atomic rename already consumes the draft. Unconditional cleanup can delete the next writer's file. Serialize mutations by file and clean up failed writes only. To check, create a second draft immediately after a successful rename and verify that it survives the first save's return. An aborted save must leave the previous record intact.

## Assuming every provider has the same catalog

Check the host's capabilities when selecting models or requesting permission modes. Resolve aliases before loading controls. Distinguish a missing API or failed lookup from a successful empty result. Avoid repeating successful lookups within a selection. Keep explicitly requested settings subject to validation. Run [the catalog tests](../tests/agent-config.test.mjs) and [Agent scope tests](../tests/agent-scope.test.mjs) with custom providers and missing methods.

## Using chat visibility as proof of ownership

Foreground and background chats both require a verified owner and an active user turn for Bot transfers. Apply those checks to staging and using a marketplace reference as well as local packages. Keep imported instructions inert until the user reviews the draft. Run [Agent scope tests](../tests/agent-scope.test.mjs) and verify that an unattended heartbeat cannot stage an import.

## Making optional input formats mandatory in Agent instructions

An Agent may refuse a valid request before calling a tool if session instructions present a shortcut as a prerequisite. Keep prompt guidance, tool descriptions and validation consistent for delegation and background dispatch. Resolve the exact target from the directory. Test plain names, references to earlier assignments and duplicate names with the [delegation walkthrough](agent-guide.md#delegation) and [routing tests](../tests/delegations.test.mjs).

## Bypassing the terminal proxy in a download

A direct fetch in a new service can silently ignore the daemon's proxy. Use [the shared HTTP transport](../server/http-proxy.ts) for remote requests. Keep destination and redirect checks in the service. Keep authenticated local daemon traffic separate. Test a rejecting proxy, an excluded destination and cancellation in [marketplace imports](../tests/bot-import.test.mjs) and [Connect](../tests/connect-providers.test.mjs).

An isolated host can expose an owner socket without a credential file. Use the production local client in smoke tests. Keep daemon credentials off the proxy and reject remote endpoints. Verify both connection paths in [local daemon tests](../tests/local-daemon-proxy.test.mjs) and run [event receipts](../tests/paseo-event-results-smoke.mjs) on a socket host.

## Accepting a tool outside the discovered operations

An unknown tool name must never fall through to a valid search or write. Use the same operation names for discovery, preflight and execution. Keep Apple read limits and Composio approval checks at the adapter boundary. Verify rejected names both before connection and at dispatch with [provider tests](../tests/connect-providers.test.mjs) and [Obsidian tests](../tests/connect-obsidian.test.mjs).

A shared entry point alone cannot identify a call. Check the session’s operations, parse the selected input, verify the caller and evaluate current settings before executing. In timeline cards and memory extraction, check the MCP server and routed operation, while accepting historical direct calls. Never approve an action from its description. Verify foreign names, disabled features, old receipts and invalid inputs in [scope](../tests/agent-scope.test.mjs), [mail](../tests/mail-review.test.mjs) and [memory](../tests/memory-tools.test.mjs).

## Losing a worker cycle when shortening a test

A fixed sleep can end before a worker runs. Removing it can also skip the next poll, including the check for a changed subscription or permission. Drive the workers through another cycle and wait for an observable result before asserting delivery or changing access. Run [the mailbox review test](../tests/mail-review.test.mjs) to check synchronization, pending drafts and revocation. Verify that a delayed SMTP retry requires confirmation after an exemption is removed with [the mail tests](../tests/mail-attachments.test.mjs).

Register wakeups before reading the queue so work arriving during a read cannot sleep until the idle deadline. On an empty host, submit an event while a scan is in progress. Verify the next pass starts without advancing the timer. Check [meeting tests](../tests/minutes.test.mjs) for a disabled start and continued access to stop and publish.

## Rebuilding large dependency graphs on every plugin load

Paseo checks imports and bundles both entry points when loading a directory plugin. Direct runtime imports of a large SDK, mail client or parser can bring hundreds of files back into that work. Re-export the required values through the corresponding client or server dependency entry point. Keep type imports separate, keep host modules external and preserve the SDK's protocol validation.

A single bundle can still initialize every client eagerly. Keep heavy client imports inside the first-use loader. Run `npm run prepare` and `node --test tests/plugin-build.test.mjs` for loading order, input budgets and server size. For timing, run the installed host's `compileDirectoryPlugin` on clean production installs in fresh processes. Compare wall time and CPU time on the same machine. Measure preparation separately.

## Exposing a union at the root of a tool input schema

A provider can validate every tool before processing the first prompt. A single incompatible input schema can block the whole session, even when the user never calls that tool. Both Zod unions and discriminated unions can produce this problem when converted to JSON Schema.

For every new or changed tool, inspect the serialized input schema. Use an object at the root without top-level `oneOf`, `anyOf` or `allOf`. Keep action-specific requirements and mutually exclusive fields in the runtime parser. Check that valid inputs still work and invalid combinations fail before execution.

Run `node --experimental-strip-types --test tests/agent-scope.test.mjs tests/mail-review.test.mjs` to check built-in tool schemas and mailbox validation. [Issue #164](https://github.com/zwmmm/paseo-bots-plugin/issues/164) covers the Kiro ACP failure involving `mailbox_manage` and `mail_mark_read`.

## Blocking one audio source on another

A silent frame still advances the capture clock. Missing callbacks do not. A provisional word can disappear when the recognizer finalizes background noise. Retry an empty result after a draft and discard the draft if both successful passes return no text. Test uninterrupted quiet, recovered speech and real dropouts in [the speech tests](../tests/doubao.test.mjs). Track missing intervals independently of whether the retained original rows passed verification in [the meeting tests](../tests/minutes.test.mjs).

Waiting for another frame to finish a stalled source can hold up every later utterance on a shared recognizer. Flush partial PCM, release the pending sentence on the watchdog signal and measure the missing interval from capture timestamps when the source returns. Keep the other track running. Run `node --experimental-strip-types --test tests/doubao.test.mjs` to check overlap, stalled input, partial frames, queue limits and recovery.

Let each recovery attempt wait for its first frame or a deadline before rebuilding the same source. Replacing a pending stream at every poll can keep slow devices offline indefinitely.

## Losing the verified prefix after a transcript I/O failure

A partial write to a transcript or its index must not invalidate the earlier committed rows. Use explicit positions, advance the committed cursor only after both writes succeed and keep a bounded retry batch. Keep the original, index and corrections open after a read failure. A later write cannot verify earlier bytes. Report only cached live coverage and retry original reads from the same files. Never cite uncommitted display text. Run `node --experimental-strip-types --test tests/meeting-transcript.test.mjs` to exercise disk pressure and recovery.

## Dropping queued frames on stop

Immediately killing a producer can discard frames it has already captured. Close its input, stop capture, drain queued output and wait for exit with a bounded timeout before finalizing the recognizer. Keep revocation immediate. Sample process memory asynchronously so measurement does not block stream consumption. Verify with the synthetic replay in the Agent guide, ending during speech and comparing each last source timestamp against the stop time.

## Waiting for complete utterances before decoding

Fixed recording windows delay first text and can split a word. Stream frames into the recognizer as they arrive. Use sustained captured silence to finalize, keep enough replay capacity for incoming speech and reject clearly truncated final results. A short breath must leave the decoder open. Verify with speech on both sides of an 800 ms pause followed by a longer silence. Send change notifications when drafts change and when final rows are available. Keep drafts out of stable sequence numbers, Bot triggers and citations. Test speech crossing a five-second boundary, overlapping sources, a stalled input, replay and a pause with `node --experimental-strip-types --test tests/doubao.test.mjs`. Compare the same paced samples with Live and record time to first text, latency after speech ends and character errors separately.

## Mistaking a blocked worker for slow recognition

A native helper that repeatedly writes to an undrained pipe can stall after a predictable number of calls. Nonblocking mode on the read end does not protect the writer. Keep each pointer probe independent, bound its write to one byte and close both descriptors. Reproduce with full utterances without memory sampling and check where the worker waits. A signal sent by a deadline handler is distinct from a spontaneous exit. Track the initiating failure separately from the eventual exit code or signal. Never log protocol bodies, PCM or transcript text.

Run `node --experimental-strip-types --test tests/doubao-worker.test.mjs` for failure classification and the [Agent guide](agent-guide.md#local-doubao-meetings) soak for single-process acceptance. Count launches as well as sampled PIDs. Keep intentional fault injection out of the memory run.

## Treating converter buffering as lost audio

A capture tap can contain more frames than a converter requests. Passing the entire tap once can defer samples to a later timestamp. Both microphone and system audio can then show false gaps, trim valid overlap and force short recognition jobs. Feed each request its share of the original buffer, in order, before declaring the input exhausted. Preserve real device gaps and handoffs. Run `node --experimental-strip-types --test tests/doubao.test.mjs` on macOS and check that 100 ms taps at 48 kHz produce one continuous four-second utterance.

## Holding a chat turn open for background work

Awaiting new input inside a tool keeps the Agent turn occupied even when the host can collect the data independently. For recordings and other ongoing streams, separate viewer updates from Agent wake-ups. Elapsed time and row count cannot indicate that the user addressed a Bot. Match a finalized mention locally in When called mode and keep Listen mode silent until the recap. Bind reads to the verified message and owner, freeze each batch and finish its turn. Keep the original evidence available for the final pass. Show progress as soon as a stop request starts and defer to newer host state as it arrives. Distinguish pending reads and note generation from failure, empty text and publication. Check the meeting progress cases in `tests/sidebar.test.mjs`. Run `node --experimental-strip-types --test tests/minutes.test.mjs` to check idle periods, split names, queued batches, cancellation, mode switches and final publication.

## Pulling readers back to the end of a live list

A small upward scroll can still be inside a generous bottom threshold. Treat only rounding error as the bottom, update follow state promptly and keep the visible draft in place while the reader looks back. Removing a row can clamp the scroll offset and restart following. Check the small upward scroll case in `tests/sidebar.test.mjs` and repeat it during speech in the live transcript. Verify that a new line or layout change preserves the reading position and that returning to the end resumes updates.

Paging controls that appear after the first full page can shrink a live list. Keep them in the existing header and compare the list height on the latest and middle pages with [a transcript of over 200 lines](agent-guide.md#local-doubao-meetings).

An embedded frame can scroll its parent without delivering the wheel event that tells the chat to stop following. For cards built from escaped fields, keep scrolling in the chat and isolate styles with Shadow DOM when available. Never insert model-supplied HTML directly. On a long recap, compare scrolling over a paragraph with scrolling in the margin, then append a chat item. The paragraph should stay put in both cases. Verify text selection and a manual return to the latest message.

On compact Web layouts a parent gesture handler can capture the pointer on the shadow host. A click may then target the host even though the press reached a control inside it. Keep pointer-down events on interactive controls inside the shadow root. Leave wheel events and text selection alone. In an isolated chat, tap different recap markers at a narrow width, check the selected topic after release, swipe along the timeline and scroll over the report body. Repeat with a mouse and arrow keys.

## Hiding controls before a replacement mounts

Registration and subscription readiness do not guarantee that a composer control is visible. Keep the timeline fallback until a matching control mounts on that client. Scope the match to host, chat and item, and discard stale deliveries on disconnect. Run the [two-client meeting test](../tests/sidebar.test.mjs) with missing events, reconnection and unmounting.

## Hiding status behind a long composer label

The host truncates composer pills at the trailing edge. Put elapsed time before variable-length meeting titles and use a distinct pause icon. Keep the full title in the accessible label and panel. Mathematical digit characters can switch fallback fonts and look smaller beside the title. Style the timer separately with an actual monospace font. Inherit size, color and weight from the label. Measure all ten digits in the rendered font and compare the glyph height against the title at the same size. Verify with a long title, an hour of elapsed time and a compact viewport. Run the [composer and timeline tests](../tests/sidebar.test.mjs).

## Checking only a nested view

A queue can share one timeline item and still reopen a dialog for each decision. Keep the card mounted, reset only the current draft and show receipts together after the last decision. A receipt may arrive while the same draft is still in the queue. Count it only once. For independent cards in a shared item, set spacing on their parent. Run the [queue regression](../tests/sidebar.test.mjs) and the [four-edit walkthrough](agent-guide.md#10-host-settings-approvals-and-data) on wide and narrow screens.

A matching transcript view does not verify the surrounding controls. Compare the actual parent panel and each opened view with the corresponding design at the same width. Inspect the title, action placement, dividers and status indicators in both themes. Test Close separately from End and verify the timer continues after reopening. Measure the content inside the panel and let the popover supply the background and border. Fixed heights leave empty space around short messages. Unbounded lists can hide the last rows below the sheet. Animate the anchored desktop panel and let the host animate compact sheets. Verify node identity, bottom alignment and internal scrolling with one line, a long transcript, large text and reduced motion. Use tabular digits and compare the left edges of text actions and body copy. Keep timecodes aligned across wrapped rows and hour boundaries. Audio routes are evidence metadata, not speaker names. Render replay excerpts with the same timestamp, source icon and text as transcripts. Carry source metadata with each selected excerpt instead of inferring it from translated words. Verify both icons with the [transcript and replay tests](../tests/sidebar.test.mjs). Use the replay flag to preserve ordinary topic labels and action owners. Check that routine recognition events do not insert progress rows above scrolling text. Run the [meeting layout tests](../tests/sidebar.test.mjs) and the [isolated meeting walkthrough](agent-guide.md#local-doubao-meetings).


## Ending a recording without visible delivery

Stopping capture and finishing the transcript read both precede delivery. Keep the owner’s meeting button available through writing and recoverable interruptions, including after reopening the chat. Mark the notes published only after the timeline append succeeds. A replay with Agent dispatch disabled must identify the excerpt-only result in its confirmation, action and posted message. Keep it separate from Agent publication, check ownership before posting, and deduplicate retries by meeting ID. Check the actual timeline and failure recovery in the [meeting tests](../tests/minutes.test.mjs) and the [isolated walkthrough](agent-guide.md#local-doubao-meetings).


## Rejecting independent operations as a single batch

When a helper returns independent actions, validating every item as part of the envelope can discard valid work. Check the batch shape and size first, then validate each action before applying it. Keep prompt constraints aligned with the schema and log only field names for rejected items. For [#170](https://github.com/zwmmm/paseo-bots-plugin/issues/170), run `node --experimental-strip-types --test tests/memory-tools.test.mjs` to verify mixed, invalid and oversized responses.

## Replacing full records from summaries

An automatic update or merge can lose details when the helper sees only a summary. Supply the complete replacement field from the same revision, instruct the helper to preserve unaffected details and reject replacements when the field was omitted. Apply this check to any summary-driven full-record write. The [#170 follow-up](https://github.com/zwmmm/paseo-bots-plugin/issues/170#issuecomment-8212632675) is covered by the automatic update and merge cases in `node --experimental-strip-types --test tests/memory-tools.test.mjs`.

## Using private MCP access to identify a mailbox

A Bot can adopt a chat before it qualifies for private MCP access. A scheduled Agent can open before Paseo records its ID, and later tool calls can omit launch labels. Inferring mailbox ownership from MCP admission can lose the default sender, scope message references to the host, or apply the wrong review exemption.

Resolve the current chat binding and workspace independently of MCP permissions. For scheduled mail, use the launch record or persisted run metadata to locate the run. Check the unique Bot owner and verify the running Agent, workspace and target directory with the local daemon on each call. Reject unresolved Bot runs before creating a draft or reading mail.

Run [mail-review.test.mjs](../tests/mail-review.test.mjs) and [agent-scope.test.mjs](../tests/agent-scope.test.mjs) to check late registration, missing labels, reassignment, chat succession and read-only private MCP access.

## Treating a stored main chat ID as a live delivery target

An archived or deleted chat can remain bound until another chat takes over. Background results and launch failures can arrive before anyone opens the sidebar. Resolve the target inside the same queue as chat creation, check Bot ownership and private MCP eligibility, and use the normal creation and binding path when no eligible chat remains. Keep the run ID stable across retries and check the saved target's timeline before appending again.

Run `node --experimental-strip-types --test tests/schedule-main-chat.test.mjs` to verify concurrent results, unavailable targets, and failures before and after the host writes a card.

## Passing undefined fields to JSON settings

Clearing a model, thinking level, or mode can leave explicit `undefined` fields in a selection. Optional schema fields can retain those keys, which the host rejects when validating a JSON write. Omit unset fields at the settings boundary for both immediate and queued saves. Preserve explicit values such as `false` and `null`.

For [Issue #169](https://github.com/zwmmm/paseo-bots-plugin/issues/169), run `node --experimental-strip-types --test tests/memory-tools.test.mjs` to check the host write contract. Select a custom memory extraction model and reload settings to verify the provider and model persist.

## Changing a request between validation and review

Use the saved app and task when resuming a connection card. Keep write confirmation in the resumed prompt and preserve read-only limits on legacy cards. Apply size limits to the same serialization used for storage. For [#179](https://github.com/zwmmm/paseo-bots-plugin/issues/179), run `node --test tests/agent-scope.test.mjs tests/connect-composio.test.mjs` to check both resume paths and an action just below the review limit.
