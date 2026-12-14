import { useToolState } from "../../tools/toolState";
import { Button, Select, TextInput } from "@saras/ui";
import { ArrowDownUp } from "lucide-react";
import { useMemo, useState } from "react";
import { CODECS, decode, encode, type CodecId } from "../../tools/codecs";
import { ApplyButton, CopyButton, Section, UseSourceButton } from "./common";

const MAX_INPUT = 32 * 1024 * 1024;

export function CodecTool() {
  const [codec, setCodec] = useToolState<CodecId>("codec", "base64");
  const [mode, setMode] = useToolState<"encode" | "decode">("mode", "encode");
  const [shift, setShift] = useToolState("shift", 13);
  const [input, setInput] = useToolState("input", "");
  const def = CODECS.find((c) => c.id === codec)!;

  const result = useMemo(() => {
    if (input.length > MAX_INPUT) return { error: `The input is larger than ${MAX_INPUT / 1024 / 1024} MB.`, text: "" };
    try {
      return { error: null, text: mode === "encode" ? encode(codec, input, shift) : decode(codec, input, shift) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e), text: "" };
    }
  }, [codec, mode, input, shift]);

  return (
    <div className="tool__grid">
      <div className="tool__controls">
        <Select value={codec} onChange={(e) => setCodec(e.target.value as CodecId)} aria-label="Encoding">
          {CODECS.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </Select>
        <div className="tool__segmented" role="radiogroup" aria-label="Direction">
          {(["encode", "decode"] as const).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} className={mode === m ? "is-active" : ""} onClick={() => setMode(m)}>
              {m === "encode" ? "Encode" : "Decode"}
            </button>
          ))}
        </div>
        {codec === "rotN" && (
          <label className="tool__inline">
            Shift
            <TextInput type="number" value={shift} min={-25} max={25} onChange={(e) => setShift(Number(e.target.value) || 0)} style={{ width: 72 }} />
          </label>
        )}
        <span className="tool__muted">{def.description}</span>
      </div>
      <div className="tool__panes">
        <Section title="Input" actions={<UseSourceButton onText={setInput} />}>
          <textarea className="tool__textarea" value={input} onChange={(e) => setInput(e.target.value)} spellCheck={false} placeholder="Type or paste text" data-codec-input />
        </Section>
        <Section
          title="Output"
          actions={
            <>
              <Button
                size="sm"
                variant="ghost"
                icon={<ArrowDownUp size={13} />}
                disabled={!result.text}
                title="Use the output as input and switch direction"
                onClick={() => {
                  setInput(result.text);
                  setMode(mode === "encode" ? "decode" : "encode");
                }}
              >
                Swap
              </Button>
              <CopyButton text={result.text} />
              <ApplyButton text={result.text} label={`${def.label} ${mode}`} />
            </>
          }
        >
          {result.error ? (
            <div className="tool__error" role="alert">
              {result.error}
            </div>
          ) : (
            <textarea className="tool__textarea" value={result.text} readOnly spellCheck={false} data-codec-output />
          )}
        </Section>
      </div>
    </div>
  );
}
