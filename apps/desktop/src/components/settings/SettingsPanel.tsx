import { RotateCcw, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { BUILTIN_THEMES, type Theme } from "@saras/themes";
import { formatBinding, VSCODE_BINDINGS, normalizeBinding } from "@saras/keybindings";
import { Button, IconButton, Kbd, Modal, Select, Switch, TextInput } from "@saras/ui";
import { runCommand, useCommands } from "../../commands/registry";
import { platform } from "../../lib/platform";
import { DEFAULT_SETTINGS, SETTINGS, type SettingCategory, type SettingDef, type SettingKey } from "../../settings/schema";
import { resetAllSettings, resetSetting, setSetting, useSettings } from "../../settings/store";
import { ask } from "../../state/ui";

const CATEGORIES: SettingCategory[] = ["Appearance", "Workbench", "Editor", "Suggestions", "Files", "Explorer", "Search", "Keyboard"];

export function SettingsPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [category, setCategory] = useState<SettingCategory>("Appearance");
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const visible = useMemo(
    () =>
      (SETTINGS as readonly SettingDef[]).filter((s) =>
        q ? `${s.title} ${s.description} ${s.key}`.toLowerCase().includes(q) : s.category === category,
      ),
    [q, category],
  );

  return (
    <Modal open={open} onClose={onClose} label="Settings" width={880} className="settings">
      <div className="settings__layout">
        <aside className="settings__nav">
          <div className="settings__nav-title">Settings</div>
          {CATEGORIES.map((c) => (
            <button
              key={c}
              className={`settings__nav-item ${!q && c === category ? "is-active" : ""}`}
              onClick={() => {
                setQuery("");
                setCategory(c);
              }}
            >
              {c}
            </button>
          ))}
          <div className="settings__nav-spacer" />
          <div className="settings__nav-actions">
            <Button size="sm" variant="ghost" onClick={() => void runCommand("settings.import")}>
              Import…
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void runCommand("settings.export")}>
              Export…
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                const c = await ask({
                  title: "Reset settings",
                  message: "Reset every setting to its default value?",
                  buttons: [
                    { value: "reset", label: "Reset All", variant: "danger" },
                    { value: "cancel", label: "Cancel", variant: "ghost" },
                  ],
                  cancelValue: "cancel",
                });
                if (c === "reset") resetAllSettings();
              }}
            >
              Reset All…
            </Button>
          </div>
        </aside>
        <div className="settings__main">
          <div className="settings__search">
            <TextInput autoFocus icon={<Search size={14} />} placeholder="Search settings" value={query} onChange={(e) => setQuery(e.target.value)} />
            <IconButton label="Close settings" onClick={onClose}>
              <X size={16} />
            </IconButton>
          </div>
          <div className="settings__content">
            {!q && <h2 className="settings__heading">{category}</h2>}
            {!q && category === "Appearance" && <ThemeGallery />}
            {visible.map((def) => (
              <SettingRow key={def.key} def={def} />
            ))}
            {!q && category === "Keyboard" && <ShortcutList />}
            {q && visible.length === 0 && <p className="settings__empty">No settings match “{query}”.</p>}
          </div>
        </div>
      </div>
    </Modal>
  );
}

function SettingRow({ def }: { def: SettingDef }) {
  const key = def.key as SettingKey;
  const value = useSettings((s) => s.settings[key]);
  const modified = value !== DEFAULT_SETTINGS[key];
  const id = `setting-${def.key}`;
  return (
    <div className={`setting ${modified ? "is-modified" : ""}`}>
      <div className="setting__text">
        <label className="setting__title" htmlFor={id}>
          {def.title}
          {modified && (
            <button className="setting__reset" title="Reset to default" onClick={() => resetSetting(key)}>
              <RotateCcw size={11} />
            </button>
          )}
        </label>
        <div className="setting__desc">{def.description}</div>
      </div>
      <div className="setting__control">
        <Control def={def} id={id} value={value} onChange={(v) => setSetting(key, v as never)} />
      </div>
    </div>
  );
}

