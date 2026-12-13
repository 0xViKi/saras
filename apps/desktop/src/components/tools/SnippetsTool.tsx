import { languageNames } from "@saras/editor";
import { Button, Select, TextInput } from "@saras/ui";
import { Download, Plus, Trash2, Upload } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ipc } from "../../ipc/client";
import { ask, reportError, toast } from "../../state/ui";
import { deleteSnippet, exportSnippets, importSnippets, loadSnippets, upsertSnippet, useSnippets, type UserSnippet } from "../../tools/snippets";
import { Section } from "./common";

const blank = (): UserSnippet => ({ id: crypto.randomUUID(), language: "*", prefix: "", description: "", body: "" });

export function SnippetsTool() {
  const { snippets, loaded } = useSnippets();
  const [editing, setEditing] = useState<UserSnippet | null>(null);
  const [filter, setFilter] = useState("");
  const languages = useMemo(() => languageNames(), []);
  useEffect(() => {
    if (!loaded) void loadSnippets();
  }, [loaded]);

  const shown = snippets.filter((s) => !filter || `${s.prefix} ${s.description} ${s.language}`.toLowerCase().includes(filter.toLowerCase()));
  const problem = editing && (!editing.prefix.trim() ? "Enter a prefix" : /\s/.test(editing.prefix.trim()) ? "A prefix cannot contain spaces" : !editing.body ? "Enter the snippet body" : null);

  const doImport = async () => {
    const paths = await ipc.openFileDialog().catch(() => []);
    if (!paths[0]) return;
    try {
      const f = await ipc.readTextFile(paths[0], undefined, 4 * 1024 * 1024);
      const n = importSnippets(f.content, editing?.language ?? "*");
      toast("success", `Imported ${n} snippet${n > 1 ? "s" : ""}`, "VS Code snippets are imported for all languages; change the language of each as needed.");
    } catch (e) {
      reportError("Could not import snippets", e);
    }
  };

  const doExport = async () => {
    try {
      const path = await ipc.saveAsDialog("saras-snippets.json");
      if (path) await ipc.writeTextFile(path, { content: exportSnippets(), encoding: "utf8", hasBom: false, lineEnding: "lf", overwrite: true });
    } catch (e) {
      reportError("Could not export snippets", e);
    }
  };

  return (
    <div className="tool__grid tool__grid--snippets">
      <div className="tool__controls">
        <Button size="sm" icon={<Plus size={13} />} onClick={() => setEditing(blank())}>
          New Snippet
        </Button>
        <TextInput value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" style={{ flex: 1 }} />
        <Button size="sm" variant="ghost" icon={<Upload size={13} />} onClick={() => void doImport()}>
          Import…
        </Button>
        <Button size="sm" variant="ghost" icon={<Download size={13} />} onClick={() => void doExport()} disabled={!snippets.length}>
          Export…
        </Button>
      </div>
      <div className="tool__split">
        <div className="tool__list" role="listbox" aria-label="Snippets">
          {!shown.length && <p className="tool__muted tool__pad">{snippets.length ? "No snippets match." : "No snippets yet. Built-in language snippets are always offered; add your own here."}</p>}
          {shown.map((s) => (
            <button
              key={s.id}
              type="button"
              role="option"
              aria-selected={editing?.id === s.id}
              className={`tool__list-item${editing?.id === s.id ? " is-active" : ""}`}
              onClick={() => setEditing({ ...s })}
              data-snippet={s.prefix}
            >
              <code>{s.prefix}</code>
              <span className="tool__muted">{s.language === "*" ? "All languages" : s.language}</span>
              <span className="tool__list-desc">{s.description}</span>
            </button>
          ))}
        </div>
        {editing ? (
          <Section
            title={snippets.some((s) => s.id === editing.id) ? "Edit snippet" : "New snippet"}
            actions={
              snippets.some((s) => s.id === editing.id) ? (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Trash2 size={13} />}
                  onClick={async () => {
                    const choice = await ask({
                      title: `Delete snippet “${editing.prefix}”?`,
                      message: "This cannot be undone.",
                      buttons: [
                        { value: "delete", label: "Delete", variant: "danger" },
                        { value: "cancel", label: "Cancel", variant: "ghost" },
                      ],
                      cancelValue: "cancel",
                    });
                    if (choice === "delete") {
                      deleteSnippet(editing.id);
                      setEditing(null);
                    }
                  }}
                >
                  Delete
                </Button>
              ) : undefined
            }
          >
            <div className="tool__form">
              <label>
                Prefix
                <TextInput value={editing.prefix} onChange={(e) => setEditing({ ...editing, prefix: e.target.value })} placeholder="log" data-snippet-prefix />
              </label>
              <label>
                Language
                <Select value={editing.language} onChange={(e) => setEditing({ ...editing, language: e.target.value })}>
                  <option value="*">All languages</option>
                  {languages.map((l) => (
                    <option key={l} value={l}>
                      {l}
                    </option>
                  ))}
                </Select>
              </label>
              <label>
                Description
                <TextInput value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} placeholder="Shown in the suggestion list" />
              </label>
              <label className="tool__form-wide">
                Body
                <textarea
                  className="tool__textarea tool__textarea--code"
                  value={editing.body}
                  onChange={(e) => setEditing({ ...editing, body: e.target.value })}
                  spellCheck={false}
                  placeholder={"console.log(${1:value});${}"}
                  onKeyDown={(e) => {
                    if (e.key === "Tab") {
                      e.preventDefault();
                      const t = e.currentTarget;
                      const { selectionStart: a, selectionEnd: b } = t;
                      const v = t.value.slice(0, a) + "\t" + t.value.slice(b);
                      setEditing({ ...editing, body: v });
                      requestAnimationFrame(() => t.setSelectionRange(a + 1, a + 1));
                    }
                  }}
                  data-snippet-body
                />
              </label>
              <p className="tool__muted tool__form-wide">
                Fields: <code>{"${1:name}"}</code> or <code>{"${name}"}</code> (Tab moves between them; the same name or number edits together). Final cursor:{" "}
                <code>{"${}"}</code>. Tabs become the document's indentation.
              </p>
            </div>
            <div className="tool__controls">
              {problem && <span className="tool__error-inline">{problem}</span>}
              <span style={{ flex: 1 }} />
              <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                Cancel
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={!!problem}
                onClick={() => {
                  upsertSnippet({ ...editing, prefix: editing.prefix.trim() });
                  toast("success", `Saved snippet “${editing.prefix.trim()}”`);
                }}
              >
                Save
              </Button>
            </div>
          </Section>
        ) : (
          <p className="tool__muted tool__pad">Select a snippet to edit it, or create a new one. Type a snippet's prefix in the editor to insert it from the suggestion list, or use “Insert Snippet…”.</p>
        )}
      </div>
    </div>
  );
}
