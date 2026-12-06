import { extLower, isSubtitleFileName, pickMatchingSubtitle } from "./subtitles";
import {
  joinOpenListPath,
  normalizeDirPath,
  normalizeServerUrl,
  toGlobalPath,
  toUserPath,
  OpenListApiError,
  type Fetch,
  type OpenListFileDetail,
  type OpenListFileItem,
  type OpenListListResult,
  type OpenListMediaKind,
  type OpenListProfile,
  type OpenListRelatedFile,
  type OpenListSortBy,
  type OpenListStreamMode,
} from "./types";

const VIDEO_EXTS = new Set([
  "mp4",
  "mkv",
  "mov",
  "webm",
  "m4v",
  "avi",
  "flv",
  "ts",
  "wmv",
  "mpg",
  "mpeg",
  "rmvb",
  "m3u8",
]);

const AUDIO_EXTS = new Set([
  "mp3",
  "m4a",
  "wav",
  "flac",
  "ogg",
  "opus",
  "aac",
  "wma",
  "ape",
  "alac",
  "aiff",
]);

const MIME_BY_EXT: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  flac: "audio/flac",
  ogg: "audio/ogg",
  opus: "audio/opus",
};

const DEFAULT_EXPIRY_MS = 15 * 60 * 1000;

export function detectMediaKind(name: string, openListType?: number): OpenListMediaKind | null {
  const ext = extLower(name);
  if (VIDEO_EXTS.has(ext)) return "video";
  if (AUDIO_EXTS.has(ext)) return "audio";
  // OpenList/AList 文件类型枚举：2=VIDEO, 3=AUDIO
  if (openListType === 2) return "video";
  if (openListType === 3) return "audio";
  return null;
}

export function inferMimeType(name: string): string | undefined {
  return MIME_BY_EXT[extLower(name)];
}

export function encodeOpenListPath(filePath: string): string {
  const norm = normalizeDirPath(filePath);
  if (norm === "/") return "/";
  return `/${norm
    .slice(1)
    .split("/")
    .map(segment => encodeURIComponent(segment))
    .join("/")}`;
}

export function buildOpenListRouteUrl(
  serverUrl: string,
  route: "d" | "p",
  filePath: string,
  sign?: string,
  basePath = "/"
): string {
  const base = normalizeServerUrl(serverUrl);
  const encoded = encodeOpenListPath(toGlobalPath(filePath, basePath));
  const query = sign ? `?sign=${encodeURIComponent(sign)}` : "";
  return `${base}/${route}${encoded}${query}`;
}

export function buildOpenListPageUrl(serverUrl: string, filePath: string): string {
  return `${normalizeServerUrl(serverUrl)}${encodeOpenListPath(filePath)}`;
}

/** 识别并解析属于当前 OpenList 实例的网页链接、/d/ 直链或 /p/ 代理链接为虚拟路径。 */
export function parseOpenListLink(
  rawUrl: string,
  configuredServerUrl: string,
  basePath = "/"
): string | null {
  const base = normalizeServerUrl(configuredServerUrl);
  if (!base) return null;
  let target: URL;
  let server: URL;
  try {
    target = new URL(rawUrl.trim());
    server = new URL(base);
  } catch {
    return null;
  }
  if (target.origin !== server.origin) return null;
  const serverPrefix = server.pathname.replace(/\/+$/, "");
  if (
    serverPrefix &&
    target.pathname !== serverPrefix &&
    !target.pathname.startsWith(`${serverPrefix}/`)
  ) {
    return null;
  }

  let rel = serverPrefix ? target.pathname.slice(serverPrefix.length) : target.pathname;
  const isDownload = rel.startsWith("/d/") || rel.startsWith("/p/");
  if (isDownload) {
    rel = rel.slice(2);
  }
  if (!rel || rel === "/") return null;

  try {
    const decoded = rel
      .split("/")
      .map(seg => {
        const value = decodeURIComponent(seg);
        if (/[\/\\]/.test(value)) throw new Error("Invalid path segment");
        return value;
      })
      .join("/");
    return isDownload ? toUserPath(decoded, basePath) : normalizeDirPath(decoded);
  } catch {
    return null;
  }
}

