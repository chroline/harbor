import type { FitAddon } from "@xterm/addon-fit";
import type { Terminal } from "@xterm/xterm";

export function loadTerminalFont(
  terminal: Terminal,
  fit: FitAddon,
  host: HTMLElement,
) {
  const fontFamily = getComputedStyle(host)
    .getPropertyValue("--font-mono")
    .trim();
  if (!fontFamily) return;

  // xterm measures cells when its font option changes.
  void document.fonts.load(`1em ${fontFamily}`).then(
    () => {
      if (!terminal.element?.isConnected) return;
      terminal.options.fontFamily = fontFamily;
      if (host.clientWidth) fit.fit();
    },
    () => {},
  );
}
