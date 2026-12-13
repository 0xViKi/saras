import { AlertTriangle, Keyboard, Pencil, Plus, RotateCcw, Search, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatBinding, normalizeBinding, strokeFromEvent, type Keybinding } from "@saras/keybindings";
import { Button, IconButton, Kbd, Modal, Select, TextInput } from "@saras/ui";
import { runCommand, useCommands } from "../../commands/registry";
import { defaultBindings, suspendShortcuts } from "../../commands/keyboard";
import { platform } from "../../lib/platform";
import { setSetting, useSetting } from "../../settings/store";
import { setUserBindings, useKeybindings } from "../../state/keybindings";
import { ask } from "../../state/ui";

export interface EffectiveBinding {
  key: string;
  command: string;
  when?: string;
  source: "default" | "user";
}

/** The bindings in force: defaults, then user entries (which add, or with a
 *  "-" command remove). Keys are canonical. */
export function effectiveBindings(defaults: readonly Keybinding[], user: readonly Keybinding[]): EffectiveBinding[] {
  const p = platform();
  let out: EffectiveBinding[] = [];
  const apply = (b: Keybinding, source: EffectiveBinding["source"]) => {
    let key: string;
    try {
      key = normalizeBinding(b.key, p);
    } catch {
      return;
    }
    if (!b.command || b.command.startsWith("-")) {
      const removed = b.command.slice(1);
      out = out.filter((e) => e.key !== key || (removed !== "" && e.command !== removed));
      return;
    }
    out.push({ key, command: b.command, when: b.when, source });
  };
  for (const b of defaults) apply(b, "default");
  for (const b of user) apply(b, "user");
  return out;
}

/** Other commands bound to `key` whose `when` could be true at the same time
 *  (same clause, or either has none). */
function conflictsFor(all: readonly EffectiveBinding[], key: string, command: string, when?: string): EffectiveBinding[] {
  return all.filter((e) => e.key === key && e.command !== command && (!e.when || !when || e.when === when));
}

interface Row {
  command: string;
  title: string;
  category: string;
  binding: EffectiveBinding | null;
}

type Recording = { kind: "change"; row: Row } | { kind: "add"; row: Row } | { kind: "search" } | null;

/** Captures one or two key strokes. Enter confirms, Escape cancels. */
function KeyRecorder({
  onDone,
  onCancel,
  conflictsOf,
}: {
  onDone: (key: string) => void;
  onCancel: () => void;
  conflictsOf?: (key: string) => string[];
}) {
  const [strokes, setStrokes] = useState<string[]>([]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    suspendShortcuts(true);
    box.current?.focus();
    return () => suspendShortcuts(false);
  }, []);
  const onKey = (e: React.KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    if (plain && e.key === "Escape") return onCancel();
    if (plain && e.key === "Enter" && strokes.length) return onDone(strokes.join(" "));
    const stroke = strokeFromEvent(e.nativeEvent);
    if (!stroke) return; // a modifier on its own
    setStrokes((s) => (s.length >= 2 ? [stroke] : [...s, stroke]));
  };
  const key = strokes.join(" ");
  const clashes = key && conflictsOf ? conflictsOf(key) : [];
  return (
    <div className="keybindings__recorder" ref={box} tabIndex={0} onKeyDown={onKey} role="textbox" aria-label="Press the keys, then Enter">
      {key ? <Kbd>{formatBinding(key, platform())}</Kbd> : <span className="keybindings__hint">Press keys…</span>}
      <span className="keybindings__hint">Enter to accept · Escape to cancel · up to two strokes</span>
      {clashes.length > 0 && (
        <span className="keybindings__clash">
          <AlertTriangle size={12} /> Also bound to {clashes.join(", ")}
        </span>
      )}
    </div>
  );
}

