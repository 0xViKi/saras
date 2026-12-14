import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, ContextMenu, EmptyState, IconButton, Modal, Select, type MenuItem } from "@saras/ui";
import {
  AlertTriangle,
  Bot,
  Check,
  ClipboardCopy,
  FileCode,
  FilePlus,
  FileText,
  FolderTree,
  History,
  ListTree,
  Paperclip,
  Plus,
  RotateCcw,
  Send,
  Settings2,
  Sparkles,
  Square,
  SquareTerminal,
  TextCursorInput,
  Trash2,
  Workflow,
  X,
} from "lucide-react";
import { endpointOf, isLocal, originOf, setActiveProvider, useAiConfig } from "../../ai/config";
import {
  addContext,
  cancel,
  clearHistory,
  currentConversation,
  deleteConversation,
  newConversation,
  openConversation,
  removeContext,
  retry,
  send,
  setDraftText,
  useChat,
  type AiMessage,
} from "../../ai/chat";
import { contextBytes, type ContextItem, type ContextKind } from "../../ai/context";
import { applyBlock, insertAtCursor, openInNewFile, revertApplied } from "../../ai/apply";
import { addContextOf, chooseAction, pickFilesForContext } from "../../ai/commands";
import { ACTIONS, buildMessages, estimateTokens, segments, type CodeBlock } from "../../ai/prompt";
import { renderMarkdown } from "../../tools/markdown";
import { getSetting } from "../../settings/store";
import { toggleAiSidebar } from "../../state/layout";
import { copyText } from "../../tools/source";
import { openMermaidFromText } from "../../diagrams/open";
import { ProviderSettings } from "./ProviderSettings";

const KIND_ICONS: Record<ContextKind, ReactNode> = {
  selection: <TextCursorInput size={12} />,
  document: <FileText size={12} />,
  file: <FileCode size={12} />,
  workspace: <FolderTree size={12} />,
  terminal: <SquareTerminal size={12} />,
  diagnostics: <AlertTriangle size={12} />,
};

export function formatKB(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
}

export function AiSidebar() {
  const view = useChat((s) => s.view);
  const { providers, activeId } = useAiConfig();
  return (
    <div className="ai-sidebar" data-ai-sidebar>
      <div className="ai-sidebar__head">
        <Bot size={15} />
        {providers.length > 0 ? (
          <Select value={activeId ?? ""} onChange={(e) => setActiveProvider(e.target.value)} aria-label="AI provider" className="ai-sidebar__provider" data-ai-active-provider>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.model ? ` · ${p.model}` : ""}
              </option>
            ))}
          </Select>
        ) : (
          <span className="ai-sidebar__title">AI Assistant</span>
        )}
        <span className="ai-sidebar__spacer" />
        <IconButton size="sm" label="New chat" onClick={newConversation}>
          <Plus size={14} />
        </IconButton>
        <IconButton size="sm" label="History" active={view === "history"} onClick={() => useChat.setState({ view: view === "history" ? "chat" : "history" })}>
          <History size={14} />
        </IconButton>
        <IconButton size="sm" label="AI providers" active={view === "providers"} onClick={() => useChat.setState({ view: view === "providers" ? "chat" : "providers" })} data-ai-open-providers>
          <Settings2 size={14} />
        </IconButton>
        <IconButton size="sm" label="Close" onClick={toggleAiSidebar}>
          <X size={14} />
        </IconButton>
      </div>
      {view === "providers" && <ProviderSettings />}
      {view === "history" && <HistoryView />}
      {view === "chat" && (providers.length ? <ChatView /> : <Welcome />)}
    </div>
  );
}

function Welcome() {
  return (
    <EmptyState icon={<Bot size={28} />} title="Set up an AI provider">
      <p>Use OpenAI, Anthropic, Google Gemini, a local model with Ollama, or any OpenAI-compatible server.</p>
      <p>AI is optional: nothing is sent anywhere until you configure a provider and send a message.</p>
      <Button variant="primary" onClick={() => useChat.setState({ view: "providers" })} data-ai-setup>
        Set up a provider
      </Button>
    </EmptyState>
  );
}

function HistoryView() {
  const conversations = useChat((s) => s.conversations);
  if (!conversations.length) return <EmptyState title="No conversations yet" />;
  return (
    <div className="ai-history">
      {conversations.map((c) => (
        <div key={c.id} className="ai-history__item">
          <button type="button" onClick={() => openConversation(c.id)}>
            <span className="ai-history__title">{c.title}</span>
            <span className="ai-muted">
              {new Date(c.updated).toLocaleString()} · {c.messages.filter((m) => m.role === "user").length} messages
            </span>
          </button>
          <IconButton size="sm" label="Delete conversation" onClick={() => deleteConversation(c.id)}>
            <Trash2 size={13} />
          </IconButton>
        </div>
      ))}
      <Button size="sm" variant="ghost" onClick={clearHistory}>
        Clear all history
      </Button>
    </div>
  );
}

