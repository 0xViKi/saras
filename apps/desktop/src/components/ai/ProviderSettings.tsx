import { useEffect, useState } from "react";
import { Button, Select, Switch, TextInput } from "@saras/ui";
import { KeyRound, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { ProviderKind } from "@saras/shared-types";
import {
  DEFAULT_ENDPOINTS,
  endpointOf,
  isLocal,
  KIND_LABELS,
  needsKey,
  newProvider,
  originOf,
  refreshKeychain,
  refreshKeyStatus,
  removeProvider,
  setActiveProvider,
  toConfig,
  upsertProvider,
  useAiConfig,
  type AiProvider,
} from "../../ai/config";
import { ipc } from "../../ipc/client";
import { ask, reportError, toast } from "../../state/ui";

const KINDS: ProviderKind[] = ["openAi", "anthropic", "gemini", "ollama", "openAiCompatible"];

export function ProviderSettings() {
  const { providers, activeId } = useAiConfig();
  const [editing, setEditing] = useState<string | null>(activeId);
  useEffect(() => {
    void refreshKeychain();
  }, []);
  const current = providers.find((p) => p.id === editing) ?? null;
  return (
    <div className="ai-providers" data-ai-providers>
      <p className="ai-muted">
        AI is optional. Saras sends nothing until you set up a provider and press Send, and then only your message and the context you attach. Keys are kept in
        your system's credential store.
      </p>
      <div className="ai-providers__list">
        {providers.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`ai-providers__item ${p.id === editing ? "is-selected" : ""}`}
            onClick={() => setEditing(p.id)}
            data-ai-provider={p.id}
          >
            <span>{p.name}</span>
            <span className="ai-muted">{p.model || "no model"}</span>
            {p.id === activeId && <span className="ai-badge">active</span>}
          </button>
        ))}
        <AddProvider onAdded={setEditing} />
      </div>
      {current && <ProviderForm key={current.id} provider={current} active={current.id === activeId} />}
    </div>
  );
}

function AddProvider({ onAdded }: { onAdded: (id: string) => void }) {
  const [kind, setKind] = useState<ProviderKind>("openAi");
  return (
    <div className="ai-providers__add">
      <Select value={kind} onChange={(e) => setKind(e.target.value as ProviderKind)} aria-label="Provider type" data-ai-new-kind>
        {KINDS.map((k) => (
          <option key={k} value={k}>
            {KIND_LABELS[k]}
          </option>
        ))}
      </Select>
      <Button
        size="sm"
        onClick={() => {
          const p = newProvider(kind, useAiConfig.getState().providers);
          upsertProvider(p);
          onAdded(p.id);
        }}
        data-ai-add-provider
      >
        <Plus size={14} /> Add
      </Button>
    </div>
  );
}

