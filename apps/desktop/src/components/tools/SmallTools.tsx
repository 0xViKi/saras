import { useToolState } from "../../tools/toolState";
import { Button, Select, TextInput } from "@saras/ui";
import { RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { contrast, nameOf, parseColor, toHex, toHsl, toRgb, type Rgba } from "../../tools/color";
import { formats, parseTime, type EpochUnit } from "../../tools/timestamp";
import { inspectUuid, NIL_UUID, uuidV4, uuidV7 } from "../../tools/uuid";
import { ApplyButton, CopyButton, KeyValueTable, Section } from "./common";

export function UuidTool() {
  const [version, setVersion] = useToolState<"4" | "7">("version", "4");
  const [count, setCount] = useToolState("count", 5);
  const [upper, setUpper] = useToolState("upper", false);
  const [hyphens, setHyphens] = useToolState("hyphens", true);
  const [seed, setSeed] = useState(0);
  const [inspect, setInspect] = useToolState("inspect", "");
  const ids = useMemo(() => {
    void seed;
    return Array.from({ length: Math.max(1, Math.min(1000, count)) }, () => {
      let id = version === "4" ? uuidV4() : uuidV7();
      if (!hyphens) id = id.replace(/-/g, "");
      return upper ? id.toUpperCase() : id;
    });
  }, [version, count, upper, hyphens, seed]);
  const text = ids.join("\n");
  const info = inspectUuid(inspect);
  return (
    <div className="tool__grid">
      <div className="tool__controls">
        <Select value={version} onChange={(e) => setVersion(e.target.value as "4" | "7")} aria-label="Version">
          <option value="4">Version 4 (random)</option>
          <option value="7">Version 7 (time-ordered)</option>
        </Select>
        <label className="tool__inline">
          Count
          <TextInput type="number" min={1} max={1000} value={count} onChange={(e) => setCount(Number(e.target.value) || 1)} style={{ width: 80 }} />
        </label>
        <label className="tool__check">
          <input type="checkbox" checked={upper} onChange={(e) => setUpper(e.target.checked)} /> Upper case
        </label>
        <label className="tool__check">
          <input type="checkbox" checked={hyphens} onChange={(e) => setHyphens(e.target.checked)} /> Hyphens
        </label>
        <Button size="sm" icon={<RefreshCw size={13} />} onClick={() => setSeed((s) => s + 1)}>
          Generate
        </Button>
      </div>
      <Section
        title={`${ids.length} UUID${ids.length > 1 ? "s" : ""}`}
        actions={
          <>
            <CopyButton text={text} what={`Copied ${ids.length} UUID${ids.length > 1 ? "s" : ""}`} />
            <ApplyButton text={text} label="UUIDs" />
          </>
        }
      >
        <textarea className="tool__textarea" value={text} readOnly spellCheck={false} data-uuids />
        <p className="tool__muted">Generated with the system's cryptographically secure random source. The nil UUID is {NIL_UUID}.</p>
      </Section>
      <Section title="Inspect">
        <TextInput value={inspect} onChange={(e) => setInspect(e.target.value)} placeholder="Paste a UUID" />
        {inspect.trim() &&
          (info ? (
            <KeyValueTable
              rows={[
                { label: "Version", value: String(info.version) },
                { label: "Variant", value: info.variant },
                ...(info.time ? [{ label: "Time", value: info.time.toISOString() }] : []),
              ]}
            />
          ) : (
            <div className="tool__error">Not a UUID.</div>
          ))}
      </Section>
    </div>
  );
}

export function TimestampTool() {
  const [input, setInput] = useToolState("input", () => String(Math.floor(Date.now() / 1000)));
  const [unit, setUnit] = useToolState<"auto" | EpochUnit>("unit", "auto");
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const parsed = parseTime(input, unit === "auto" ? undefined : unit);
  return (
    <div className="tool__grid">
      <Section title="Now">
        <KeyValueTable
          rows={[
            { label: "Unix seconds", value: String(Math.floor(now / 1000)) },
            { label: "ISO 8601 (UTC)", value: new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z") },
          ]}
        />
      </Section>
      <Section title="Convert">
        <div className="tool__controls">
          <TextInput value={input} onChange={(e) => setInput(e.target.value)} placeholder="1700000000, 1700000000000 or 2024-05-01T12:00:00Z" style={{ flex: 1 }} data-time-input />
          <Select value={unit} onChange={(e) => setUnit(e.target.value as "auto" | EpochUnit)} aria-label="Unit">
            <option value="auto">Guess unit</option>
            <option value="s">Seconds</option>
            <option value="ms">Milliseconds</option>
            <option value="µs">Microseconds</option>
            <option value="ns">Nanoseconds</option>
          </Select>
        </div>
        {input.trim() &&
          (parsed ? (
            <>
              <p className="tool__muted" data-time-source>
                Read as: {parsed.source}
              </p>
              <KeyValueTable rows={formats(parsed.ms)} />
            </>
          ) : (
            <div className="tool__error">Not a Unix timestamp or a date this tool understands (ISO 8601 and RFC 2822 work).</div>
          ))}
      </Section>
    </div>
  );
}

function Swatch({ color }: { color: Rgba }) {
  return (
    <div className="tool__swatch" aria-hidden>
      <div style={{ background: toRgb(color) }} />
    </div>
  );
}

export function ColorTool() {
  const [input, setInput] = useToolState("input", "#3b82f6");
  const color = parseColor(input);
  const ratioWhite = color ? contrast(color, { r: 255, g: 255, b: 255, a: 1 }) : 0;
  const ratioBlack = color ? contrast(color, { r: 0, g: 0, b: 0, a: 1 }) : 0;
  const grade = (r: number) => (r >= 7 ? "AAA" : r >= 4.5 ? "AA" : r >= 3 ? "AA large text" : "fails");
  return (
    <div className="tool__grid">
      <div className="tool__controls">
        <input
          type="color"
          className="tool__color-input"
          value={color ? toHex({ ...color, a: 1 }).slice(0, 7) : "#000000"}
          onChange={(e) => {
            const picked = parseColor(e.target.value)!;
            setInput(toHex(color ? { ...picked, a: color.a } : picked));
          }}
          aria-label="Pick a colour"
        />
        <TextInput value={input} onChange={(e) => setInput(e.target.value)} placeholder="#rrggbb, rgb(), hsl() or a CSS name" style={{ flex: 1 }} data-color-input />
      </div>
      {!color ? (
        <div className="tool__error">Not a colour. Hex, rgb(), rgba(), hsl(), hsla() and the CSS named colours are understood.</div>
      ) : (
        <>
          <div className="tool__controls">
            <Swatch color={color} />
            <label className="tool__inline">
              Alpha
              <input type="range" min={0} max={1} step={0.01} value={color.a} onChange={(e) => setInput(toHex({ ...color, a: Number(e.target.value) }))} />
              {Math.round(color.a * 100)}%
            </label>
          </div>
          <Section title="Formats">
            <KeyValueTable
              rows={[
                { label: "Hex", value: toHex(color) },
                { label: "RGB", value: toRgb(color) },
                { label: "HSL", value: toHsl(color) },
                ...(nameOf(color) ? [{ label: "Name", value: nameOf(color)! }] : []),
              ]}
            />
          </Section>
          <Section title="Contrast (WCAG 2)">
            <KeyValueTable
              rows={[
                { label: "On white", value: `${ratioWhite.toFixed(2)}:1`, note: <span className="tool__badge">{grade(ratioWhite)}</span> },
                { label: "On black", value: `${ratioBlack.toFixed(2)}:1`, note: <span className="tool__badge">{grade(ratioBlack)}</span> },
              ]}
            />
            {color.a < 1 && <p className="tool__muted">Contrast ignores transparency.</p>}
          </Section>
        </>
      )}
    </div>
  );
}
