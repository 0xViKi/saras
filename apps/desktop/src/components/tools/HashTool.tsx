import { useToolState } from "../../tools/toolState";
import type { FileHashes, HashAlgorithm, HashResult } from "@saras/shared-types";
import { Button, TextInput } from "@saras/ui";
import { AlertTriangle, CheckCircle2, File, XCircle } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ipc } from "../../ipc/client";
import { basename } from "../../lib/paths";
import { reportError } from "../../state/ui";
import { CopyButton, Section, UseSourceButton } from "./common";
import { useToolSource } from "../../tools/source";
import { useDocs } from "../../documents";

const ALGORITHMS: { id: HashAlgorithm; label: string }[] = [
  { id: "md5", label: "MD5" },
  { id: "sha1", label: "SHA-1" },
  { id: "sha256", label: "SHA-256" },
  { id: "sha384", label: "SHA-384" },
  { id: "sha512", label: "SHA-512" },
];

let opIds = 1;

const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);

/** Normalise a pasted hash for comparison. */
const norm = (s: string) => s.trim().toLowerCase().replace(/^(md5|sha-?\d+)[:=\s]+/i, "").replace(/[\s:]/g, "");

export function HashTool() {
  const [source, setSource] = useToolState<"text" | "file">("source", "text");
  const [algos, setAlgos] = useToolState<HashAlgorithm[]>("algos", ["sha256"]);
  const [text, setText] = useToolState("text", "");
  const [textHashes, setTextHashes] = useState<HashResult[]>([]);
  const [file, setFile] = useState<FileHashes | null>(null);
  const [running, setRunning] = useState<{ op: number; path: string; done: number; total: number } | null>(null);
  const [expected, setExpected] = useToolState("expected", "");
  const seq = useRef(0);
  const sourceId = useToolSource((st) => st.docId);
  const sourcePath = useDocs((st) => (sourceId ? (st.docs[sourceId]?.path ?? null) : null));

  useEffect(() => {
    if (source !== "text" || !algos.length) return;
    const n = ++seq.current;
    const t = setTimeout(() => {
      ipc.hashText(text, algos).then(
        (r) => n === seq.current && setTextHashes(r),
        (e) => reportError("Could not hash the text", e),
      );
    }, 120);
    return () => clearTimeout(t);
  }, [text, algos, source]);

  const hashFile = async (path: string) => {
    const op = opIds++;
    setFile(null);
    setRunning({ op, path, done: 0, total: 0 });
    try {
      const r = await ipc.hashFile(path, algos, op, (p) => setRunning((cur) => (cur && cur.op === op ? { ...cur, done: p.done, total: p.total } : cur)));
      if (!r.cancelled) setFile(r);
    } catch (e) {
      reportError("Could not hash the file", e);
    } finally {
      setRunning((cur) => (cur?.op === op ? null : cur));
    }
  };

  const pickFile = async () => {
    const paths = await ipc.openFileDialog().catch(() => []);
    if (paths[0]) await hashFile(paths[0]);
  };

  const results = source === "text" ? textHashes : (file?.hashes ?? []);
  const match = useMemo(() => {
    const e = norm(expected);
    if (!e) return null;
    const hit = results.find((r) => r.hex === e);
    return hit ? { ok: true as const, algorithm: hit.algorithm } : { ok: false as const };
  }, [expected, results]);

  return (
    <div className="tool__grid">
      <div className="tool__controls">
        <div className="tool__segmented" role="radiogroup" aria-label="Input">
          {(["text", "file"] as const).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={source === m} className={source === m ? "is-active" : ""} onClick={() => setSource(m)}>
              {m === "text" ? "Text" : "File"}
            </button>
          ))}
        </div>
        {ALGORITHMS.map((a) => (
          <label key={a.id} className="tool__check">
            <input
              type="checkbox"
              checked={algos.includes(a.id)}
              onChange={(e) => setAlgos((cur) => (e.target.checked ? [...cur, a.id] : cur.filter((x) => x !== a.id)))}
              data-algorithm={a.id}
            />
            {a.label}
          </label>
        ))}
      </div>
      <div className="tool__note">
        <AlertTriangle size={13} /> MD5 and SHA-1 have known collision attacks. Use them only to detect accidental changes, never for security, signatures or password
        storage.
      </div>
      {source === "text" ? (
        <Section title="Text (UTF-8)" actions={<UseSourceButton onText={setText} />}>
          <textarea className="tool__textarea tool__textarea--short" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} placeholder="Type or paste text" data-hash-input />
        </Section>
      ) : (
        <Section title="File">
          <div className="tool__controls">
            <Button size="sm" icon={<File size={13} />} onClick={pickFile} disabled={!!running || !algos.length}>
              Choose File…
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!!running || !algos.length || !sourcePath}
              title={sourcePath ? `Hash ${sourcePath} as saved on disk` : "Open a saved file first"}
              onClick={() => sourcePath && void hashFile(sourcePath)}
              data-hash-active
            >
              Active File
            </Button>
            {running && (
              <>
                <span className="tool__muted" data-hash-progress>
                  Hashing {basename(running.path)}: {running.total ? `${Math.floor((running.done / running.total) * 100)}%` : "starting"} ({fmtSize(running.done)})
                </span>
                <Button size="sm" variant="ghost" onClick={() => void ipc.toolsCancel(running.op)}>
                  Cancel
                </Button>
              </>
            )}
            {file && (
              <span className="tool__muted" title={file.path}>
                {basename(file.path)} · {fmtSize(file.size)}
              </span>
            )}
          </div>
          <p className="tool__muted">Files are read in chunks, so any size works. Nothing is loaded into the editor.</p>
        </Section>
      )}
      <Section title="Hashes">
        {!algos.length ? (
          <p className="tool__muted">Choose at least one algorithm.</p>
        ) : (
          <table className="tool__table" data-hash-results>
            <tbody>
              {results.map((r) => (
                <tr key={r.algorithm} data-hash={r.algorithm}>
                  <th>
                    {ALGORITHMS.find((a) => a.id === r.algorithm)?.label}
                    {r.insecure && <span className="tool__badge is-warning">not for security</span>}
                  </th>
                  <td>
                    <code className="tool__value">{r.hex}</code>
                  </td>
                  <td className="tool__copy">
                    <CopyButton text={r.hex} label="" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
      <Section title="Compare">
        <TextInput value={expected} onChange={(e) => setExpected(e.target.value)} placeholder="Paste an expected hash to compare" data-hash-expected />
        {match && (
          <div className={`tool__match ${match.ok ? "is-ok" : "is-bad"}`} data-hash-match={match.ok ? "yes" : "no"}>
            {match.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
            {match.ok ? `Matches the ${ALGORITHMS.find((a) => a.id === match.algorithm)?.label} hash.` : "Does not match any hash above."}
          </div>
        )}
      </Section>
    </div>
  );
}