function ProviderForm({ provider, active }: { provider: AiProvider; active: boolean }) {
  const [p, setP] = useState(provider);
  const keyStatus = useAiConfig((s) => s.keys[provider.id]);
  const keychain = useAiConfig((s) => s.keychain);
  const [key, setKey] = useState("");
  const [models, setModels] = useState<string[] | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  useEffect(() => {
    void refreshKeyStatus(provider.id);
  }, [provider.id]);

  const save = (next: AiProvider) => {
    setP(next);
    upsertProvider(next);
  };
  const origin = originOf(endpointOf(p));
  const keyOrigin = keyStatus?.origin ?? null;
  const keyMismatch = keyStatus?.location && origin && keyOrigin !== origin;

  const saveKey = async (location: "keychain" | "session") => {
    try {
      await ipc.aiSetKey(p.id, endpointOf(p), key, location);
      setKey("");
      await refreshKeyStatus(p.id);
      toast("success", location === "keychain" ? "API key saved in the system credential store" : "API key kept for this session only");
    } catch (e) {
      reportError("Could not save the API key", e);
    }
  };
  const loadModels = async () => {
    setLoadingModels(true);
    try {
      const r = await ipc.aiListModels(p.id, toConfig({ ...p, model: p.model || "x" }));
      if ("Ok" in r) {
        setModels(r.Ok);
        if (!r.Ok.length) toast("info", "The provider listed no models");
      } else {
        reportError("Could not list models", new Error(r.Err.message));
      }
    } catch (e) {
      reportError("Could not list models", e);
    } finally {
      setLoadingModels(false);
    }
  };

  return (
    <div className="ai-form" data-ai-form>
      <label className="ai-field">
        <span>Name</span>
        <TextInput value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} onBlur={() => save(p)} data-ai-name />
      </label>
      <div className="ai-field">
        <span>Type</span>
        <span>{KIND_LABELS[p.kind]}</span>
      </div>
      <label className="ai-field">
        <span>Endpoint</span>
        <TextInput
          value={p.endpoint}
          placeholder={DEFAULT_ENDPOINTS[p.kind]}
          onChange={(e) => setP({ ...p, endpoint: e.target.value })}
          onBlur={() => save(p)}
          spellCheck={false}
          data-ai-endpoint
        />
      </label>
      {!origin && <div className="ai-error">The endpoint must be an http:// or https:// URL.</div>}
      {origin && !isLocal(p) && origin.startsWith("http:") && <div className="ai-warning">This endpoint is not encrypted (http). Use https for providers on other computers.</div>}

      {(needsKey(p.kind) || p.kind === "openAiCompatible") && (
        <div className="ai-key" data-ai-key>
          <div className="ai-field">
            <span>API key</span>
            <span data-ai-key-status={keyStatus?.location ?? "none"}>
              {keyStatus?.location === "keychain" && `Saved in the system credential store for ${keyOrigin}`}
              {keyStatus?.location === "session" && `Kept for this session only, for ${keyOrigin}`}
              {!keyStatus?.location && (needsKey(p.kind) ? "Not set" : "Not set (optional for this server)")}
            </span>
          </div>
          {keyMismatch && (
            <div className="ai-warning">The key was saved for {keyOrigin}. It is not sent to {origin}; enter the key again for the new endpoint.</div>
          )}
          <div className="ai-key__row">
            <TextInput
              type="password"
              autoComplete="off"
              value={key}
              placeholder={keyStatus?.location ? "Enter a new key to replace it" : "Paste the API key"}
              onChange={(e) => setKey(e.target.value)}
              spellCheck={false}
              data-ai-key-input
            />
          </div>
          <div className="ai-key__row">
            <Button size="sm" variant="primary" disabled={!key.trim() || !origin || keychain?.available === false} onClick={() => void saveKey("keychain")} data-ai-key-save>
              <KeyRound size={14} /> Save to credential store
            </Button>
            <Button size="sm" disabled={!key.trim() || !origin} onClick={() => void saveKey("session")} data-ai-key-session>
              This session only
            </Button>
            {keyStatus?.location && (
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  await ipc.aiDeleteKey(p.id).catch((e) => reportError("Could not delete the key", e));
                  await refreshKeyStatus(p.id);
                }}
              >
                Remove key
              </Button>
            )}
          </div>
          {keychain?.available === false && (
            <div className="ai-warning" data-ai-keychain-unavailable>
              The system credential store is not available{keychain.message ? ` (${keychain.message})` : ""}. You can keep a key for this session only; it is never
              written to disk.
            </div>
          )}
        </div>
      )}

      <label className="ai-field">
        <span>Model</span>
        <div className="ai-key__row">
          <TextInput value={p.model} placeholder="model id" list={`models-${p.id}`} onChange={(e) => setP({ ...p, model: e.target.value })} onBlur={() => save(p)} spellCheck={false} data-ai-model />
          <Button size="sm" variant="ghost" onClick={() => void loadModels()} disabled={loadingModels || !origin} title="Ask the provider for its models" data-ai-list-models>
            <RefreshCw size={14} className={loadingModels ? "spin" : ""} /> Models
          </Button>
        </div>
      </label>
      {models && models.length > 0 && (
        <Select value={models.includes(p.model) ? p.model : ""} onChange={(e) => save({ ...p, model: e.target.value })} aria-label="Available models" data-ai-models>
          <option value="">Choose a model…</option>
          {models.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </Select>
      )}
      <div className="ai-grid">
        <label className="ai-field">
          <span>Temperature</span>
          <TextInput
            type="number"
            min={0}
            max={2}
            step={0.1}
            placeholder="default"
            value={p.temperature ?? ""}
            onChange={(e) => setP({ ...p, temperature: e.target.value === "" ? null : Math.min(2, Math.max(0, Number(e.target.value))) })}
            onBlur={() => save(p)}
          />
        </label>
        <label className="ai-field">
          <span>Max output tokens</span>
          <TextInput
            type="number"
            min={1}
            placeholder={p.kind === "anthropic" ? "4096" : "default"}
            value={p.maxTokens ?? ""}
            onChange={(e) => setP({ ...p, maxTokens: e.target.value === "" ? null : Math.max(1, Math.floor(Number(e.target.value))) })}
            onBlur={() => save(p)}
          />
        </label>
        <label className="ai-field">
          <span>Timeout (seconds)</span>
          <TextInput type="number" min={5} max={3600} value={p.timeoutSecs} onChange={(e) => setP({ ...p, timeoutSecs: Math.min(3600, Math.max(5, Number(e.target.value) || 120)) })} onBlur={() => save(p)} />
        </label>
      </div>
      <div className="ai-field ai-field--row">
        <span>Stream responses</span>
        <Switch checked={p.stream} onChange={(v) => save({ ...p, stream: v })} label="Stream responses" />
      </div>
      <div className="ai-key__row">
        {!active && (
          <Button size="sm" variant="primary" onClick={() => setActiveProvider(p.id)} data-ai-use>
            Use this provider
          </Button>
        )}
        <Button
          size="sm"
          variant="danger"
          onClick={async () => {
            const ok = await ask({
              title: `Remove ${p.name}?`,
              message: "Its settings and saved API key are deleted.",
              buttons: [
                { value: "remove", label: "Remove", variant: "danger" },
                { value: "cancel", label: "Cancel", variant: "ghost" },
              ],
              cancelValue: "cancel",
            });
            if (ok === "remove") await removeProvider(p.id);
          }}
        >
          <Trash2 size={14} /> Remove
        </Button>
      </div>
    </div>
  );
}
