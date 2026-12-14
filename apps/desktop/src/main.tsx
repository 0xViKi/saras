import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "@saras/ui/styles.css";
import "./styles/app.css";
import { applyTheme, BUILTIN_THEMES } from "@saras/themes";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { bootstrap } from "./bootstrap";
import { isNativeShell } from "./ipc/client";
import { afterPaint, perfMark } from "./perf";

const root = createRoot(document.getElementById("root")!);

function Fatal({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="fatal">
      <h1>{title}</h1>
      <p>{detail}</p>
    </div>
  );
}

async function main() {
  // Paint something themed immediately, before settings load.
  applyTheme(window.matchMedia?.("(prefers-color-scheme: light)").matches ? BUILTIN_THEMES[1]! : BUILTIN_THEMES[0]!);
  if (!isNativeShell()) {
    root.render(
      <Fatal
        title="Saras desktop"
        detail="This page is the desktop application's interface and needs the native shell. Start it with `pnpm dev` from the repository root."
      />,
    );
    return;
  }
  try {
    const restore = await bootstrap();
    root.render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    void afterPaint().then(() => perfMark("first-paint"));
    await restore();
  } catch (err) {
    console.error(err);
    root.render(<Fatal title="Saras could not start" detail={err instanceof Error ? err.message : String(err)} />);
  }
}

void main();
