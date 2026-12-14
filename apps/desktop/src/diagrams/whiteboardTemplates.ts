/**
 * Starting points for new whiteboards, as Excalidraw element skeletons
 * (turned into full elements by `convertToExcalidrawElements`). Arrows bind
 * to the shapes they connect, so moving a shape keeps its connections.
 */
import type { ExcalidrawElementSkeleton } from "@excalidraw/excalidraw/data/transform";

type Skeleton = ExcalidrawElementSkeleton;

export interface WhiteboardTemplate {
  id: string;
  label: string;
  detail: string;
  build: () => Skeleton[];
}

type Rect = { x: number; y: number; w: number; h: number; round: boolean };

/** Where the line from a shape's centre towards (tx, ty) leaves the shape. */
function edgePoint(r: Rect, tx: number, ty: number, gap: number): [number, number] {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  if (dx === 0 && dy === 0) return [cx, cy];
  let t: number;
  if (r.round) {
    // Ellipses and diamonds: the ellipse through the shape's extremes.
    t = 1 / Math.sqrt((dx * dx) / ((r.w / 2) ** 2) + (dy * dy) / ((r.h / 2) ** 2));
  } else {
    t = Math.min(dx === 0 ? Infinity : r.w / 2 / Math.abs(dx), dy === 0 ? Infinity : r.h / 2 / Math.abs(dy));
  }
  const len = Math.hypot(dx, dy);
  const k = t + gap / len;
  return [cx + dx * k, cy + dy * k];
}

/**
 * Place bound arrows between their shapes. `convertToExcalidrawElements`
 * binds an arrow to the shapes named in `start`/`end` but keeps the
 * arrow's own position, so the geometry is computed here.
 */
export function layoutArrows(elements: Skeleton[]): Skeleton[] {
  const shapes = new Map<string, Rect>();
  for (const e of elements) {
    const s = e as { id?: string; type: string; x: number; y: number; width?: number; height?: number };
    if (s.id && (s.type === "rectangle" || s.type === "ellipse" || s.type === "diamond")) {
      shapes.set(s.id, { x: s.x, y: s.y, w: s.width ?? 100, h: s.height ?? 100, round: s.type !== "rectangle" });
    }
  }
  return elements.map((e) => {
    const a = e as { type: string; start?: { id?: string }; end?: { id?: string } };
    if (a.type !== "arrow" || !a.start?.id || !a.end?.id) return e;
    const from = shapes.get(a.start.id);
    const to = shapes.get(a.end.id);
    if (!from || !to) return e;
    const [x1, y1] = edgePoint(from, to.x + to.w / 2, to.y + to.h / 2, 4);
    const [x2, y2] = edgePoint(to, from.x + from.w / 2, from.y + from.h / 2, 4);
    return { ...e, x: x1, y: y1, width: Math.abs(x2 - x1), height: Math.abs(y2 - y1), points: [[0, 0], [x2 - x1, y2 - y1]] } as Skeleton;
  });
}

/** Excalifont, Excalidraw's hand-drawn font (bundled with the app). */
const FONT = 5;

const BLUE = "#a5d8ff";
const GREEN = "#b2f2bb";
const YELLOW = "#ffec99";
const RED = "#ffc9c9";
const VIOLET = "#d0bfff";
const GREY = "#e9ecef";
const ORANGE = "#ffd8a8";

type ShapeOpts = { bg?: string; stroke?: string; dashed?: boolean; fontSize?: number; rounded?: boolean };

function shape(type: "rectangle" | "ellipse" | "diamond", id: string, x: number, y: number, w: number, h: number, text: string, o: ShapeOpts = {}): Skeleton {
  return {
    type,
    id,
    x,
    y,
    width: w,
    height: h,
    backgroundColor: o.bg ?? "transparent",
    fillStyle: "solid",
    strokeColor: o.stroke ?? "#1e1e1e",
    strokeStyle: o.dashed ? "dashed" : "solid",
    roundness: o.rounded === false || type !== "rectangle" ? null : { type: 3 },
    ...(text ? { label: { text, fontSize: o.fontSize ?? 18, fontFamily: FONT } } : {}),
  } as Skeleton;
}

const box = (id: string, x: number, y: number, w: number, h: number, text: string, o?: ShapeOpts) => shape("rectangle", id, x, y, w, h, text, o);
const oval = (id: string, x: number, y: number, w: number, h: number, text: string, o?: ShapeOpts) => shape("ellipse", id, x, y, w, h, text, o);
const diamond = (id: string, x: number, y: number, w: number, h: number, text: string, o?: ShapeOpts) => shape("diamond", id, x, y, w, h, text, o);

