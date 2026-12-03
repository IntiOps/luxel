// Runtime module "styles" (decision 15, Sprint 8, Step 3; ADR-034): the rest of a page's CSS
// without blocking its paint. A page whose CSS is above the inline limit carries its critical part
// inline and the whole page CSS as `<link rel="preload" as="style" data-luxel-css>` (hashed,
// public, with its integrity). This module turns that preload into a stylesheet. A stylesheet the
// parser inserts would make the deferred runtime wait for it (HTML: "a style sheet that is
// blocking scripts"); one applied from here blocks nothing. Only rules the first paint does not
// need arrive this way (busy indicators, status messages, hover and focus).
for (const link of document.querySelectorAll<HTMLLinkElement>('link[data-luxel-css]')) link.rel = 'stylesheet';