export function extractUrlExpiresAt(url: string, now = Date.now()): number {
  try {
    const parsed = new URL(url);
    const raw =
      parsed.searchParams.get("Expires") ??
      parsed.searchParams.get("expires") ??
      parsed.searchParams.get("exp");
    if (raw && /^\d{10,13}$/.test(raw)) {
      const num = Number(raw);
      const ms = raw.length === 10 ? num * 1000 : num;
      return ms;
    }
    const signExpiry = parsed.searchParams.get("sign")?.match(/:(\d+)$/)?.[1];
    if (signExpiry && Number(signExpiry) > 0) return Number(signExpiry) * 1000;
  } catch {
    // 非标准直链回退默认续期时间
  }
  return now + DEFAULT_EXPIRY_MS;
}

function parseTimestamp(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value === "string" && value) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

interface RequestOptions {
  method?: "GET" | "POST";
  token?: string;
  body?: unknown;
  signal?: AbortSignal;
  context?: "list" | "search" | "get" | "auth" | "meta";
}

async function openListRequest<T>(
  fetcher: Fetch,
  serverUrl: string,
  endpoint: string,
  options: RequestOptions = {}
): Promise<T> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) {
    throw new OpenListApiError("OpenList 服务地址无效，请检查设置", "offline");
  }
  const headers: Record<string, string> = {
    Accept: "application/json, text/plain, */*",
  };
  if (options.token) {
    // OpenList/AList 鉴权头直接传原始令牌，不加 Bearer 前缀
    headers.Authorization = options.token;
  }
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json;charset=UTF-8";
  }

  let response: Response;
  try {
    response = await fetcher(`${base}${endpoint}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new OpenListApiError(
      `无法连接到 OpenList 服务（${base}），请确认服务已启动且地址可达`,
      "offline"
    );
  }

  if (response.status === 401) {
    await response.body?.cancel();
    throw new OpenListApiError("OpenList 认证已失效，请重新登录或更新令牌", "auth", {
      status: 401,
    });
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new OpenListApiError(
      `OpenList 服务返回异常（HTTP ${response.status}）`,
      response.status >= 500 && options.context === "list" ? "storage" : "api",
      { status: response.status }
    );
  }

  let payload: { code?: number; message?: string; data?: T };
  try {
    payload = (await response.json()) as { code?: number; message?: string; data?: T };
  } catch {
    throw new OpenListApiError("目标地址未返回有效的 OpenList 接口数据，请检查服务地址", "offline");
  }

  const code = typeof payload.code === "number" ? payload.code : 200;
  const message = typeof payload.message === "string" ? payload.message : "";
  if (code === 200) return payload.data as T;

  const lower = message.toLowerCase();
  if (
    code === 401 ||
    /token.*expired|invalid token|unauthorized|signature is invalid/.test(lower)
  ) {
    throw new OpenListApiError(message || "OpenList 认证已失效，请重新登录或更新令牌", "auth", {
      code,
    });
  }
  if (
    code === 403 &&
    /password.*(incorrect|wrong|required)|incorrect.*password|密码.*(错误|不正确|需要)/.test(lower)
  ) {
    throw new OpenListApiError(
      /incorrect|wrong|错误/.test(lower)
        ? "目录访问密码不正确，请核对后重试"
        : "该目录需要输入访问密码",
      "folder_password",
      { code }
    );
  }
  if (code === 403) {
    throw new OpenListApiError(message || "当前账号无权访问此内容", "api", { code });
  }
  if (
    options.context === "search" &&
    /\bsearch(?: index)? (?:is )?(?:not (?:enabled|available|support(?:ed)?)|disabled)\b/.test(
      lower
    )
  ) {
    throw new OpenListApiError("当前 OpenList 服务未开启索引搜索", "search_disabled", { code });
  }
  if (code === 404 || /object not found|not found|no such/.test(lower)) {
    throw new OpenListApiError("文件或目录不存在，可能已被移动或删除", "not_found", { code });
  }
  if (code >= 500 && (options.context === "list" || options.context === "get")) {
    throw new OpenListApiError(
      message || "底层挂载存储暂时无法读取，请在 OpenList 后台检查该存储状态或刷新缓存",
      "storage",
      { code }
    );
  }
  throw new OpenListApiError(message || `OpenList 请求失败（${code}）`, "api", { code });
}

/* ==================== 认证与服务信息 ==================== */

export async function loginWithPassword(
  fetcher: Fetch,
  serverUrl: string,
  credentials: { username: string; password: string; otpCode?: string },
  signal?: AbortSignal
): Promise<string> {
  const passwordBytes = new TextEncoder().encode(
    `${credentials.password}-https://github.com/alist-org/alist`
  );
  const digest = await crypto.subtle.digest("SHA-256", passwordBytes);
  const passwordHash = Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  signal?.throwIfAborted();
  const data = await openListRequest<{ token?: string }>(
    fetcher,
    serverUrl,
    "/api/auth/login/hash",
    {
      method: "POST",
      body: {
        username: credentials.username,
        password: passwordHash,
        ...(credentials.otpCode?.trim() ? { otp_code: credentials.otpCode.trim() } : {}),
      },
      signal,
      context: "auth",
    }
  );
  if (!data?.token) {
    throw new OpenListApiError("登录成功但未返回有效会话令牌", "auth");
  }
  return data.token;
}

