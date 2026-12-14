import { Select } from "@saras/ui";
import type { DocMeta, ToolId } from "../../documents";
import { TOOL_TITLES, updateDoc } from "../../documents";
import { CodecTool } from "./CodecTool";
import { HashTool } from "./HashTool";
import { JsonTool } from "./JsonTool";
import { MarkdownPreview } from "./MarkdownPreview";
import { MermaidPreview } from "../diagrams/MermaidPreview";
import { RegexTool } from "./RegexTool";
import { ColorTool, TimestampTool, UuidTool } from "./SmallTools";
import { SnippetsTool } from "./SnippetsTool";
import { ToolTabContext } from "../../tools/toolState";

const SWITCHABLE: ToolId[] = ["codec", "hash", "json", "regex", "color", "uuid", "timestamp", "snippets"];

/** A developer tool shown as an editor tab. Inputs are kept per tab (see
 *  tools/toolState.ts) while the tab is open. */
export function ToolView({ doc }: { doc: DocMeta }) {
  const tool = doc.tool!;
  if (tool.id === "markdown") return tool.source ? <MarkdownPreview source={tool.source} /> : null;
  if (tool.id === "mermaid") return tool.source ? <MermaidPreview source={tool.source} /> : null;
  return (
    <div className="tool" data-tool={tool.id}>
      <header className="tool__header">
        <Select
          value={tool.id}
          onChange={(e) => updateDoc(doc.id, { tool: { ...tool, id: e.target.value as ToolId } })}
          aria-label="Tool"
          className="tool__switch"
        >
          {SWITCHABLE.map((id) => (
            <option key={id} value={id}>
              {TOOL_TITLES[id]}
            </option>
          ))}
        </Select>
      </header>
      <div className="tool__body">
        <ToolTabContext.Provider value={`${doc.id}:${tool.id}`}>
        {tool.id === "codec" && <CodecTool />}
        {tool.id === "hash" && <HashTool />}
        {tool.id === "json" && <JsonTool />}
        {tool.id === "regex" && <RegexTool />}
        {tool.id === "color" && <ColorTool />}
        {tool.id === "uuid" && <UuidTool />}
        {tool.id === "timestamp" && <TimestampTool />}
        {tool.id === "snippets" && <SnippetsTool />}
        </ToolTabContext.Provider>
      </div>
    </div>
  );
}
