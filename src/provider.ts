import type {
  AudioInstance,
  AudioPlayback,
  AudioRef,
  SelectedAudioItem,
  SelectedVideoItem,
  VideoCaptions,
  VideoInstance,
  VideoPlaybackSource,
  VideoRef,
} from "@tau/plugins";
import {
  detectMediaKind,
  buildOpenListPageUrl,
  fetchSubtitleText,
  getFileDetail,
  listDirectory,
  parseOpenListLink,
  resolvePlaybackTarget,
} from "./api";
import type { OpenListStore, OpenListStoreSnapshot } from "./store";
import { parseSrtOrVtt, pickMatchingSubtitle, stripExtension } from "./subtitles";
import {
  baseNameOfPath,
  joinOpenListPath,
  normalizeDirPath,
  OpenListApiError,
  parentOfPath,
  type Fetch,
  type OpenListStreamMode,
} from "./types";

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

function readRef(ref: VideoRef | AudioRef, label: string) {
  const connectionKey = text(ref.connectionKey);
  if (!connectionKey) throw new Error("OpenList 媒体缺少服务身份，请重新添加");
  const rawPath = typeof ref.path === "string" ? ref.path : "";
  if (!rawPath) throw new Error(`缺少 OpenList ${label}路径，请重新添加`);
  const path = normalizeDirPath(rawPath);
  const name = typeof ref.name === "string" && ref.name ? ref.name : baseNameOfPath(path);
  const streamMode: OpenListStreamMode | undefined =
    ref.streamMode === "proxy" ? "proxy" : ref.streamMode === "direct" ? "direct" : undefined;
  return { path, name, streamMode, connectionKey };
}

export function createOpenListMediaRef(
  snapshot: OpenListStoreSnapshot,
  path: string,
  name: string,
  streamMode = snapshot.prefs.streamMode
): VideoRef {
  return { connectionKey: snapshot.connectionKey, path, name, streamMode };
}

function assertRefConnection(
  store: OpenListStore,
  snapshot: OpenListStoreSnapshot,
  connectionKey: string
) {
  store.assertConnection(snapshot.connectionId);
  if (snapshot.connectionKey !== connectionKey) {
    throw new Error("此媒体属于其他 OpenList 服务或账号，请连接原服务后播放");
  }
}

async function handlePlaybackError(
  store: OpenListStore,
  connectionId: string,
  error: unknown
): Promise<never> {
  if (error instanceof OpenListApiError) {
    if (error.kind === "auth") {
      await store.markAuthExpired(connectionId);
      throw new Error("OpenList 认证已失效，请在「设置 › 插件 › OpenList」重新登录后播放");
    }
    if (error.kind === "folder_password") {
      throw new Error("该文件所在目录需要访问密码，请先在 OpenList 选片弹窗中解锁该目录");
    }
  }
  throw error;
}

