export type OpenListMediaKind = "video" | "audio";
export type OpenListAuthMode = "password" | "token" | "guest";
export type OpenListStreamMode = "direct" | "proxy";
export type OpenListSortBy = "updated" | "name" | "size";

export interface OpenListProfile {
  username: string;
  role: number;
  basePath: string;
  version?: string;
  mounts: readonly string[];
  verifiedAt: number;
}

export interface OpenListPreferences {
  rootPath: string;
  streamMode: OpenListStreamMode;
  autoSubtitle: boolean;
  rememberDir: boolean;
  lastPath: string;
}

export const DEFAULT_PREFERENCES: OpenListPreferences = {
  rootPath: "/",
  streamMode: "direct",
  autoSubtitle: true,
  rememberDir: true,
  lastPath: "/",
};

export interface OpenListFileItem {
  path: string;
  parentPath: string;
  name: string;
  isDir: boolean;
  isMount: boolean;
  mediaKind: OpenListMediaKind | null;
  size: number;
  modified: number;
  thumb?: string;
  sign?: string;
  provider?: string;
  hasSubtitle?: boolean;
}

export interface OpenListRelatedFile {
  name: string;
  isDir: boolean;
  size: number;
  sign?: string;
}

export interface OpenListFileDetail {
  path: string;
  name: string;
  isDir: boolean;
  size: number;
  modified: number;
  sign?: string;
  thumb?: string;
  rawUrl?: string;
  provider?: string;
  related: readonly OpenListRelatedFile[];
}

export interface OpenListListResult {
  items: readonly OpenListFileItem[];
  total: number;
  page: number;
  hasMore: boolean;
  provider?: string;
  otherFileCount: number;
  subtitleNames?: readonly string[];
}

export type OpenListErrorKind =
  | "offline"
  | "auth"
  | "folder_password"
  | "search_disabled"
  | "storage"
  | "not_found"
  | "api";

export class OpenListApiError extends Error {
  readonly kind: OpenListErrorKind;
  readonly code?: number;
  readonly status?: number;

  constructor(
    message: string,
    kind: OpenListErrorKind,
    options?: { code?: number; status?: number }
  ) {
    super(message);
    this.name = "OpenListApiError";
    this.kind = kind;
    this.code = options?.code;
    this.status = options?.status;
  }
}

export type Fetch = typeof globalThis.fetch;

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+/i.test(trimmed)) return "";
  try {
    const parsed = new URL(trimmed);
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "";
  }
}

export function normalizeDirPath(raw: string): string {
  const segments: string[] = [];
  for (const segment of raw.replace(/\\/g, "/").split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return `/${segments.join("/")}`;
}

export function toGlobalPath(userPath: string, basePath = "/"): string {
  const base = normalizeDirPath(basePath);
  const relative = normalizeDirPath(userPath);
  return base === "/" ? relative : normalizeDirPath(`${base}${relative}`);
}

export function toUserPath(globalPath: string, basePath = "/"): string | null {
  const base = normalizeDirPath(basePath);
  const full = normalizeDirPath(globalPath);
  if (base === "/") return full;
  if (full === base) return "/";
  return full.startsWith(`${base}/`) ? full.slice(base.length) : null;
}

export function connectionKeyOf(serverUrl: string, profile: OpenListProfile): string {
  return JSON.stringify([normalizeServerUrl(serverUrl), profile.username, profile.basePath]);
}

export function joinOpenListPath(parent: string, name: string): string {
  const base = normalizeDirPath(parent);
  const seg = name.replace(/^\/+/, "");
  return base === "/" ? `/${seg}` : `${base}/${seg}`;
}

export function parentOfPath(path: string): string {
  const norm = normalizeDirPath(path);
  if (norm === "/") return "/";
  const idx = norm.lastIndexOf("/");
  return idx <= 0 ? "/" : norm.slice(0, idx);
}

export function baseNameOfPath(path: string): string {
  const norm = normalizeDirPath(path);
  if (norm === "/") return "根目录";
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

export function splitBreadcrumbs(path: string): readonly { path: string; name: string }[] {
  const norm = normalizeDirPath(path);
  const crumbs = [{ path: "/", name: "根目录" }];
  if (norm === "/") return crumbs;
  const segments = norm.slice(1).split("/").filter(Boolean);
  let acc = "";
  for (const seg of segments) {
    acc += `/${seg}`;
    crumbs.push({ path: acc, name: seg });
  }
  return crumbs;
}

export function hostLabelOf(serverUrl: string): string {
  try {
    return new URL(serverUrl).host;
  } catch {
    return serverUrl;
  }
}

export function formatRoleLabel(role: number, authMode: OpenListAuthMode): string {
  if (authMode === "guest" || role === 1) return "游客";
  if (role === 2) return "管理员";
  return "普通用户";
}

export function formatAuthModeLabel(mode: OpenListAuthMode): string {
  if (mode === "token") return "访问令牌";
  if (mode === "guest") return "游客访问";
  return "账号密码";
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const digits = index >= 3 ? 2 : index >= 2 ? 1 : 0;
  return `${value.toFixed(digits)} ${units[index]}`;
}

export function formatDate(timestampMs: number): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return "";
  const d = new Date(timestampMs);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
