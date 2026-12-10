import { observePluginStorage } from "@tau/plugins/storage-observer";
import { useEffect, useSyncExternalStore } from "react";
import type { JsonValue, PluginContext } from "@tau/plugins";
import { fetchServerProfile, loginWithPassword } from "./api";
import {
  DEFAULT_PREFERENCES,
  connectionKeyOf,
  normalizeDirPath,
  normalizeServerUrl,
  OpenListApiError,
  type OpenListAuthMode,
  type OpenListPreferences,
  type OpenListProfile,
  type OpenListStreamMode,
} from "./types";

const SECRET_BUNDLE_KEY = "openlist.secrets";
const STORAGE_STATE_KEY = "openlist.state";

export type OpenListConnStatus = "unconfigured" | "connected" | "auth-expired";

export interface OpenListStoreSnapshot {
  hydrated: boolean;
  connectionId: string;
  connectionKey: string;
  connStatus: OpenListConnStatus;
  serverUrl: string;
  authMode: OpenListAuthMode;
  token: string;
  profile: OpenListProfile | null;
  prefs: OpenListPreferences;
}

interface SecretBundle extends Record<string, unknown> {
  committed?: boolean;
  authMode?: OpenListAuthMode;
  profile?: OpenListProfile | null;
  authExpired?: boolean;
  connectionId: string;
  connectionKey: string;
  serverUrl: string;
  token: string;
  folderPasswords: Record<string, string>;
}

interface PersistedState {
  connectionId: string;
  serverUrl: string;
  authMode: OpenListAuthMode;
  profile: OpenListProfile | null;
  prefs: OpenListPreferences;
  authExpired?: boolean;
}

function readAuthMode(value: unknown): OpenListAuthMode {
  if (value === "token" || value === "guest") return value;
  return "password";
}

function readStreamMode(value: unknown): OpenListStreamMode {
  return value === "proxy" ? "proxy" : "direct";
}

function parseSecretBundle(raw: string | undefined): SecretBundle | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.connectionId !== "string" ||
      !parsed.connectionId ||
      typeof parsed.connectionKey !== "string" ||
      !parsed.connectionKey ||
      typeof parsed.serverUrl !== "string"
    )
      return null;
    const token = typeof parsed.token === "string" ? parsed.token.trim() : "";
    const rawMap =
      parsed.folderPasswords &&
      typeof parsed.folderPasswords === "object" &&
      !Array.isArray(parsed.folderPasswords)
        ? (parsed.folderPasswords as Record<string, unknown>)
        : {};
    const folderPasswords: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawMap)) {
      if (typeof v === "string" && v) folderPasswords[normalizeDirPath(k)] = v;
    }
    return {
      ...parsed,
      connectionId: parsed.connectionId,
      connectionKey: parsed.connectionKey,
      serverUrl: normalizeServerUrl(parsed.serverUrl),
      token,
      folderPasswords,
      ...(typeof parsed.committed === "boolean" ? { committed: parsed.committed } : {}),
      ...(typeof parsed.authMode === "string"
        ? {
            authMode: readAuthMode(parsed.authMode),
            profile: parsePersistedState(parsed as JsonValue).profile,
            authExpired: Boolean(parsed.authExpired),
          }
        : {}),
    };
  } catch {
    return null;
  }
}

function parsePersistedState(raw: JsonValue | undefined): PersistedState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      connectionId: "",
      serverUrl: "",
      authMode: "password",
      profile: null,
      prefs: { ...DEFAULT_PREFERENCES },
      authExpired: false,
    };
  }
  const rec = raw as Record<string, unknown>;
  const rawPrefs =
    rec.prefs && typeof rec.prefs === "object" && !Array.isArray(rec.prefs)
      ? (rec.prefs as Record<string, unknown>)
      : {};
  const rawProfile =
    rec.profile && typeof rec.profile === "object" && !Array.isArray(rec.profile)
      ? (rec.profile as Record<string, unknown>)
      : null;

  const profile: OpenListProfile | null =
    rawProfile && typeof rawProfile.username === "string"
      ? {
          username: rawProfile.username,
          role: typeof rawProfile.role === "number" ? rawProfile.role : 0,
          basePath: normalizeDirPath(
            typeof rawProfile.basePath === "string" ? rawProfile.basePath : "/"
          ),
          ...(typeof rawProfile.version === "string" && rawProfile.version
            ? { version: rawProfile.version }
            : {}),
          mounts: Array.isArray(rawProfile.mounts)
            ? rawProfile.mounts.filter((m): m is string => typeof m === "string" && Boolean(m))
            : [],
          verifiedAt: typeof rawProfile.verifiedAt === "number" ? rawProfile.verifiedAt : 0,
        }
      : null;

  const prefs: OpenListPreferences = {
    rootPath: normalizeDirPath(
      typeof rawPrefs.rootPath === "string" ? rawPrefs.rootPath : DEFAULT_PREFERENCES.rootPath
    ),
    streamMode: readStreamMode(rawPrefs.streamMode),
    autoSubtitle:
      typeof rawPrefs.autoSubtitle === "boolean"
        ? rawPrefs.autoSubtitle
        : DEFAULT_PREFERENCES.autoSubtitle,
    rememberDir:
      typeof rawPrefs.rememberDir === "boolean"
        ? rawPrefs.rememberDir
        : DEFAULT_PREFERENCES.rememberDir,
    lastPath: normalizeDirPath(
      typeof rawPrefs.lastPath === "string" ? rawPrefs.lastPath : DEFAULT_PREFERENCES.lastPath
    ),
  };

  return {
    connectionId: typeof rec.connectionId === "string" ? rec.connectionId : "",
    serverUrl: typeof rec.serverUrl === "string" ? normalizeServerUrl(rec.serverUrl) : "",
    authMode: readAuthMode(rec.authMode),
    profile,
    prefs,
    authExpired: Boolean(rec.authExpired),
  };
}