export function createOpenListVideoInstance(store: OpenListStore, fetcher: Fetch): VideoInstance {
  return {
    matches(url) {
      const snapshot = store.getSnapshot();
      const path = parseOpenListLink(url, snapshot.serverUrl, snapshot.profile?.basePath);
      if (!path) return false;
      return detectMediaKind(baseNameOfPath(path)) === "video";
    },

    async resolveUrl(url, signal): Promise<SelectedVideoItem> {
      const snapshot = await store.ensureHydrated();
      store.assertConnection(snapshot.connectionId);
      const path = parseOpenListLink(url, snapshot.serverUrl, snapshot.profile?.basePath);
      if (!path) throw new Error("该链接不属于当前已连接的 OpenList 服务");
      const password = store.getFolderPassword(path);
      const detail = await getFileDetail(
        fetcher,
        snapshot.serverUrl,
        snapshot.token,
        { path, password },
        signal
      );
      if (detail.isDir) throw new Error("该链接指向文件夹，请在选片弹窗内浏览选择具体视频");
      store.assertConnection(snapshot.connectionId);
      const name = detail.name || baseNameOfPath(path);
      return {
        title: stripExtension(name),
        ...(detail.thumb ? { cover: detail.thumb } : {}),
        url: buildOpenListPageUrl(snapshot.serverUrl, detail.path),
        ref: createOpenListMediaRef(snapshot, detail.path, name),
      };
    },

    cacheKey(ref) {
      const { path, streamMode, connectionKey } = readRef(ref, "视频");
      const snapshot = store.getSnapshot();
      assertRefConnection(store, snapshot, connectionKey);
      const mode = streamMode ?? snapshot.prefs.streamMode;
      return JSON.stringify(["openlist", connectionKey, path, mode]);
    },

    async getPlayback(ref, signal): Promise<VideoPlaybackSource> {
      const { path, streamMode, connectionKey } = readRef(ref, "视频");
      const snapshot = await store.ensureHydrated();
      if (!snapshot.serverUrl) {
        throw new Error("请先在「设置 › 插件 › OpenList」连接你的 OpenList 服务");
      }
      assertRefConnection(store, snapshot, connectionKey);
      const mode = streamMode ?? snapshot.prefs.streamMode;
      const password = store.getFolderPassword(path);
      try {
        const detail = await getFileDetail(
          fetcher,
          snapshot.serverUrl,
          snapshot.token,
          { path, password },
          signal
        );
        store.assertConnection(snapshot.connectionId);
        const target = resolvePlaybackTarget(
          snapshot.serverUrl,
          detail,
          mode,
          snapshot.profile?.basePath
        );
        if (target.kind === "hls") {
          return {
            kind: "hls",
            stream: { url: target.url },
            expiresAt: target.expiresAt,
          };
        }
        return {
          kind: "stream",
          canDownload: true,
          stream: { url: target.url },
          ...(target.mimeType ? { mimeType: target.mimeType } : {}),
          expiresAt: target.expiresAt,
        };
      } catch (error) {
        return handlePlaybackError(store, snapshot.connectionId, error);
      }
    },

    async getCaptions(ref, signal): Promise<VideoCaptions | null> {
      const { path, name, streamMode, connectionKey } = readRef(ref, "视频");
      const snapshot = await store.ensureHydrated();
      if (!snapshot.serverUrl || !snapshot.prefs.autoSubtitle) return null;
      assertRefConnection(store, snapshot, connectionKey);

      const mode = streamMode ?? snapshot.prefs.streamMode;
      const parent = parentOfPath(path);
      const password = store.getFolderPassword(path);
      try {
        const detail = await getFileDetail(
          fetcher,
          snapshot.serverUrl,
          snapshot.token,
          { path, password },
          signal
        );
        const siblingNames = detail.related.filter(r => !r.isDir).map(r => r.name);
        let matched = pickMatchingSubtitle(name, siblingNames);

        if (!matched) {
          // 部分存储驱动的 /api/fs/get 不返回 related，回退检查同目录列表
          let page = 1;
          let hasMore: boolean;
          do {
            signal?.throwIfAborted();
            store.assertConnection(snapshot.connectionId);
            const result = await listDirectory(
              fetcher,
              snapshot.serverUrl,
              snapshot.token,
              { path: parent, password, page, perPage: 100, mediaType: "video" },
              signal
            );
            siblingNames.push(...(result.subtitleNames ?? []));
            hasMore = result.hasMore;
            page += 1;
          } while (hasMore);
          matched = pickMatchingSubtitle(name, siblingNames);
        }
        if (!matched) return null;
        store.assertConnection(snapshot.connectionId);

        const subPath = joinOpenListPath(parent, matched.name);
        const subDetail = await getFileDetail(
          fetcher,
          snapshot.serverUrl,
          snapshot.token,
          { path: subPath, password },
          signal
        );
        store.assertConnection(snapshot.connectionId);
        const subTarget = resolvePlaybackTarget(
          snapshot.serverUrl,
          subDetail,
          mode,
          snapshot.profile?.basePath
        );
        const rawText = await fetchSubtitleText(fetcher, subTarget.url, signal);
        store.assertConnection(snapshot.connectionId);
        if (!rawText) return null;
        return parseSrtOrVtt(rawText, matched.language);
      } catch {
        // 外挂字幕读取失败不阻断正常视频播放
        return null;
      }
    },
  };
}

export function createOpenListAudioInstance(store: OpenListStore, fetcher: Fetch): AudioInstance {
  return {
    matches(url) {
      const snapshot = store.getSnapshot();
      const path = parseOpenListLink(url, snapshot.serverUrl, snapshot.profile?.basePath);
      if (!path) return false;
      return detectMediaKind(baseNameOfPath(path)) === "audio";
    },

    async resolveUrl(url, signal): Promise<SelectedAudioItem> {
      const snapshot = await store.ensureHydrated();
      store.assertConnection(snapshot.connectionId);
      const path = parseOpenListLink(url, snapshot.serverUrl, snapshot.profile?.basePath);
      if (!path) throw new Error("该链接不属于当前已连接的 OpenList 服务");
      const password = store.getFolderPassword(path);
      const detail = await getFileDetail(
        fetcher,
        snapshot.serverUrl,
        snapshot.token,
        { path, password },
        signal
      );
      if (detail.isDir) throw new Error("该链接指向文件夹，请在选音弹窗内浏览选择具体音频");
      store.assertConnection(snapshot.connectionId);
      const name = detail.name || baseNameOfPath(path);
      return {
        title: stripExtension(name),
        ...(detail.thumb ? { cover: detail.thumb } : {}),
        author: detail.provider || "OpenList",
        url: buildOpenListPageUrl(snapshot.serverUrl, detail.path),
        ref: createOpenListMediaRef(snapshot, detail.path, name),
      };
    },

    async getPlayback(ref, signal): Promise<AudioPlayback> {
      const { path, streamMode, connectionKey } = readRef(ref, "音频");
      const snapshot = await store.ensureHydrated();
      if (!snapshot.serverUrl) {
        throw new Error("请先在「设置 › 插件 › OpenList」连接你的 OpenList 服务");
      }
      assertRefConnection(store, snapshot, connectionKey);
      const mode = streamMode ?? snapshot.prefs.streamMode;
      const password = store.getFolderPassword(path);
      try {
        const detail = await getFileDetail(
          fetcher,
          snapshot.serverUrl,
          snapshot.token,
          { path, password },
          signal
        );
        store.assertConnection(snapshot.connectionId);
        const target = resolvePlaybackTarget(
          snapshot.serverUrl,
          detail,
          mode,
          snapshot.profile?.basePath
        );
        return {
          url: target.url,
          ...(target.mimeType ? { mimeType: target.mimeType } : {}),
          expiresAt: target.expiresAt,
        };
      } catch (error) {
        return handlePlaybackError(store, snapshot.connectionId, error);
      }
    },
  };
}