function Control({ def, id, value, onChange }: { def: SettingDef; id: string; value: unknown; onChange: (v: unknown) => void }) {
  switch (def.type) {
    case "boolean":
      return <Switch id={id} checked={value as boolean} onChange={onChange} label={def.title} />;
    case "number":
      return (
        <NumberInput id={id} value={value as number} min={def.min} max={def.max} step={def.step ?? 1} unit={def.unit} onChange={onChange} />
      );
    case "string":
      return <StringInput id={id} value={value as string} maxLength={def.maxLength} onChange={onChange} />;
    case "enum":
      return (
        <Select id={id} value={value as string} onChange={(e) => onChange(e.target.value)}>
          {def.options.map((o) => (
            <option key={o.value} value={o.value} disabled={"disabled" in o && o.disabled} title={"note" in o ? o.note : undefined}>
              {o.label}
              {"note" in o && o.note ? " (not available yet)" : ""}
            </option>
          ))}
        </Select>
      );
  }
}

/** Number field that only commits valid values (on blur or Enter). */
function NumberInput(props: { id: string; value: number; min: number; max: number; step: number; unit?: string; onChange: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const n = Number(draft);
    if (draft.trim() !== "" && Number.isFinite(n)) props.onChange(Math.min(props.max, Math.max(props.min, n)));
    setDraft(null);
  };
  return (
    <span className="setting__number">
      <TextInput
        id={props.id}
        type="number"
        inputMode="decimal"
        min={props.min}
        max={props.max}
        step={props.step}
        value={draft ?? String(props.value)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && commit()}
      />
      {props.unit && <span className="setting__unit">{props.unit}</span>}
    </span>
  );
}

function StringInput(props: { id: string; value: string; maxLength: number; onChange: (v: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null) props.onChange(draft);
    setDraft(null);
  };
  return (
    <TextInput
      id={props.id}
      className="setting__text-input"
      value={draft ?? props.value}
      maxLength={props.maxLength}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && commit()}
    />
  );
}

function ThemeGallery() {
  const dark = useSettings((s) => s.settings["appearance.darkTheme"]);
  const light = useSettings((s) => s.settings["appearance.lightTheme"]);
  const scheme = useSettings((s) => s.settings["appearance.colorScheme"]);
  // Clicking a card always makes that theme visible: keep following the
  // system only if the system already uses the theme's kind.
  const pick = (t: Theme) => {
    setSetting(t.kind === "dark" ? "appearance.darkTheme" : "appearance.lightTheme", t.id);
    const systemKind = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    if (scheme !== "system" || systemKind !== t.kind) setSetting("appearance.colorScheme", t.kind);
  };
  return (
    <div className="theme-gallery">
      {BUILTIN_THEMES.map((t) => (
        <button
          key={t.id}
          className={`theme-card ${t.id === dark || t.id === light ? "is-selected" : ""}`}
          onClick={() => pick(t)}
          title={`Use ${t.name}`}
        >
          <div className="theme-card__preview" style={{ background: t.ui.chrome }}>
            <div className="theme-card__side" style={{ background: t.ui.panel, borderColor: t.ui.border }} />
            <div className="theme-card__code" style={{ background: t.editor.background }}>
              <span style={{ background: t.syntax.keyword, width: "28%" }} />
              <span style={{ background: t.syntax.function, width: "46%" }} />
              <span style={{ background: t.syntax.string, width: "36%", marginLeft: 8 }} />
              <span style={{ background: t.syntax.comment, width: "52%", marginLeft: 8 }} />
              <span style={{ background: t.ui.accent, width: "22%" }} />
            </div>
          </div>
          <div className="theme-card__name">
            {t.name}
            <span className="theme-card__kind">{t.kind}</span>
          </div>
        </button>
      ))}
    </div>
  );
}

function ShortcutList() {
  const commands = useCommands((s) => s.commands);
  const p = platform();
  return (
    <div className="shortcut-list">
      <p className="settings__note">
        Application shortcuts for the VS Code profile. Editing a shortcut, and the Vim and Emacs profiles, are not available yet.
      </p>
      {VSCODE_BINDINGS.map((b) => (
        <div key={`${b.key}-${b.command}`} className="shortcut-list__row">
          <span>{commands[b.command]?.title ?? b.command}</span>
          <span className="shortcut-list__when">{b.when ? `when ${b.when}` : ""}</span>
          <Kbd>{formatBinding(normalizeBinding(b.key, p), p)}</Kbd>
        </div>
      ))}
    </div>
  );
}