function text(x: number, y: number, value: string, o: { fontSize?: number; color?: string; align?: "left" | "center" } = {}): Skeleton {
  return { type: "text", x, y, text: value, fontSize: o.fontSize ?? 18, fontFamily: FONT, strokeColor: o.color ?? "#1e1e1e", textAlign: o.align ?? "left" } as Skeleton;
}

type ArrowOpts = { label?: string; dashed?: boolean; head?: "arrow" | "triangle" | "diamond" | "dot" | null; tail?: "arrow" | "triangle" | "diamond" | "dot" | null; color?: string };

/** An arrow bound from one shape to another. */
function arrow(from: string, to: string, o: ArrowOpts = {}): Skeleton {
  return {
    type: "arrow",
    x: 0,
    y: 0,
    start: { id: from },
    end: { id: to },
    strokeColor: o.color ?? "#1e1e1e",
    strokeStyle: o.dashed ? "dashed" : "solid",
    endArrowhead: o.head === undefined ? "arrow" : o.head,
    startArrowhead: o.tail ?? null,
    ...(o.label ? { label: { text: o.label, fontSize: 16, fontFamily: FONT } } : {}),
  } as Skeleton;
}

/** A free arrow or line from (x, y) through relative points. */
function path(kind: "arrow" | "line", x: number, y: number, points: [number, number][], o: { dashed?: boolean; color?: string; width?: number; head?: boolean } = {}): Skeleton {
  return {
    type: kind,
    x,
    y,
    points: [[0, 0], ...points],
    strokeColor: o.color ?? "#1e1e1e",
    strokeStyle: o.dashed ? "dashed" : "solid",
    strokeWidth: o.width ?? 2,
    ...(kind === "arrow" ? { endArrowhead: o.head === false ? null : "arrow" } : {}),
  } as Skeleton;
}

function title(value: string): Skeleton {
  return text(0, -80, value, { fontSize: 28 });
}

/** A box with a bold header and a list of lines (UML classes, ERD tables). */
function table(id: string, x: number, y: number, w: number, header: string, rows: string[], bg: string): Skeleton[] {
  const head = 44;
  const rowH = 26;
  const h = head + rows.length * rowH + 14;
  return [
    box(id, x, y, w, h, "", { bg: "#ffffff", rounded: false }),
    box(`${id}-head`, x, y, w, head, header, { bg, rounded: false, fontSize: 20 }),
    text(x + 12, y + head + 8, rows.join("\n"), { fontSize: 16 }),
  ];
}