export class OpenListStore {
  private snapshot: OpenListStoreSnapshot = {
    hydrated: false,
    connectionId: "",
    connectionKey: "",
    connStatus: "unconfigured",
    serverUrl: "",
    authMode: "password",
    token: "",
    profile: null,
    prefs: { ...DEFAULT_PREFERENCES },
  };
  private secretExtras: Record<string, unknown> = {};
  private folderPasswords: Record<string, string> = {};
  private readonly listeners = new Set<() => void>();
  private hydratePromise: Promise<OpenListStoreSnapshot> | null = null;
  private writeQueue: Promise<void> = Promise.resolve();
  private generation = 0;

  constructor(private readonly context: PluginContext) {}

  getSnapshot = (): OpenListStoreSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(next: OpenListStoreSnapshot) {
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }

  async ensureHydrated(): Promise<OpenListStoreSnapshot> {
    if (this.snapshot.hydrated) return this.snapshot;
    if (!this.hydratePromise) {
      this.hydratePromise = (async () => {
        const [rawSecret, rawState] = await Promise.all([
          this.context.secrets.get(SECRET_BUNDLE_KEY),
          this.context.storage.get(STORAGE_STATE_KEY),
        ]);
        const secret = parseSecretBundle(rawSecret);
        this.secretExtras = secret ?? {};
        const shared = parsePersistedState(rawState);
        const persisted = secret?.authMode
          ? {
              ...shared,
              connectionId: secret.connectionId,
              serverUrl: secret.serverUrl,
              authMode: secret.authMode,
              profile: secret.profile ?? null,
              authExpired: secret.authExpired,
            }
          : shared;
        const connectionKey = persisted.profile
          ? connectionKeyOf(persisted.serverUrl, persisted.profile)
          : "";
        const bound = Boolean(
          secret &&
          secret.committed !== false &&
          persisted.connectionId &&
          secret.connectionId === persisted.connectionId &&
          secret.serverUrl === persisted.serverUrl &&
          secret.connectionKey === connectionKey
        );
        this.folderPasswords = bound && secret ? secret.folderPasswords : {};
        const hasConnection = bound && (persisted.authMode === "guest" || Boolean(secret?.token));
        const connStatus: OpenListConnStatus = !persisted.serverUrl
          ? "unconfigured"
          : !hasConnection || persisted.authExpired
            ? "auth-expired"
            : "connected";

        const next: OpenListStoreSnapshot = {
          hydrated: true,
          connectionId: bound ? persisted.connectionId : "",
          connectionKey,
          connStatus,
          serverUrl: persisted.serverUrl,
          authMode: persisted.authMode,
          token: bound && secret ? secret.token : "",
          profile: persisted.profile,
          prefs: persisted.prefs,
        };
        if (bound && secret && !secret.authMode)
          await this.persistSecrets(next, this.folderPasswords);
        this.emit(next);
        this.observePreferences();
        return next;
      })().finally(() => {
        this.hydratePromise = null;
      });
    }
    return this.hydratePromise;
  }

  private observePreferences() {
    this.context.register(
      observePluginStorage(this.context, [STORAGE_STATE_KEY], () =>
        this.mutate(async () => {
          this.context.signal.throwIfAborted();
          const shared = parsePersistedState(await this.context.storage.get(STORAGE_STATE_KEY));
          this.context.signal.throwIfAborted();
          // 远端偏好不能替换本机令牌、连接身份或认证状态。
          this.emit({ ...this.snapshot, prefs: shared.prefs });
        })
      )
    );
  }

