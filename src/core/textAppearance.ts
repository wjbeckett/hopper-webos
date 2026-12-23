/** The profile's text size, bold text and high contrast (#458), as the page attributes styles.css reads. */
export type TextAppearance = { textScale?: string; textWeight?: string; highContrast?: boolean };

/** Writes the ones given; the others stay as they are. */
export function applyTextAppearance({ textScale, textWeight, highContrast }: TextAppearance) {
  const root = document.documentElement;
  if (textScale !== undefined) root.dataset.textScale = textScale;
  if (textWeight !== undefined) root.dataset.textWeight = textWeight;
  if (highContrast !== undefined) root.dataset.highContrast = highContrast ? "true" : "false";
}