export const WHITEBOARD_TEMPLATES: WhiteboardTemplate[] = [
  {
    id: "blank",
    label: "Blank whiteboard",
    detail: "An empty canvas",
    build: () => [],
  },
  {
    id: "flowchart",
    label: "Flowchart",
    detail: "Start, steps, a decision and an end",
    build: () => [
      title("Flowchart"),
      oval("start", 90, 0, 180, 70, "Start", { bg: GREEN }),
      box("input", 70, 130, 220, 80, "Read the request", { bg: BLUE }),
      diamond("valid", 70, 270, 220, 140, "Valid?", { bg: YELLOW }),
      box("process", 70, 480, 220, 80, "Process it", { bg: BLUE }),
      box("reject", 400, 295, 220, 90, "Report the error", { bg: RED }),
      oval("end", 90, 630, 180, 70, "End", { bg: GREEN }),
      arrow("start", "input"),
      arrow("input", "valid"),
      arrow("valid", "process", { label: "yes" }),
      arrow("valid", "reject", { label: "no" }),
      arrow("process", "end"),
      arrow("reject", "end"),
    ],
  },
  {
    id: "fishbone",
    label: "Fishbone (cause and effect)",
    detail: "Six cause categories leading to a problem",
    build: () => {
      const els: Skeleton[] = [title("Cause and effect"), path("arrow", 0, 300, [[900, 0]], { width: 4 }), box("problem", 920, 255, 220, 90, "Problem statement", { bg: RED })];
      const top = ["People", "Process", "Equipment"];
      const bottom = ["Materials", "Environment", "Management"];
      top.forEach((name, i) => {
        const x = 120 + i * 280;
        els.push(box(`top-${i}`, x - 70, 40, 160, 50, name, { bg: BLUE }), path("line", x + 10, 90, [[110, 210]]));
        els.push(text(x + 70, 150, "• cause\n• cause", { fontSize: 16 }));
      });
      bottom.forEach((name, i) => {
        const x = 120 + i * 280;
        els.push(box(`bottom-${i}`, x - 70, 510, 160, 50, name, { bg: BLUE }), path("line", x + 10, 510, [[110, -210]]));
        els.push(text(x + 70, 390, "• cause\n• cause", { fontSize: 16 }));
      });
      return els;
    },
  },
  {
    id: "mindmap",
    label: "Mind map",
    detail: "A central idea with six branches",
    build: () => {
      const els: Skeleton[] = [title("Mind map"), oval("root", 420, 260, 240, 120, "Central idea", { bg: VIOLET, fontSize: 22 })];
      const branches: [string, number, number, string][] = [
        ["Goals", 80, 60, GREEN],
        ["Ideas", 420, 0, YELLOW],
        ["Risks", 780, 60, RED],
        ["People", 80, 480, BLUE],
        ["Tasks", 420, 560, ORANGE],
        ["Questions", 780, 480, GREY],
      ];
      branches.forEach(([name, x, y, bg], i) => {
        els.push(box(`b${i}`, x, y, 220, 70, name, { bg }), arrow("root", `b${i}`, { head: null }));
      });
      return els;
    },
  },
  {
    id: "sequence",
    label: "Sequence diagram",
    detail: "Participants, lifelines and messages",
    build: () => {
      const names = ["User", "Web app", "API", "Database"];
      const els: Skeleton[] = [title("Sequence diagram")];
      names.forEach((n, i) => {
        const x = i * 260;
        els.push(box(`p${i}`, x, 0, 180, 60, n, { bg: i === 0 ? YELLOW : BLUE }), path("line", x + 90, 60, [[0, 520]], { dashed: true, color: "#868e96" }));
      });
      const msgs: [number, number, string, boolean][] = [
        [0, 1, "submit form", false],
        [1, 2, "POST /orders", false],
        [2, 3, "INSERT order", false],
        [3, 2, "order id", true],
        [2, 1, "201 Created", true],
        [1, 0, "confirmation", true],
      ];
      msgs.forEach(([a, b, label, reply], k) => {
        const y = 110 + k * 75;
        const x1 = a * 260 + 90;
        const x2 = b * 260 + 90;
        els.push(path("arrow", x1, y, [[x2 - x1, 0]], { dashed: reply }), text(Math.min(x1, x2) + 30, y - 28, label, { fontSize: 16 }));
      });
      return els;
    },
  },
  {
    id: "architecture",
    label: "Architecture diagram",
    detail: "Clients, gateway, services and data stores",
    build: () => [
      title("System architecture"),
      box("zone", 260, -20, 700, 520, "", { dashed: true, stroke: "#868e96" }),
      text(276, -10, "Cloud", { fontSize: 16, color: "#868e96" }),
      box("web", 0, 60, 180, 70, "Web client", { bg: YELLOW }),
      box("mobile", 0, 260, 180, 70, "Mobile app", { bg: YELLOW }),
      box("gateway", 320, 150, 180, 90, "API gateway", { bg: VIOLET }),
      box("orders", 580, 40, 180, 70, "Orders service", { bg: BLUE }),
      box("users", 580, 160, 180, 70, "Users service", { bg: BLUE }),
      box("notify", 580, 280, 180, 70, "Notifications", { bg: BLUE }),
      box("queue", 580, 400, 180, 60, "Message queue", { bg: ORANGE }),
      oval("db", 820, 60, 120, 90, "Database", { bg: GREEN }),
      oval("cache", 820, 230, 120, 90, "Cache", { bg: GREEN }),
      arrow("web", "gateway", { label: "HTTPS" }),
      arrow("mobile", "gateway", { label: "HTTPS" }),
      arrow("gateway", "orders"),
      arrow("gateway", "users"),
      arrow("orders", "db"),
      arrow("users", "cache"),
      arrow("orders", "queue", { dashed: true }),
      arrow("queue", "notify", { dashed: true }),
    ],
  },
  {
    id: "network",
    label: "Network diagram",
    detail: "Internet, firewall, DMZ and internal network",
    build: () => [
      title("Network"),
      oval("internet", 0, 180, 180, 110, "Internet", { bg: GREY }),
      box("fw", 260, 195, 140, 80, "Firewall", { bg: RED }),
      box("dmz", 470, 0, 300, 170, "", { dashed: true, stroke: "#e03131" }),
      text(486, 10, "DMZ", { fontSize: 16, color: "#e03131" }),
      box("proxy", 530, 60, 180, 70, "Reverse proxy", { bg: ORANGE }),
      box("router", 470, 300, 160, 70, "Core router", { bg: BLUE }),
      box("switch", 700, 300, 160, 70, "Switch", { bg: BLUE }),
      box("lan", 640, 430, 420, 200, "", { dashed: true, stroke: "#1971c2" }),
      text(656, 440, "Internal network 10.0.0.0/24", { fontSize: 16, color: "#1971c2" }),
      box("srv1", 670, 490, 160, 60, "App server", { bg: GREEN }),
      box("srv2", 870, 490, 160, 60, "DB server", { bg: GREEN }),
      box("ws", 770, 565, 160, 50, "Workstations", { bg: YELLOW }),
      arrow("internet", "fw", { head: null }),
      arrow("fw", "proxy", { head: null }),
      arrow("fw", "router", { head: null }),
      arrow("router", "switch", { head: null }),
      arrow("switch", "srv1", { head: null }),
      arrow("switch", "srv2", { head: null }),
      arrow("switch", "ws", { head: null }),
    ],
  },
  {
    id: "uml",
    label: "UML class diagram",
    detail: "Classes with attributes, methods and relations",
    build: () => [
      title("Class diagram"),
      ...table("shape", 280, 0, 240, "«abstract» Shape", ["- id: string", "+ area(): number", "+ move(dx, dy): void"], VIOLET),
      ...table("circle", 60, 280, 240, "Circle", ["- radius: number", "+ area(): number"], BLUE),
      ...table("rect", 500, 280, 240, "Rectangle", ["- width: number", "- height: number", "+ area(): number"], BLUE),
      ...table("canvas", 820, 0, 240, "Canvas", ["- shapes: Shape[]", "+ add(s: Shape): void", "+ render(): void"], GREEN),
      arrow("circle", "shape", { head: "triangle" }),
      arrow("rect", "shape", { head: "triangle" }),
      arrow("canvas", "shape", { tail: "diamond", head: "arrow", label: "0..*" }),
    ],
  },
  {
    id: "erd",
    label: "Entity relationship diagram",
    detail: "Tables with keys and relationships",
    build: () => [
      title("Entity relationships"),
      ...table("customer", 0, 0, 240, "customer", ["PK id", "name", "email"], YELLOW),
      ...table("order", 380, 0, 240, "order", ["PK id", "FK customer_id", "created_at", "status"], YELLOW),
      ...table("item", 380, 300, 240, "order_item", ["PK id", "FK order_id", "FK product_id", "quantity"], YELLOW),
      ...table("product", 760, 300, 240, "product", ["PK id", "name", "price"], YELLOW),
      arrow("customer", "order", { head: null, label: "1 — 0..*" }),
      arrow("order", "item", { head: null, label: "1 — 1..*" }),
      arrow("product", "item", { head: null, label: "1 — 0..*" }),
    ],
  },
  {
    id: "dfd",
    label: "Data flow diagram",
    detail: "External entities, processes, stores and flows",
    build: () => [
      title("Data flow diagram"),
      box("customer", 0, 140, 180, 80, "Customer", { bg: YELLOW, rounded: false }),
      oval("p1", 280, 120, 200, 120, "1.0\nTake order", { bg: BLUE }),
      oval("p2", 600, 120, 200, 120, "2.0\nBill customer", { bg: BLUE }),
      box("d1", 300, 360, 180, 60, "D1  Orders", { bg: GREY, rounded: false }),
      box("bank", 900, 140, 180, 80, "Payment provider", { bg: YELLOW, rounded: false }),
      arrow("customer", "p1", { label: "order details" }),
      arrow("p1", "d1", { label: "new order" }),
      arrow("d1", "p2", { label: "order total" }),
      arrow("p2", "bank", { label: "charge" }),
      arrow("bank", "p2", { label: "receipt", dashed: true }),
    ],
  },
  {
    id: "threat",
    label: "Threat model",
    detail: "A data flow with trust boundaries and STRIDE notes",
    build: () => [
      title("Threat model"),
      box("user", 0, 160, 170, 80, "User\n(browser)", { bg: YELLOW, rounded: false }),
      box("boundary", 250, 20, 640, 420, "", { dashed: true, stroke: "#e03131" }),
      text(266, 30, "Trust boundary: company network", { fontSize: 16, color: "#e03131" }),
      oval("web", 300, 140, 190, 120, "Web server", { bg: BLUE }),
      oval("api", 600, 140, 190, 120, "API", { bg: BLUE }),
      box("db", 610, 330, 170, 60, "Customer DB", { bg: GREY, rounded: false }),
      box("idp", 980, 160, 180, 80, "Identity provider", { bg: YELLOW, rounded: false }),
      arrow("user", "web", { label: "HTTPS" }),
      arrow("web", "api", { label: "JSON" }),
      arrow("api", "db", { label: "SQL" }),
      arrow("api", "idp", { label: "OIDC", dashed: true }),
      box("t1", 0, 480, 260, 110, "S: Spoofed session cookie\n→ HttpOnly, SameSite", { bg: ORANGE, fontSize: 16 }),
      box("t2", 300, 480, 260, 110, "T: Tampered requests\n→ validate input", { bg: ORANGE, fontSize: 16 }),
      box("t3", 600, 480, 260, 110, "I: Data disclosure\n→ encrypt at rest", { bg: ORANGE, fontSize: 16 }),
      box("t4", 900, 480, 260, 110, "D: Request floods\n→ rate limiting", { bg: ORANGE, fontSize: 16 }),
    ],
  },
];
