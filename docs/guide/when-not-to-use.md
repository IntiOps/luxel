# When not to use Luxel

Luxel sends zero app-specific executable bytes to the browser (ASEF = 0). The server is the only
authority for application data and decisions. These design limits make Luxel a poor fit for apps
that depend on local execution.

- **Offline-first apps.** If people must keep working while disconnected, use an architecture with
  local storage and a sync layer that can reconcile changes after reconnecting.
- **Apps that must compute in the browser.** If a workflow needs immediate local calculations or
  needs to process files on the user's device, use a client-side framework or browser APIs that can
  run that computation locally.
- **Rich client-side editors and games.** If drawing, editing or gameplay needs local state and
  frame-by-frame feedback, use a client-side editor toolkit or game engine. Keep shared records and
  authoritative decisions on the server where the app requires them.
- **Apps that need app code in the browser.** If the app relies on browser-side libraries or custom
  browser event handlers, use a client-side framework or server-rendered pages with JavaScript
  enhancements.
