import { JSDOM } from "jsdom";

/** Installs a browser-like global scope so client components can be clicked. */
export function installDom() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://localhost/",
  });
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    self: dom.window,
    localStorage: dom.window.localStorage,
    FormData: dom.window.FormData,
    Event: dom.window.Event,
    CustomEvent: dom.window.CustomEvent,
    Node: dom.window.Node,
    HTMLElement: dom.window.HTMLElement,
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  return dom;
}