  private async persistSecrets(
    snapshot: OpenListStoreSnapshot,
    folderPasswords: Record<string, string>,
    committed = true
  ) {
    const { connectionId, connectionKey, serverUrl, token } = snapshot;
    const bundle: SecretBundle = {
      ...this.secretExtras,
      connectionId,
      connectionKey,
      serverUrl,
      token,
      folderPasswords,
      committed,
      authMode: snapshot.authMode,
      profile: snapshot.profile,
      authExpired: snapshot.connStatus === "auth-expired",
    };
    await this.context.secrets.set(SECRET_BUNDLE_KEY, JSON.stringify(bundle));
    this.secretExtras = bundle;
  }

  private async persistState(snapshot: OpenListStoreSnapshot) {
    const raw = await this.context.storage.get(STORAGE_STATE_KEY);
    const previous = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const { authExpired: _legacyExpiry, ...retained } = previous;
    const payload: JsonValue = {
      ...retained,
      connectionId: snapshot.connectionId,
      serverUrl: snapshot.serverUrl,
      authMode: snapshot.authMode,
      profile: snapshot.profile
        ? { ...snapshot.profile, mounts: [...snapshot.profile.mounts] }
        : null,
      prefs: {
        ...(previous.prefs && typeof previous.prefs === "object" && !Array.isArray(previous.prefs)
          ? previous.prefs
          : {}),
        ...snapshot.prefs,
      },
    };
    await this.context.storage.set(STORAGE_STATE_KEY, payload);
  }

  private mutate<T>(run: () => Promise<T>): Promise<T> {
    const task = this.writeQueue.then(run);
    this.writeQueue = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  }

  private assertOperation(generation: number, signal?: AbortSignal) {
    this.context.signal.throwIfAborted();
    signal?.throwIfAborted();
    if (generation !== this.generation)
      throw new DOMException("OpenList 连接已变更，请重试", "AbortError");
  }

  assertConnection(connectionId: string) {
    this.context.signal.throwIfAborted();
    if (!connectionId || connectionId !== this.snapshot.connectionId) {
      throw new DOMException("OpenList 连接已变更，请重新连接后重试", "AbortError");
    }
  }

  private commitConnection(
    serverUrl: string,
    authMode: OpenListAuthMode,
    token: string,
    profile: OpenListProfile,
    generation: number,
    signal?: AbortSignal
  ): Promise<OpenListProfile> {
    return this.mutate(async () => {
      this.assertOperation(generation, signal);
      const previous = this.snapshot;
      const previousPasswords = this.folderPasswords;
      const connectionKey = connectionKeyOf(serverUrl, profile);
      const sameConnection = connectionKey === previous.connectionKey;
      const folderPasswords = sameConnection ? previousPasswords : {};
      const next: OpenListStoreSnapshot = {
        hydrated: true,
        connectionId: crypto.randomUUID(),
        connectionKey,
        connStatus: "connected",
        serverUrl,
        authMode,
        token,
        profile,
        prefs: sameConnection
          ? previous.prefs
          : { ...previous.prefs, rootPath: "/", lastPath: "/" },
      };
      try {
        await this.persistSecrets(next, folderPasswords, false);
        this.assertOperation(generation, signal);
        await this.persistState(next);
        this.assertOperation(generation, signal);
        await this.persistSecrets(next, folderPasswords);
        this.assertOperation(generation, signal);
      } catch (error) {
        try {
          if (previous.connectionId) await this.persistSecrets(previous, previousPasswords);
          else await this.context.secrets.delete(SECRET_BUNDLE_KEY);
        } catch {
          console.warn("OpenList 凭据写入回滚失败，请重新连接服务");
        }
        throw error;
      }
      this.folderPasswords = folderPasswords;
      this.emit(next);
      return profile;
    });
  }

  /** 查找某路径或其祖先加密目录已记住的密码（凭据仅存本机加密 secrets）。 */
  getFolderPassword(targetPath: string, connectionId = this.snapshot.connectionId): string {
    if (!connectionId || connectionId !== this.snapshot.connectionId) return "";
    const norm = normalizeDirPath(targetPath);
    if (this.folderPasswords[norm]) return this.folderPasswords[norm];
    const parts = norm.slice(1).split("/").filter(Boolean);
    for (let i = parts.length - 1; i >= 1; i -= 1) {
      const ancestor = `/${parts.slice(0, i).join("/")}`;
      if (this.folderPasswords[ancestor]) return this.folderPasswords[ancestor];
    }
    return this.folderPasswords["/"] ?? "";
  }

  async saveFolderPassword(
    dirPath: string,
    password: string,
    connectionId = this.snapshot.connectionId
  ): Promise<void> {
    await this.ensureHydrated();
    if (!password) return;
    return this.mutate(async () => {
      this.assertConnection(connectionId);
      const folderPasswords = { ...this.folderPasswords, [normalizeDirPath(dirPath)]: password };
      await this.persistSecrets(this.snapshot, folderPasswords);
      this.folderPasswords = folderPasswords;
    });
  }