export async function fetchServerProfile(
  fetcher: Fetch,
  serverUrl: string,
  token: string,
  signal?: AbortSignal
): Promise<OpenListProfile> {
  const me = await openListRequest<{
    username?: string;
    role?: number;
    base_path?: string;
  }>(fetcher, serverUrl, "/api/me", {
    method: "GET",
    token,
    signal,
    context: "auth",
  });

  let version: string | undefined;
  try {
    const pub = await openListRequest<{ version?: string }>(
      fetcher,
      serverUrl,
      "/api/public/settings",
      { method: "GET", token, signal, context: "meta" }
    );
    if (typeof pub?.version === "string" && pub.version) version = pub.version;
  } catch {
    // 公开版本信息缺失不影响连接
  }

  let mounts: string[] = [];
  try {
    const rootList = await openListRequest<{
      content?: Array<{ name?: string; is_dir?: boolean }>;
    }>(fetcher, serverUrl, "/api/fs/list", {
      method: "POST",
      token,
      body: { path: "/", password: "", page: 1, per_page: 50, refresh: false },
      signal,
      context: "meta",
    });
    mounts = (rootList?.content ?? [])
      .filter(entry => entry.is_dir && typeof entry.name === "string" && entry.name)
      .map(entry => entry.name as string);
  } catch {
    // 根目录受密码保护或空挂载时允许为空列表
  }

  signal?.throwIfAborted();
  return {
    username: me?.username || "guest",
    role: typeof me?.role === "number" ? me.role : token ? 0 : 1,
    basePath: normalizeDirPath(me?.base_path || "/"),
    ...(version ? { version } : {}),
    mounts,
    verifiedAt: Date.now(),
  };
}

/* ==================== 目录浏览、搜索与详情 ==================== */

export function sortOpenListItems(
  items: readonly OpenListFileItem[],
  sortBy: OpenListSortBy
): OpenListFileItem[] {
  const dirs = items.filter(i => i.isDir);
  const files = items.filter(i => !i.isDir);
  const cmp = (a: OpenListFileItem, b: OpenListFileItem) => {
    if (sortBy === "name") return a.name.localeCompare(b.name, "zh-CN");
    if (sortBy === "size") return b.size - a.size;
    return b.modified - a.modified;
  };
  dirs.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  files.sort(cmp);
  return [...dirs, ...files];
}

