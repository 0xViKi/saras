import {
  Braces,
  Database,
  File,
  FileArchive,
  FileCode2,
  FileCog,
  FileImage,
  FileLock2,
  FileTerminal,
  FileText,
  FileType2,
  Folder,
  FolderOpen,
  Hash,
  type LucideIcon,
} from "lucide-react";
import { basename, extname } from "./paths";

interface IconSpec {
  Icon: LucideIcon;
  color: string;
}

// Colours are muted brand-like hints that read on both dark and light themes.
const BY_EXT: Record<string, IconSpec> = {
  rs: { Icon: FileCode2, color: "#e8805b" },
  ts: { Icon: FileCode2, color: "#4f9cf0" },
  tsx: { Icon: FileCode2, color: "#4f9cf0" },
  mts: { Icon: FileCode2, color: "#4f9cf0" },
  js: { Icon: FileCode2, color: "#e2c23c" },
  jsx: { Icon: FileCode2, color: "#e2c23c" },
  mjs: { Icon: FileCode2, color: "#e2c23c" },
  cjs: { Icon: FileCode2, color: "#e2c23c" },
  py: { Icon: FileCode2, color: "#5a9fd4" },
  go: { Icon: FileCode2, color: "#3fbcd6" },
  java: { Icon: FileCode2, color: "#e07b53" },
  kt: { Icon: FileCode2, color: "#a97bff" },
  c: { Icon: FileCode2, color: "#7b9ad0" },
  h: { Icon: FileCode2, color: "#a98bd6" },
  cpp: { Icon: FileCode2, color: "#6f8fd6" },
  cc: { Icon: FileCode2, color: "#6f8fd6" },
  hpp: { Icon: FileCode2, color: "#a98bd6" },
  cs: { Icon: FileCode2, color: "#7fbf5f" },
  php: { Icon: FileCode2, color: "#8c93d6" },
  rb: { Icon: FileCode2, color: "#e0525b" },
  swift: { Icon: FileCode2, color: "#f0754a" },
  html: { Icon: FileCode2, color: "#e8734a" },
  htm: { Icon: FileCode2, color: "#e8734a" },
  xml: { Icon: FileCode2, color: "#e8a04a" },
  vue: { Icon: FileCode2, color: "#4fc08d" },
  svelte: { Icon: FileCode2, color: "#ff5e3a" },
  css: { Icon: Hash, color: "#5a9ee8" },
  scss: { Icon: Hash, color: "#d46a9b" },
  less: { Icon: Hash, color: "#5a7ec0" },
  json: { Icon: Braces, color: "#d6b44a" },
  jsonc: { Icon: Braces, color: "#d6b44a" },
  yaml: { Icon: FileCog, color: "#d0607a" },
  yml: { Icon: FileCog, color: "#d0607a" },
  toml: { Icon: FileCog, color: "#9c8ad6" },
  ini: { Icon: FileCog, color: "#8a94a6" },
  env: { Icon: FileCog, color: "#c9b54a" },
  md: { Icon: FileText, color: "#6fa8dc" },
  mdx: { Icon: FileText, color: "#6fa8dc" },
  txt: { Icon: FileText, color: "#8a94a6" },
  log: { Icon: FileText, color: "#8a94a6" },
  sh: { Icon: FileTerminal, color: "#7fbf5f" },
  bash: { Icon: FileTerminal, color: "#7fbf5f" },
  zsh: { Icon: FileTerminal, color: "#7fbf5f" },
  fish: { Icon: FileTerminal, color: "#7fbf5f" },
  ps1: { Icon: FileTerminal, color: "#4f8fd6" },
  bat: { Icon: FileTerminal, color: "#c0c45a" },
  cmd: { Icon: FileTerminal, color: "#c0c45a" },
  sql: { Icon: Database, color: "#d6a24a" },
  db: { Icon: Database, color: "#8a94a6" },
  sqlite: { Icon: Database, color: "#8a94a6" },
  png: { Icon: FileImage, color: "#b07fd6" },
  jpg: { Icon: FileImage, color: "#b07fd6" },
  jpeg: { Icon: FileImage, color: "#b07fd6" },
  gif: { Icon: FileImage, color: "#b07fd6" },
  svg: { Icon: FileImage, color: "#e0a04a" },
  webp: { Icon: FileImage, color: "#b07fd6" },
  ico: { Icon: FileImage, color: "#b07fd6" },
  zip: { Icon: FileArchive, color: "#c49a5a" },
  gz: { Icon: FileArchive, color: "#c49a5a" },
  tar: { Icon: FileArchive, color: "#c49a5a" },
  ttf: { Icon: FileType2, color: "#8a94a6" },
  woff: { Icon: FileType2, color: "#8a94a6" },
  woff2: { Icon: FileType2, color: "#8a94a6" },
  lock: { Icon: FileLock2, color: "#8a94a6" },
};

const BY_NAME: Record<string, IconSpec> = {
  dockerfile: { Icon: FileCog, color: "#3f9fe0" },
  makefile: { Icon: FileTerminal, color: "#c0c45a" },
  "cargo.lock": { Icon: FileLock2, color: "#8a94a6" },
  ".gitignore": { Icon: FileCog, color: "#e0644a" },
  ".gitattributes": { Icon: FileCog, color: "#e0644a" },
  license: { Icon: FileText, color: "#d6b44a" },
};

const DEFAULT: IconSpec = { Icon: File, color: "var(--ui-text-faint)" };

export function fileIconSpec(path: string): IconSpec {
  const name = basename(path).toLowerCase();
  return BY_NAME[name] ?? BY_EXT[extname(name)] ?? DEFAULT;
}

export function FileIcon({ path, size = 15 }: { path: string; size?: number }) {
  const { Icon, color } = fileIconSpec(path);
  return <Icon size={size} strokeWidth={1.75} color={color} aria-hidden />;
}

export function FolderIcon({ open, size = 15 }: { open: boolean; size?: number }) {
  const Icon = open ? FolderOpen : Folder;
  return <Icon size={size} strokeWidth={1.75} color="var(--ui-accent)" fill="color-mix(in srgb, var(--ui-accent) 18%, transparent)" aria-hidden />;
}