  async connect(
    params: {
      serverUrl: string;
      authMode: OpenListAuthMode;
      username?: string;
      password?: string;
      otpCode?: string;
      token?: string;
    },
    signal?: AbortSignal
  ): Promise<OpenListProfile> {
    const generation = ++this.generation;
    await this.ensureHydrated();
    this.assertOperation(generation, signal);
    const serverUrl = normalizeServerUrl(params.serverUrl);
    if (!serverUrl) {
      throw new OpenListApiError(
        "请输入以 http:// 或 https:// 开头的完整 OpenList 服务地址。",
        "offline"
      );
    }

    let token = "";
    if (params.authMode === "password") {
      const username = (params.username ?? "").trim();
      const password = params.password ?? "";
      if (!username || !password) {
        throw new OpenListApiError("请填写用户名和密码。", "auth");
      }
      token = await loginWithPassword(
        this.context.fetch,
        serverUrl,
        { username, password, otpCode: params.otpCode },
        signal
      );
    } else if (params.authMode === "token") {
      token = (params.token ?? "").trim();
      if (!token) {
        throw new OpenListApiError("请粘贴有效的 OpenList 访问令牌。", "auth");
      }
    }

    const profile = await fetchServerProfile(this.context.fetch, serverUrl, token, signal);
    return this.commitConnection(serverUrl, params.authMode, token, profile, generation, signal);
  }

  async verifyConnection(signal?: AbortSignal): Promise<OpenListProfile> {
    const generation = ++this.generation;
    await this.ensureHydrated();
    this.assertOperation(generation, signal);
    const snapshot = this.snapshot;
    this.assertConnection(snapshot.connectionId);
    if (!snapshot.serverUrl) {
      throw new OpenListApiError("尚未配置 OpenList 服务地址", "offline");
    }
    try {
      const profile = await fetchServerProfile(
        this.context.fetch,
        snapshot.serverUrl,
        snapshot.token,
        signal
      );
      return await this.commitConnection(
        snapshot.serverUrl,
        snapshot.authMode,
        snapshot.token,
        profile,
        generation,
        signal
      );
    } catch (error) {
      if (error instanceof OpenListApiError && error.kind === "auth") {
        await this.markAuthExpired(snapshot.connectionId);
      }
      throw error;
    }
  }

  async markAuthExpired(connectionId = this.snapshot.connectionId): Promise<void> {
    await this.ensureHydrated();
    return this.mutate(async () => {
      if (!connectionId || connectionId !== this.snapshot.connectionId) return;
      const next = { ...this.snapshot, connStatus: "auth-expired" as const };
      this.emit(next);
      await this.persistSecrets(next, this.folderPasswords).catch(() =>
        console.warn("OpenList 认证失效状态保存失败")
      );
    });
  }

  async disconnect(): Promise<void> {
    ++this.generation;
    await this.ensureHydrated();
    return this.mutate(async () => {
      const next: OpenListStoreSnapshot = {
        hydrated: true,
        connectionId: "",
        connectionKey: "",
        connStatus: "unconfigured",
        serverUrl: "",
        authMode: "password",
        token: "",
        profile: null,
        prefs: { ...this.snapshot.prefs, rootPath: "/", lastPath: "/" },
      };
      this.folderPasswords = {};
      this.emit(next);
      let failure: unknown;
      try {
        await this.persistState(next);
      } catch (error) {
        failure = error;
      }
      try {
        await this.context.secrets.delete(SECRET_BUNDLE_KEY);
      } catch (error) {
        failure = error;
      }
      if (failure) throw failure;
    });
  }

  async updatePrefs(patch: Partial<OpenListPreferences>): Promise<void> {
    await this.ensureHydrated();
    const connectionId = this.snapshot.connectionId;
    return this.mutate(async () => {
      if (connectionId !== this.snapshot.connectionId) return;
      const next = { ...this.snapshot, prefs: { ...this.snapshot.prefs, ...patch } };
      await this.persistState(next);
      this.emit(next);
    });
  }

  rememberPath(path: string, connectionId = this.snapshot.connectionId) {
    if (connectionId !== this.snapshot.connectionId) return;
    if (!this.snapshot.prefs.rememberDir) return;
    const norm = normalizeDirPath(path);
    if (norm === this.snapshot.prefs.lastPath) return;
    void this.updatePrefs({ lastPath: norm }).catch(() => undefined);
  }
}

export function useOpenListStore(store: OpenListStore): OpenListStoreSnapshot {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  useEffect(() => {
    void store.ensureHydrated();
  }, [store]);
  return snapshot;
}
