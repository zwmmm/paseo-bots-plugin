import assert from "node:assert/strict";
import test from "node:test";
import { starterComposer } from "../client/starter-composer.ts";

function composer(t) {
  class Element extends EventTarget {
    getClientRects() { return [1]; }
    closest() { return this; }
    querySelectorAll() { return [this]; }
    querySelector() { return this; }
    get parentElement() { return this; }
    get value() { return this.text; }
    set value(text) { this.text = text; }
    click() {
      this.message = this.value.trim();
      this.value = "";
    }
  }
  for (const [key, value] of Object.entries({
    HTMLElement: Element, HTMLTextAreaElement: Element, requestAnimationFrame: queueMicrotask,
  })) {
    globalThis[key] = value;
    t.after(() => { delete globalThis[key]; });
  }
  const input = new Element();
  input.value = "Notes  ";
  return { input, send: (content = "Check") => starterComposer(input)(content) };
}

test("retry after asynchronous host restoration sends one shortcut and the draft", async t => {
  const { input, send } = composer(t);
  await send();
  assert.equal(input.message, "Check\n\nNotes");
  await Promise.resolve();
  input.value = input.message;
  await send();
  assert.equal(input.message, "Check\n\nNotes");
  input.value = input.message;
  await send("Explain");
  assert.equal(input.message, "Explain\n\nCheck\n\nNotes");
});

test("editing the restored body keeps the shortcut, a fresh paste is a new draft", async t => {
  const { input, send } = composer(t);
  await send();
  input.value = input.message;
  input.dispatchEvent(new Event("beforeinput"));
  input.value += " edited";
  input.dispatchEvent(new Event("input"));
  await send();
  assert.equal(input.message, "Check\n\nNotes edited");
  input.dispatchEvent(new Event("beforeinput"));
  input.value = input.message;
  input.dispatchEvent(new Event("input"));
  await send();
  assert.equal(input.message, "Check\n\nCheck\n\nNotes edited");
});

test("a changed draft or hidden card cancels submission", async t => {
  const { input } = composer(t);
  const submit = starterComposer(input);
  input.value = "New";
  assert.equal(await submit("Check"), false);
  const pending = starterComposer(input)("Check");
  input.getClientRects = () => [];
  assert.equal(await pending, false);
  assert.equal(input.value, "New");
  assert.equal(input.message, undefined);
});

test("cancelling another shortcut preserves the restored attempt", async t => {
  const { input, send } = composer(t);
  await send();
  input.value = input.message;
  const pending = send("Explain");
  input.disabled = true;
  assert.equal(await pending, false);
  input.disabled = false;
  await send();
  assert.equal(input.message, "Check\n\nNotes");
});

test("adding a body line by line to a restored shortcut keeps one instruction", async t => {
  const { input, send } = composer(t);
  input.value = "";
  await send();
  input.value = input.message;
  for (const part of ["\n", "\n", "Notes"]) {
    input.dispatchEvent(new Event("beforeinput"));
    input.value += part;
    input.dispatchEvent(new Event("input"));
  }
  await send();
  assert.equal(input.message, "Check\n\nNotes");
});
