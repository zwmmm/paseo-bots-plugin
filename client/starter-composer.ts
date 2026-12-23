// Paseo 0.22 exposes no submit command for drafts. Use only the composer
// next to this card, since other tabs stay mounted in the same pane.
function composerInput(card: unknown) {
  if (!(card instanceof HTMLElement) || !card.getClientRects().length) return;
  const pane = card.closest('[data-testid^="workspace-pane-"]');
  if (!pane) return;
  for (let parent = card.parentElement; parent; parent = parent.parentElement) {
    const roots = Array.from(parent.querySelectorAll<HTMLElement>('[data-testid="message-input-root"]'))
      .filter(root => root.getClientRects().length);
    if (roots.length) {
      if (roots.length !== 1) return;
      const input = roots[0].querySelector<HTMLTextAreaElement>("textarea[data-composer-input]");
      if (!input || input.disabled || input.readOnly) return;
      return input;
    }
    if (parent === pane) return;
  }
}

// Paseo clears the composer immediately and restores the trimmed message on failure.
const submissions = new WeakMap<HTMLTextAreaElement, { content: string; message: string }>();

function beforeEdit(this: HTMLTextAreaElement) {
  if (this.value !== submissions.get(this)?.message) submissions.delete(this);
}

function afterEdit(this: HTMLTextAreaElement) {
  const last = submissions.get(this);
  if (!last) return;
  if (this.value === last.content || this.value.startsWith(last.content + "\n")) last.message = this.value;
  else submissions.delete(this);
}

export function starterComposer(card: unknown) {
  const input = composerInput(card);
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  if (!input || !setValue) return;
  const draft = input.value;
  const replace = (value: string) => {
    setValue.call(input, value);
    input.removeEventListener("input", afterEdit);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.addEventListener("input", afterEdit);
  };
  return async (content: string) => {
    if (composerInput(card) !== input || input.value !== draft) return false;
    content = content.replace(/\r\n?/g, "\n");
    const last = submissions.get(input);
    const retry = last?.content === content && last.message === draft;
    const text = retry ? draft : draft ? content + "\n\n" + draft : content;
    replace(text);
    await new Promise(requestAnimationFrame);
    if (input.value !== text) return false;
    const root = input.closest('[data-testid="message-input-root"]');
    const send = root?.querySelector("svg.lucide-arrow-up")?.closest("button");
    if (composerInput(card) !== input || !send || send.disabled || send.ariaDisabled === "true") {
      replace(draft);
      return false;
    }
    submissions.set(input, { content, message: text.trim() });
    input.addEventListener("beforeinput", beforeEdit);
    send.click();
    return true;
  };
}