export async function listDirectory(
  fetcher: Fetch,
  serverUrl: string,
  token: string,
  params: {
    path: string;
    password?: string;
    page?: number;
    perPage?: number;
    refresh?: boolean;
    mediaType: OpenListMediaKind;
  },
  signal?: AbortSignal
): Promise<OpenListListResult> {
  const normPath = normalizeDirPath(params.path);
  const page = params.page ?? 1;
  const perPage = params.perPage ?? 50;
  const data = await openListRequest<{
    content?: Array<Record<string, unknown>> | null;
    total?: number;
    provider?: string;
  }>(fetcher, serverUrl, "/api/fs/list", {
    method: "POST",
    token,
    body: {
      path: normPath,
      password: params.password ?? "",
      page,
      per_page: perPage,
      refresh: Boolean(params.refresh),
    },
    signal,
    context: "list",
  });

  const rawList = Array.isArray(data?.content) ? data.content : [];
  const total = typeof data?.total === "number" ? data.total : rawList.length;
  const provider = typeof data?.provider === "string" && data.provider ? data.provider : undefined;

  const subtitleNames = rawList
    .filter(
      entry => !entry.is_dir && typeof entry.name === "string" && isSubtitleFileName(entry.name)
    )
    .map(entry => entry.name as string);

  const normalized: OpenListFileItem[] = rawList.map(entry => {
    const name = String(entry.name ?? "");
    const isDir = Boolean(entry.is_dir);
    const typeNum = typeof entry.type === "number" ? entry.type : undefined;
    const mediaKind = isDir ? null : detectMediaKind(name, typeNum);
    const hasSubtitle =
      mediaKind === "video" && subtitleNames.length > 0
        ? Boolean(pickMatchingSubtitle(name, subtitleNames))
        : false;
    return {
      path: joinOpenListPath(normPath, name),
      parentPath: normPath,
      name,
      isDir,
      isMount: isDir && normPath === "/",
      mediaKind,
      size: typeof entry.size === "number" ? entry.size : 0,
      modified: parseTimestamp(entry.modified),
      ...(typeof entry.thumb === "string" && entry.thumb ? { thumb: entry.thumb } : {}),
      ...(typeof entry.sign === "string" && entry.sign ? { sign: entry.sign } : {}),
      ...(provider ? { provider } : {}),
      ...(hasSubtitle ? { hasSubtitle: true } : {}),
    };
  });

  const visible = normalized.filter(item => item.isDir || item.mediaKind === params.mediaType);
  const otherFileCount = normalized.filter(
    item => !item.isDir && item.mediaKind !== params.mediaType
  ).length;

  return {
    items: visible,
    total,
    page,
    hasMore: page * perPage < total,
    ...(provider ? { provider } : {}),
    otherFileCount,
    subtitleNames,
  };
}

export async function searchDirectory(
  fetcher: Fetch,
  serverUrl: string,
  token: string,
  params: {
    parent: string;
    keywords: string;
    password?: string;
    page?: number;
    perPage?: number;
    mediaType: OpenListMediaKind;
    basePath?: string;
  },
  signal?: AbortSignal
): Promise<OpenListListResult> {
  const page = params.page ?? 1;
  const perPage = params.perPage ?? 50;
  const data = await openListRequest<{
    content?: Array<Record<string, unknown>> | null;
    total?: number;
  }>(fetcher, serverUrl, "/api/fs/search", {
    method: "POST",
    token,
    body: {
      parent: normalizeDirPath(params.parent),
      keywords: params.keywords,
      scope: 2, // 仅文件
      page,
      per_page: perPage,
      password: params.password ?? "",
    },
    signal,
    context: "search",
  });

  const rawList = Array.isArray(data?.content) ? data.content : [];
  const total = typeof data?.total === "number" ? data.total : rawList.length;
  const items: OpenListFileItem[] = [];
  for (const entry of rawList) {
    if (entry.is_dir) continue;
    const name = String(entry.name ?? "");
    const typeNum = typeof entry.type === "number" ? entry.type : undefined;
    const mediaKind = detectMediaKind(name, typeNum);
    if (mediaKind !== params.mediaType) continue;
    const parentPath = toUserPath(String(entry.parent ?? "/"), params.basePath);
    if (parentPath === null) continue;
    items.push({
      path: joinOpenListPath(parentPath, name),
      parentPath,
      name,
      isDir: false,
      isMount: false,
      mediaKind,
      size: typeof entry.size === "number" ? entry.size : 0,
      modified: parseTimestamp(entry.modified),
    });
  }

  return {
    items,
    total,
    page,
    hasMore: page * perPage < total,
    otherFileCount: 0,
  };
}

