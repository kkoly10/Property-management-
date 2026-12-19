import "@testing-library/jest-dom/vitest";

// Node 25 and later define their own `localStorage`, which is undefined unless Node is started with
// --localstorage-file, and it hides jsdom's storage. Point both storage globals back at jsdom's.
const jsdomWindow = (globalThis as { jsdom?: { window: Window } }).jsdom?.window;
if (jsdomWindow) {
  for (const key of ["localStorage", "sessionStorage"] as const) {
    if (typeof globalThis[key] === "undefined") {
      Object.defineProperty(globalThis, key, { configurable: true, get: () => jsdomWindow[key] });
    }
  }
}
