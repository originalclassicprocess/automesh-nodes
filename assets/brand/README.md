# Automesh mark D

Approved shared mark for Automesh and Automesh Node. Both silhouettes are
identical; Node adds a rounded-square center. The outline uses a 16-unit weight
and deliberately offset breaks on an 80 × 88 viewBox.

SVG files inherit `currentColor`. PNG/ICO files use the same mint foreground
and dark green tile for both editions. Small ICO entries are uncompressed DIB
for WinForms compatibility; the 256px shell entry uses PNG.

Regenerate deterministically with `node scripts/generate-brand-assets.mjs`.
Windows packaging verifies the icon hash alongside other program files.
Messenger/PWA asset replacement is tracked with its next application release;
adding these source assets alone does not update an installed messenger.