export async function getFileDetail(
  fetcher: Fetch,
  serverUrl: string,
  token: string,
  params: { path: string; password?: string },
  signal?: AbortSignal
): Promise<OpenListFileDetail> {
  const normPath = normalizeDirPath(params.path);
  const data = await openListRequest<Record<string, unknown>>(fetcher, serverUrl, "/api/fs/get", {
    method: "POST",
    token,
    body: { path: normPath, password: params.password ?? "" },
    signal,
    context: "get",
  });

  const rawRelated = Array.isArray(data?.related)
    ? (data.related as Array<Record<string, unknown>>)
    : [];
  const related: OpenListRelatedFile[] = rawRelated.map(entry => ({
    name: String(entry.name ?? ""),
    isDir: Boolean(entry.is_dir),
    size: typeof entry.size === "number" ? entry.size : 0,
    ...(typeof entry.sign === "string" && entry.sign ? { sign: entry.sign } : {}),
  }));

  return {
    path: normPath,
    name: String(data?.name ?? ""),
    isDir: Boolean(data?.is_dir),
    size: typeof data?.size === "number" ? data.size : 0,
    modified: parseTimestamp(data?.modified),
    ...(typeof data?.sign === "string" && data.sign ? { sign: data.sign } : {}),
    ...(typeof data?.thumb === "string" && data.thumb ? { thumb: data.thumb } : {}),
    ...(typeof data?.raw_url === "string" && data.raw_url ? { rawUrl: data.raw_url } : {}),
    ...(typeof data?.provider === "string" && data.provider ? { provider: data.provider } : {}),
    related,
  };
}

export function resolvePlaybackTarget(
  serverUrl: string,
  detail: OpenListFileDetail,
  streamMode: OpenListStreamMode,
  basePath = "/"
): {
  kind: "hls" | "stream";
  url: string;
  mimeType?: string;
  expiresAt: number;
} {
  const directValid = Boolean(detail.rawUrl && /^https?:\/\//i.test(detail.rawUrl));
  let url: string;

  if (streamMode === "proxy" || !directValid) {
    url = buildOpenListRouteUrl(
      serverUrl,
      streamMode === "proxy" ? "p" : "d",
      detail.path,
      detail.sign,
      basePath
    );
  } else {
    url = detail.rawUrl as string;
  }

  const isHls = /\.m3u8(\?|$)/i.test(url) || extLower(detail.name) === "m3u8";
  const mimeType = isHls ? undefined : inferMimeType(detail.name);
  return {
    kind: isHls ? "hls" : "stream",
    url,
    ...(mimeType ? { mimeType } : {}),
    expiresAt: extractUrlExpiresAt(url),
  };
}

export async function fetchSubtitleText(
  fetcher: Fetch,
  url: string,
  signal?: AbortSignal
): Promise<string | null> {
  const response = await fetcher(url, { signal });
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const charset = response.headers.get("content-type")?.match(/charset=["']?([^\s;"']+)/i)?.[1];
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : charset;
  if (encoding) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
      // 未知或错误的 charset 声明继续按实际字节解码
    }
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("gb18030").decode(bytes);
  }
}
