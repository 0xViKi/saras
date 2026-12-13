import { create } from "zustand";
import { reportError } from "../state/ui";

export interface Command {
  id: string;
  title: string;
  category: string;
  /** Shown in the palette; false hides it (e.g. context-only commands). */
  palette?: boolean;
  enabled?: () => boolean;
  run: () => void | Promise<void>;
}

interface Registry {
  commands: Record<string, Command>;
}

/** Central list of user-invokable actions. Menus, the palette and keyboard
 *  shortcuts all run commands by id, so each action is defined once. */
export const useCommands = create<Registry>(() => ({ commands: {} }));

export function registerCommands(commands: Command[]): () => void {
  useCommands.setState((s) => {
    const next = { ...s.commands };
    for (const c of commands) next[c.id] = c;
    return { commands: next };
  });
  return () =>
    useCommands.setState((s) => {
      const next = { ...s.commands };
      for (const c of commands) delete next[c.id];
      return { commands: next };
    });
}

export async function runCommand(id: string): Promise<boolean> {
  const cmd = useCommands.getState().commands[id];
  if (!cmd) {
    console.warn(`Unknown command ${id}`);
    return false;
  }
  if (cmd.enabled && !cmd.enabled()) return false;
  try {
    await cmd.run();
  } catch (err) {
    console.error(`Command ${id} failed`, err);
    reportError(`${cmd.title} failed`, err);
  }
  return true;
}
