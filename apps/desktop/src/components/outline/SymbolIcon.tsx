import type { SymbolKind } from "@saras/editor";
import { Box, Braces, Hash, Heading, Package, Sigma, Type, Variable } from "lucide-react";

const ICONS: Record<SymbolKind, typeof Box> = {
  function: Sigma,
  method: Sigma,
  class: Box,
  interface: Braces,
  type: Type,
  enum: Hash,
  module: Package,
  variable: Variable,
  constant: Variable,
  property: Variable,
  heading: Heading,
  selector: Hash,
};

export function SymbolIcon({ kind, size = 14 }: { kind: SymbolKind; size?: number }) {
  const Icon = ICONS[kind];
  return <Icon size={size} className={`symbol-icon symbol-icon--${kind}`} aria-hidden />;
}
