# Theming a Luxel view

Declare shared tokens in `:root` and register the token stylesheet in `styles` in
`luxel.config.ts`. Give a view element a `className` and put the matching selector
in the view's stylesheet. The compiler keeps the selectors the page can use and
follows their `var()` references across all the page's stylesheets. A token that
references another token keeps both definitions.

The [theming fixture](../../tests/fixtures/theming-app/) registers a shared token
stylesheet and a stylesheet for its preview view. Its `theme-card` class reads
`--surface`, which in turn reads `--surface-base`. The dark-mode media query
overrides `--surface-base` and the `@supports` block overrides `--day-ink`.
An explicit `@layer tokens, views;` statement sets the cascade order.

Set `color-scheme: light dark` on `:root` to opt into both schemes. Use
`light-dark(var(--day-ink), var(--night-ink))` for a declaration with two theme
values, or override a shared token in `@media (prefers-color-scheme: dark)`
when several declarations should change together. The browser's native CSS
cascade applies the chosen scheme.

After building the compiler with `npx tsc -b`, run
`node docs/perf/theming-css.mjs --json` manually from a checkout with the
release baseline. The report sums the emitted page and critical CSS bytes for
each app and verifies the runtime module SHA-256 hashes. Pass `--baseline=HEAD`
to compare against the checked-in extractor.
