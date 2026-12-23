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

export function starterComposer(card: unknown) {
  const input = composerInput(card);
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  if (!input || !setValue) return;
  const draft = input.value;
  const replace = (value: string) => {
    setValue.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  return async (content: string) => {
    if (composerInput(card) !== input || input.value !== draft) return false;
    const text = (draft ? content + "\n\n" + draft : content).replace(/\r\n?/g, "\n");
    replace(text);
    await new Promise(requestAnimationFrame);
    if (input.value !== text) return false;
    const root = input.closest('[data-testid="message-input-root"]');
    const send = root?.querySelector("svg.lucide-arrow-up")?.closest("button");
    if (composerInput(card) !== input || !send || send.disabled || send.ariaDisabled === "true") {
      replace(draft);
      return false;
    }
    send.click();
    return true;
  };
}
