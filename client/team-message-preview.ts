const previewHeight = 240;

export function teamMessagePreview(height: number | undefined, expanded: boolean) {
  const overflowing = height !== undefined && height > previewHeight;
  return {
    maxHeight: expanded ? undefined : previewHeight,
    showToggle: overflowing,
    showFade: overflowing && !expanded,
  };
}
