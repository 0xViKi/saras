/**
 * Editor group layout: a tree of splits whose leaves are editor groups.
 * Pure functions only, so the tree logic is unit-tested on its own.
 */

export type SplitDirection = "row" | "column";

export type LayoutNode =
  | { kind: "group"; id: string }
  | { kind: "split"; id: string; dir: SplitDirection; children: LayoutNode[]; sizes: number[] };

/** Where a new group goes relative to an existing one. */
export type SplitSide = "left" | "right" | "up" | "down";

export const MIN_GROUP_FRACTION = 0.08;

export function leaf(id: string): LayoutNode {
  return { kind: "group", id };
}

/** Group ids in reading order (left to right, top to bottom). */
export function groupIds(node: LayoutNode): string[] {
  return node.kind === "group" ? [node.id] : node.children.flatMap(groupIds);
}

function equalSizes(n: number): number[] {
  return Array.from({ length: n }, () => 1 / n);
}

function normalise(sizes: number[]): number[] {
  const total = sizes.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return equalSizes(sizes.length);
  return sizes.map((s) => s / total);
}

/** Insert `newId` next to `targetId`. Splitting in the direction of the
 *  parent adds a sibling; otherwise the target is wrapped in a new split. */
export function splitGroup(root: LayoutNode, targetId: string, newId: string, side: SplitSide, splitId: string): LayoutNode {
  const dir: SplitDirection = side === "left" || side === "right" ? "row" : "column";
  const before = side === "left" || side === "up";

  const visit = (node: LayoutNode, parent: Extract<LayoutNode, { kind: "split" }> | null): LayoutNode => {
    if (node.kind === "group") {
      if (node.id !== targetId) return node;
      if (parent && parent.dir === dir) return node; // handled by the parent
      const children = before ? [leaf(newId), node] : [node, leaf(newId)];
      return { kind: "split", id: splitId, dir, children, sizes: [0.5, 0.5] };
    }
    const idx = node.children.findIndex((c) => c.kind === "group" && c.id === targetId);
    if (idx >= 0 && node.dir === dir) {
      const children = [...node.children];
      const sizes = [...node.sizes];
      const half = sizes[idx]! / 2;
      sizes[idx] = half;
      const at = before ? idx : idx + 1;
      children.splice(at, 0, leaf(newId));
      sizes.splice(at, 0, half);
      return { ...node, children, sizes };
    }
    return { ...node, children: node.children.map((c) => visit(c, node)) };
  };
  return visit(root, null);
}

/** Remove a group, giving its space to its neighbours and collapsing
 *  splits left with one child. Returns null if the tree would be empty. */
export function removeGroup(root: LayoutNode, id: string): LayoutNode | null {
  const visit = (node: LayoutNode): LayoutNode | null => {
    if (node.kind === "group") return node.id === id ? null : node;
    const children: LayoutNode[] = [];
    const sizes: number[] = [];
    node.children.forEach((c, i) => {
      const next = visit(c);
      if (next) {
        children.push(next);
        sizes.push(node.sizes[i] ?? 0);
      }
    });
    if (children.length === 0) return null;
    if (children.length === 1) return children[0]!;
    return { ...node, children, sizes: normalise(sizes) };
  };
  return visit(root);
}

export function setSplitSizes(root: LayoutNode, splitId: string, sizes: number[]): LayoutNode {
  if (root.kind === "group") return root;
  if (root.id === splitId) {
    if (sizes.length !== root.children.length) return root;
    const clamped = sizes.map((s) => Math.max(MIN_GROUP_FRACTION, s));
    return { ...root, sizes: normalise(clamped) };
  }
  return { ...root, children: root.children.map((c) => setSplitSizes(c, splitId, sizes)) };
}

/** Validate a layout read from storage. Unknown or duplicate groups are
 *  dropped; returns null if nothing usable remains. */
export function parseLayout(raw: unknown, known: ReadonlySet<string>): LayoutNode | null {
  const seen = new Set<string>();
  const visit = (value: unknown, depth: number): LayoutNode | null => {
    if (depth > 16 || typeof value !== "object" || value === null) return null;
    const v = value as Record<string, unknown>;
    if (v.kind === "group" && typeof v.id === "string") {
      if (!known.has(v.id) || seen.has(v.id)) return null;
      seen.add(v.id);
      return leaf(v.id);
    }
    if (v.kind === "split" && typeof v.id === "string" && (v.dir === "row" || v.dir === "column") && Array.isArray(v.children)) {
      const rawSizes = Array.isArray(v.sizes) ? v.sizes : [];
      const children: LayoutNode[] = [];
      const sizes: number[] = [];
      v.children.forEach((c, i) => {
        const child = visit(c, depth + 1);
        if (child) {
          children.push(child);
          const s = rawSizes[i];
          sizes.push(typeof s === "number" && Number.isFinite(s) && s > 0 ? s : 1);
        }
      });
      if (children.length === 0) return null;
      if (children.length === 1) return children[0]!;
      return { kind: "split", id: v.id, dir: v.dir, children, sizes: normalise(sizes) };
    }
    return null;
  };
  return visit(raw, 0);
}

/** The group next to `id` in reading order, wrapping around. */
export function adjacentGroup(root: LayoutNode, id: string, delta: number): string | null {
  const ids = groupIds(root);
  const i = ids.indexOf(id);
  if (i < 0 || ids.length < 2) return null;
  return ids[(i + delta + ids.length) % ids.length]!;
}