function ChatView() {
  const conv = useChat((s) => s.conversations.find((c) => c.id === s.currentId) ?? null);
  const list = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const last = conv?.messages[conv.messages.length - 1];
  useEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [conv?.messages.length, last?.text]);
  return (
    <>
      <div
        className="ai-messages"
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        data-ai-messages
      >
        {!conv && (
          <div className="ai-messages__empty">
            <Sparkles size={22} />
            <p>Ask a question, or pick an action. Attach the selection, files, the workspace, terminal output or problems as context with the paper clip.</p>
          </div>
        )}
        {conv?.messages.map((m) => (m.role === "user" ? <UserMessage key={m.id} msg={m} /> : <AssistantMessage key={m.id} convId={conv.id} msg={m} isLast={m === last} />))}
      </div>
      <Composer />
    </>
  );
}

function ContextChip({ item, onRemove }: { item: ContextItem; onRemove?: () => void }) {
  const [open, setOpen] = useState(false);
  const bytes = useMemo(() => contextBytes([item]), [item]);
  return (
    <>
      <span className={`ai-chip ai-chip--${item.kind}`} data-ai-chip={item.kind}>
        <button type="button" className="ai-chip__body" onClick={() => setOpen(true)} title="Show exactly what is sent">
          {KIND_ICONS[item.kind]}
          <span className="ai-chip__label">{item.label}</span>
          <span className="ai-chip__size">{formatKB(bytes)}</span>
        </button>
        {onRemove && (
          <button type="button" className="ai-chip__remove" aria-label={`Remove ${item.label}`} onClick={onRemove}>
            <X size={11} />
          </button>
        )}
      </span>
      {open && (
        <Modal open onClose={() => setOpen(false)} label={item.label} width="min(900px, 92vw)">
          <div className="dialog__title">{item.label}</div>
          <div className="dialog__message">
            This exact text is sent ({formatKB(bytes)}).{item.note ? ` ${item.note}.` : ""}
          </div>
          <pre className="ai-context-preview" data-ai-context-preview>
            {item.text}
          </pre>
          <div className="dialog__buttons">
            <Button onClick={() => setOpen(false)} autoFocus>
              Close
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}

function UserMessage({ msg }: { msg: AiMessage }) {
  return (
    <div className="ai-msg ai-msg--user" data-ai-msg="user">
      {msg.context.length > 0 && (
        <div className="ai-chips">
          {msg.context.map((c) => (
            <ContextChip key={c.id} item={c} />
          ))}
        </div>
      )}
      <div className="ai-msg__text">{msg.text}</div>
    </div>
  );
}

function AssistantMessage({ convId, msg, isLast }: { convId: string; msg: AiMessage; isLast: boolean }) {
  const parts = useMemo(() => segments(msg.text), [msg.text]);
  const streaming = msg.status === "streaming";
  return (
    <div className="ai-msg ai-msg--assistant" data-ai-msg="assistant" data-ai-status={msg.status}>
      <div className="ai-msg__meta">
        {msg.provider}
        {msg.model ? ` · ${msg.model}` : ""}
        {msg.usage?.outputTokens != null && ` · ${msg.usage.inputTokens ?? "?"} → ${msg.usage.outputTokens} tokens`}
      </div>
      {parts.map((p, i) =>
        p.kind === "prose" ? (
          <div key={i} className="ai-msg__md md-preview" dangerouslySetInnerHTML={{ __html: renderMarkdown(p.text) }} />
        ) : (
          <CodeBlockView key={i} convId={convId} msg={msg} index={p.index} block={p.block} complete={!p.open && !streaming} />
        ),
      )}
      {streaming && <span className="ai-cursor" aria-label="Receiving" />}
      {msg.status === "cancelled" && <div className="ai-muted">Stopped.</div>}
      {msg.status === "error" && (
        <div className="ai-error" role="alert" data-ai-error={msg.error?.kind}>
          {msg.error?.message}
          {isLast && (
            <Button size="sm" variant="ghost" onClick={retry}>
              <RotateCcw size={13} /> Retry
            </Button>
          )}
        </div>
      )}
      {!streaming && msg.text && (
        <div className="ai-msg__actions">
          <Button size="sm" variant="ghost" onClick={() => void copyText(msg.text, "Response")} data-ai-copy-response>
            <ClipboardCopy size={13} /> Copy
          </Button>
        </div>
      )}
    </div>
  );
}

function CodeBlockView({ convId, msg, index, block, complete }: { convId: string; msg: AiMessage; index: number; block: CodeBlock; complete: boolean }) {
  const applied = msg.applied?.[index];
  const isMermaid = block.lang.toLowerCase() === "mermaid";
  return (
    <div className="ai-code" data-ai-code={index}>
      <div className="ai-code__head">
        <span>{block.lang || "code"}</span>
        {complete && (
          <span className="ai-code__actions">
            <IconButton size="sm" label="Copy" onClick={() => void copyText(block.code, "Code")}>
              <ClipboardCopy size={13} />
            </IconButton>
            <IconButton size="sm" label="Insert at cursor" onClick={() => insertAtCursor(block.code)}>
              <TextCursorInput size={13} />
            </IconButton>
            <IconButton size="sm" label="Open in new file" onClick={() => openInNewFile(block)}>
              <FilePlus size={13} />
            </IconButton>
            {isMermaid && (
              <IconButton size="sm" label="Open as diagram" onClick={() => void openMermaidFromText(block.code)} data-ai-open-mermaid>
                <Workflow size={13} />
              </IconButton>
            )}
            {applied && !applied.reverted ? (
              <Button size="sm" variant="ghost" onClick={() => revertApplied(convId, msg, index)} data-ai-revert>
                <RotateCcw size={13} /> Revert
              </Button>
            ) : (
              <Button size="sm" variant="primary" onClick={() => void applyBlock(convId, msg, index, block)} data-ai-apply>
                {applied?.reverted ? "Apply again…" : "Apply…"}
              </Button>
            )}
          </span>
        )}
      </div>
      <pre className="ai-code__body">
        <code>{block.code}</code>
      </pre>
      {applied && (
        <div className="ai-code__applied">
          {applied.reverted ? (
            "Reverted."
          ) : (
            <>
              <Check size={12} /> Applied (unsaved).
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Composer() {
  const draft = useChat((s) => s.draft);
  const running = useChat((s) => s.running);
  const provider = useAiConfig((s) => s.providers.find((p) => p.id === s.activeId) ?? null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const focusTick = useChat((s) => s.draft.context.length);
  useEffect(() => input.current?.focus(), [focusTick]);
  const conv = currentConversation();
  const estimate = useMemo(() => {
    const turns = [...(conv?.messages ?? []).map((m) => ({ role: m.role, text: m.text, context: m.context })), { role: "user" as const, text: draft.text, context: draft.context }];
    return estimateTokens(buildMessages(turns, getSetting("ai.instructions")));
  }, [conv, draft]);
  const bytes = useMemo(() => contextBytes(draft.context), [draft.context]);
  const dest = provider ? (isLocal(provider) ? "this computer" : (originOf(endpointOf(provider))?.replace(/^https?:\/\//, "") ?? "?")) : null;

  const openMenu = (e: React.MouseEvent, items: MenuItem[]) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu({ x: r.left, y: r.top - 8 - items.length * 28, items });
  };
  const contextItems: MenuItem[] = [
    { id: "selection", label: "Selection", icon: KIND_ICONS.selection, onSelect: () => void addContextOf("selection") },
    { id: "document", label: "Current File", icon: KIND_ICONS.document, onSelect: () => void addContextOf("document") },
    { id: "files", label: "Files…", icon: KIND_ICONS.file, onSelect: () => pickFilesForContext() },
    { id: "workspace", label: "Workspace…", icon: KIND_ICONS.workspace, onSelect: () => void addContextOf("workspace") },
    { id: "terminal", label: "Terminal Output", icon: KIND_ICONS.terminal, onSelect: () => void addContextOf("terminal") },
    { id: "diagnostics", label: "Problems in Current File", icon: KIND_ICONS.diagnostics, onSelect: () => void addContextOf("diagnostics") },
    { id: "allDiagnostics", label: "All Problems", icon: <ListTree size={12} />, onSelect: () => void addContextOf("allDiagnostics") },
  ];

  return (
    <div className="ai-composer" data-ai-composer>
      {draft.context.length > 0 && (
        <div className="ai-chips">
          {draft.context.map((c) => (
            <ContextChip key={c.id} item={c} onRemove={() => removeContext(c.id)} />
          ))}
        </div>
      )}
      <textarea
        ref={input}
        className="ai-composer__input"
        value={draft.text}
        placeholder={provider ? `Ask ${provider.name}… (Enter to send, Shift+Enter for a new line)` : "Set up a provider first"}
        onChange={(e) => setDraftText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
        rows={3}
        data-ai-input
      />
      <div className="ai-composer__bar">
        <IconButton size="sm" label="Attach context" onClick={(e) => openMenu(e, contextItems)} data-ai-attach>
          <Paperclip size={14} />
        </IconButton>
        <IconButton size="sm" label="Actions" onClick={(e) => openMenu(e, actionMenu())} data-ai-actions>
          <Sparkles size={14} />
        </IconButton>
        <span className="ai-composer__dest" data-ai-destination title="Where this message goes">
          {dest && (
            <>
              Sends to {dest}
              {draft.context.length > 0 && ` · ${draft.context.length} attached (${formatKB(bytes)})`} · ~{estimate.toLocaleString()} tokens
            </>
          )}
        </span>
        {running ? (
          <Button size="sm" onClick={cancel} data-ai-stop>
            <Square size={12} /> Stop
          </Button>
        ) : (
          <Button size="sm" variant="primary" disabled={!draft.text.trim() || !provider} onClick={() => void send()} data-ai-send>
            <Send size={13} /> Send
          </Button>
        )}
      </div>
      {menu && <ContextMenu x={menu.x} y={Math.max(8, menu.y)} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}

function actionMenu(): MenuItem[] {
  return ACTIONS.map((a) => ({ id: a.id, label: a.title, onSelect: () => void chooseAction(a.id) }));
}