export function KeybindingsPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const commands = useCommands((s) => s.commands);
  const user = useKeybindings((s) => s.user);
  const profile = useSetting("keyboard.profile");
  const vimCtrl = useSetting("keyboard.vimCtrlKeys");
  const [query, setQuery] = useState("");
  const [keyQuery, setKeyQuery] = useState<string | null>(null);
  const [recording, setRecording] = useState<Recording>(null);
  const p = platform();

  const defaults = useMemo(() => defaultBindings(), [profile, vimCtrl]);
  const effective = useMemo(() => effectiveBindings(defaults, user), [defaults, user]);
  const titleOf = (id: string) => commands[id]?.title ?? id;

  const rows = useMemo<Row[]>(() => {
    const byCommand = new Map<string, EffectiveBinding[]>();
    for (const e of effective) byCommand.set(e.command, [...(byCommand.get(e.command) ?? []), e]);
    const ids = new Set([...Object.keys(commands), ...byCommand.keys()]);
    const out: Row[] = [];
    for (const id of ids) {
      const cmd = commands[id];
      const base = { command: id, title: cmd?.title ?? id, category: cmd?.category ?? "Unknown" };
      const list = byCommand.get(id);
      if (list?.length) for (const b of list) out.push({ ...base, binding: b });
      else out.push({ ...base, binding: null });
    }
    return out.sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title) || (a.binding?.key ?? "").localeCompare(b.binding?.key ?? ""));
  }, [commands, effective]);

  const q = query.trim().toLowerCase();
  const visible = rows.filter((r) => {
    if (keyQuery !== null) return r.binding?.key === keyQuery || r.binding?.key.startsWith(`${keyQuery} `);
    if (!q) return true;
    const keyText = r.binding ? `${r.binding.key} ${formatBinding(r.binding.key, p)}`.toLowerCase() : "";
    return `${r.title} ${r.category} ${r.command} ${keyText}`.toLowerCase().includes(q);
  });

  const commit = (next: Keybinding[]) => setUserBindings(next);

  const change = (row: Row, key: string) => {
    const b = row.binding;
    if (!b) return commit([...user, { key, command: row.command }]);
    if (b.source === "user") {
      const i = user.findIndex((u) => u.command === row.command && safeNormalize(u.key) === b.key && u.when === b.when);
      if (i >= 0) {
        const next = [...user];
        next[i] = { ...next[i]!, key };
        return commit(next);
      }
    }
    commit([...user, { key: b.key, command: `-${row.command}` }, withWhen({ key, command: row.command }, b.when)]);
  };

  const add = (row: Row, key: string) => commit([...user, withWhen({ key, command: row.command }, row.binding?.when)]);

  const remove = (row: Row) => {
    const b = row.binding;
    if (!b) return;
    if (b.source === "user") {
      commit(user.filter((u) => !(u.command === row.command && safeNormalize(u.key) === b.key && u.when === b.when)));
    } else {
      commit([...user, { key: b.key, command: `-${row.command}` }]);
    }
  };

  const reset = (command: string) => commit(user.filter((u) => u.command !== command && u.command !== `-${command}`));
  const touched = (command: string) => user.some((u) => u.command === command || u.command === `-${command}`);

  const resetAll = async () => {
    const choice = await ask({
      title: "Reset keyboard shortcuts",
      message: `Remove all ${user.length} of your keybinding changes and use the ${profile} profile's defaults?`,
      buttons: [
        { value: "cancel", label: "Cancel", variant: "ghost" },
        { value: "reset", label: "Reset All", variant: "danger" },
      ],
      cancelValue: "cancel",
    });
    if (choice === "reset") commit([]);
  };

  const conflictNames = (key: string, command: string, when?: string) =>
    conflictsFor(effective, key, command, when).map((e) => titleOf(e.command));

  return (
    <Modal open={open} onClose={() => (recording ? setRecording(null) : onClose())} label="Keyboard Shortcuts" width={940} className="keybindings">
      <header className="keybindings__header">
        <h2 className="keybindings__title">Keyboard Shortcuts</h2>
        <label className="keybindings__profile">
          Profile
          <Select value={profile} onChange={(e) => setSetting("keyboard.profile", e.target.value as typeof profile)}>
            <option value="vscode">VS Code</option>
            <option value="vim">Vim</option>
            <option value="emacs">Emacs</option>
          </Select>
        </label>
        <div className="keybindings__actions">
          <Button size="sm" variant="ghost" onClick={() => void runCommand("keybindings.import")}>
            Import…
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void runCommand("keybindings.export")}>
            Export…
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void resetAll()} disabled={!user.length}>
            Reset All
          </Button>
        </div>
      </header>
      <div className="keybindings__search">
        {recording?.kind === "search" ? (
          <KeyRecorder
            onDone={(key) => {
              setKeyQuery(key);
              setRecording(null);
            }}
            onCancel={() => setRecording(null)}
          />
        ) : keyQuery !== null ? (
          <div className="keybindings__keyfilter">
            Commands bound to <Kbd>{formatBinding(keyQuery, p)}</Kbd>
            <Button size="sm" variant="ghost" onClick={() => setKeyQuery(null)}>
              Clear
            </Button>
          </div>
        ) : (
          <TextInput
            autoFocus
            icon={<Search size={14} />}
            placeholder="Search commands and keys"
            aria-label="Search keybindings"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
        <IconButton label="Search by Recording Keys" active={recording?.kind === "search" || keyQuery !== null} onClick={() => setRecording({ kind: "search" })}>
          <Keyboard size={16} />
        </IconButton>
      </div>
      <p className="keybindings__note">
        Your changes are kept on top of the {profile === "vscode" ? "VS Code" : profile === "vim" ? "Vim" : "Emacs"} profile. A{" "}
        <code>when</code> clause limits where a key works: <code>editorFocus</code> is the editor text.
      </p>
      <div className="keybindings__table" role="table" aria-label="Keybindings">
        <div className="keybindings__row is-head" role="row">
          <span role="columnheader">Command</span>
          <span role="columnheader">Keybinding</span>
          <span role="columnheader">When</span>
          <span role="columnheader">Source</span>
          <span />
        </div>
        {visible.map((r) => {
          const b = r.binding;
          const editingThis = recording && recording.kind !== "search" && recording.row === r;
          const clashes = b ? conflictNames(b.key, r.command, b.when) : [];
          return (
            <div key={`${r.command}|${b?.key ?? ""}|${b?.when ?? ""}`} className="keybindings__row" role="row" data-command={r.command}>
              <span className="keybindings__command" title={r.command}>
                <span className="keybindings__category">{r.category}:</span> {r.title}
              </span>
              <span>
                {editingThis ? (
                  <KeyRecorder
                    onDone={(key) => {
                      if (recording.kind === "change") change(r, key);
                      else add(r, key);
                      setRecording(null);
                    }}
                    onCancel={() => setRecording(null)}
                    conflictsOf={(key) => conflictNames(key, r.command, b?.when)}
                  />
                ) : b ? (
                  <span className="keybindings__key">
                    <Kbd>{formatBinding(b.key, p)}</Kbd>
                    {clashes.length > 0 && (
                      <span className="keybindings__clash" title={`Also bound to: ${clashes.join(", ")}`}>
                        <AlertTriangle size={12} aria-label="Conflict" />
                      </span>
                    )}
                  </span>
                ) : (
                  <span className="keybindings__none">—</span>
                )}
              </span>
              <span className="keybindings__when">{b?.when ?? ""}</span>
              <span className="keybindings__source">{b ? (b.source === "user" ? "User" : "Default") : ""}</span>
              <span className="keybindings__row-actions">
                <IconButton size="sm" label={b ? "Change Keybinding" : "Add Keybinding"} onClick={() => setRecording({ kind: b ? "change" : "add", row: r })}>
                  <Pencil size={13} />
                </IconButton>
                {b && (
                  <IconButton size="sm" label="Add Another Keybinding" onClick={() => setRecording({ kind: "add", row: r })}>
                    <Plus size={14} />
                  </IconButton>
                )}
                {b && (
                  <IconButton size="sm" label="Remove Keybinding" onClick={() => remove(r)}>
                    <Trash2 size={13} />
                  </IconButton>
                )}
                {touched(r.command) && (
                  <IconButton size="sm" label="Reset to Default" onClick={() => reset(r.command)}>
                    <RotateCcw size={13} />
                  </IconButton>
                )}
              </span>
            </div>
          );
        })}
        {visible.length === 0 && <div className="keybindings__empty">No commands match.</div>}
      </div>
    </Modal>
  );
}

function withWhen(b: Keybinding, when: string | undefined): Keybinding {
  return when ? { ...b, when } : b;
}

function safeNormalize(key: string): string {
  try {
    return normalizeBinding(key, platform());
  } catch {
    return key;
  }
}
