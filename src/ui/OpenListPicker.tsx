import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Segmented, Select, Spinner } from "@tau/ui";
import type {
  AudioPickerProps,
  AudioPickerSelection,
  PluginContext,
  SelectedAudioItem,
  SelectedVideoItem,
  VideoPickerProps,
  VideoPickerSelection,
} from "@tau/plugins";
import { buildOpenListPageUrl, getFileDetail, parseOpenListLink } from "../api";
import { createOpenListMediaRef } from "../provider";
import { useOpenListStore, type OpenListStore } from "../store";
import { stripExtension } from "../subtitles";
import {
  formatRoleLabel,
  hostLabelOf,
  OpenListApiError,
  type OpenListFileDetail,
  type OpenListFileItem,
  type OpenListMediaKind,
  type OpenListStreamMode,
} from "../types";
import { BrowseTab } from "./BrowseTab";
import { ConnectForm } from "./ConnectForm";
import { AlertIcon, LockIcon } from "./icons";
import { LinkTab } from "./LinkTab";
import { STREAM_MODE_OPTIONS } from "./options";

interface SharedPickerProps {
  mediaType: OpenListMediaKind;
  context: PluginContext;
  store: OpenListStore;
  multiple: boolean;
  initialUrl?: string;
  embedded?: boolean;
  openSettings: () => void;
  setLocked?: (locked: boolean) => void;
  onCancel: () => void;
  onConfirmVideo?: (selection: VideoPickerSelection) => void | Promise<void>;
  onConfirmAudio?: (selection: AudioPickerSelection) => void | Promise<void>;
}

function HydratedOpenListPicker({
  mediaType,
  context,
  store,
  multiple,
  initialUrl = "",
  embedded = false,
  openSettings,
  setLocked,
  onCancel,
  onConfirmVideo,
  onConfirmAudio,
}: SharedPickerProps) {
  const snapshot = useOpenListStore(store);
  const initialIsOpenListLink = Boolean(
    initialUrl && parseOpenListLink(initialUrl, snapshot.serverUrl, snapshot.profile?.basePath)
  );
  const [sourceTab, setSourceTab] = useState<"browse" | "link">(
    initialIsOpenListLink ? "link" : "browse"
  );
  const [selectedMap, setSelectedMap] = useState<Map<string, OpenListFileItem>>(() => new Map());
  const [flaggedPaths, setFlaggedPaths] = useState<Set<string>>(() => new Set());
  const [linkResolved, setLinkResolved] = useState<OpenListFileDetail | null>(null);
  const [streamMode, setStreamMode] = useState<OpenListStreamMode>(snapshot.prefs.streamMode);
  const [currentPath, setCurrentPath] = useState<string>(() =>
    snapshot.prefs.rememberDir ? snapshot.prefs.lastPath : snapshot.prefs.rootPath
  );
  const [serverPopOpen, setServerPopOpen] = useState(false);
  const [expiredReauthOpen, setExpiredReauthOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitStep, setSubmitStep] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);

  const lastClickedPathRef = useRef<string | null>(null);
  const submitAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setLocked?.(submitting);
    return () => {
      if (submitting) setLocked?.(false);
    };
  }, [submitting, setLocked]);

  useEffect(
    () => () => {
      submitAbortRef.current?.abort();
    },
    []
  );

  const handleAuthExpired = useCallback(() => {
    void store.markAuthExpired(snapshot.connectionId);
  }, [store, snapshot.connectionId]);

  const handleLinkResolved = useCallback((detail: OpenListFileDetail | null) => {
    setLinkResolved(detail);
    setSubmitError(null);
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedMap(new Map());
    setFlaggedPaths(new Set());
    setSubmitError(null);
    lastClickedPathRef.current = null;
  }, []);

  const handleToggleSelect = useCallback(
    (item: OpenListFileItem, visibleMedia: readonly OpenListFileItem[], shiftKey: boolean) => {
      if (submitting) return;
      setSubmitError(null);
      setFlaggedPaths(prev => {
        if (!prev.has(item.path)) return prev;
        const next = new Set(prev);
        next.delete(item.path);
        return next;
      });

      if (!multiple) {
        setSelectedMap(prev => (prev.has(item.path) ? new Map() : new Map([[item.path, item]])));
        lastClickedPathRef.current = item.path;
        return;
      }

      const anchor = lastClickedPathRef.current;
      lastClickedPathRef.current = item.path;
      setSelectedMap(prev => {
        const next = new Map(prev);
        if (shiftKey && anchor) {
          const a = visibleMedia.findIndex(m => m.path === anchor);
          const b = visibleMedia.findIndex(m => m.path === item.path);
          if (a >= 0 && b >= 0) {
            const start = Math.min(a, b);
            const end = Math.max(a, b);
            const shouldSelect = !prev.has(item.path);
            for (let i = start; i <= end; i += 1) {
              const target = visibleMedia[i];
              if (!target) continue;
              if (shouldSelect) next.set(target.path, target);
              else next.delete(target.path);
            }
            return next;
          }
        }
        if (next.has(item.path)) next.delete(item.path);
        else next.set(item.path, item);
        return next;
      });
    },
    [multiple, submitting]
  );

  const handleToggleSelectAll = useCallback(
    (selectable: readonly OpenListFileItem[]) => {
      if (!multiple || submitting) return;
      setSubmitError(null);
      setSelectedMap(prev => {
        const allIn = selectable.every(item => prev.has(item.path));
        const next = new Map(prev);
        if (allIn) {
          for (const item of selectable) next.delete(item.path);
        } else {
          for (const item of selectable) next.set(item.path, item);
        }
        return next;
      });
    },
    [multiple, submitting]
  );

  const handleSubmit = async () => {
    if (submitting) return;
    const isLink = sourceTab === "link";
    if (isLink && !linkResolved) return;
    if (!isLink && selectedMap.size === 0) return;

    const controller = new AbortController();
    submitAbortRef.current = controller;
    setSubmitting(true);
    setSubmitError(null);
    setFlaggedPaths(new Set());

    try {
      const entries: Array<{
        path: string;
        name: string;
        thumb?: string;
        provider?: string;
        url?: string;
      }> = [];
      let groupTitle: string | undefined;

      if (isLink && linkResolved) {
        entries.push({
          path: linkResolved.path,
          name: linkResolved.name,
          ...(linkResolved.thumb ? { thumb: linkResolved.thumb } : {}),
          ...(linkResolved.provider ? { provider: linkResolved.provider } : {}),
          url: buildOpenListPageUrl(snapshot.serverUrl, linkResolved.path),
        });
      } else {
        const chosen = [...selectedMap.values()];
        const failed: string[] = [];
        let lastFailMsg = "";
        for (let i = 0; i < chosen.length; i += 1) {
          const item = chosen[i];
          setSubmitStep(`正在校验文件信息（${i + 1} / ${chosen.length}）…`);
          try {
            const detail = await getFileDetail(
              context.fetch,
              snapshot.serverUrl,
              snapshot.token,
              { path: item.path, password: store.getFolderPassword(item.path) },
              controller.signal
            );
            entries.push({
              path: detail.path,
              name: detail.name || item.name,
              ...(detail.thumb || item.thumb ? { thumb: detail.thumb || item.thumb } : {}),
              ...(detail.provider || item.provider
                ? { provider: detail.provider || item.provider }
                : {}),
            });
          } catch (caught) {
            if (controller.signal.aborted) throw caught;
            if (caught instanceof OpenListApiError && caught.kind === "auth") {
              handleAuthExpired();
              throw caught;
            }
            failed.push(item.path);
            lastFailMsg = caught instanceof Error ? caught.message : String(caught);
          }
        }
        if (failed.length > 0) {
          setFlaggedPaths(new Set(failed));
          const firstFailedName = selectedMap.get(failed[0])?.name ?? failed[0];
          throw new Error(
            `无法添加「${firstFailedName}」${failed.length > 1 ? ` 等 ${failed.length} 项` : ""}：${lastFailMsg}。已保留勾选，取消异常项后即可继续。`
          );
        }
        if (entries.length > 1 && currentPath !== "/") {
          const seg = currentPath.split("/").filter(Boolean).pop();
          if (seg) groupTitle = seg;
        }
      }

      controller.signal.throwIfAborted();
      store.assertConnection(snapshot.connectionId);
      if (mediaType === "video" && onConfirmVideo) {
        const items: SelectedVideoItem[] = entries.map(entry => ({
          title: stripExtension(entry.name),
          ...(entry.thumb ? { cover: entry.thumb } : {}),
          ...(entry.url ? { url: entry.url } : {}),
          ref: createOpenListMediaRef(snapshot, entry.path, entry.name, streamMode),
        }));
        await onConfirmVideo({ items, ...(groupTitle ? { groupTitle } : {}) });
      } else if (mediaType === "audio" && onConfirmAudio) {
        const items: SelectedAudioItem[] = entries.map(entry => ({
          title: stripExtension(entry.name),
          ...(entry.thumb ? { cover: entry.thumb } : {}),
          author: entry.provider || "OpenList",
          ...(entry.url ? { url: entry.url } : {}),
          ref: createOpenListMediaRef(snapshot, entry.path, entry.name, streamMode),
        }));
        await onConfirmAudio({ items, ...(groupTitle ? { groupTitle } : {}) });
      }
    } catch (caught) {
      if (controller.signal.aborted) return;
      setSubmitError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (submitAbortRef.current === controller) submitAbortRef.current = null;
      if (!controller.signal.aborted) {
        setSubmitting(false);
        setSubmitStep("");
      }
    }
  };

  const mediaLabel = mediaType === "video" ? "视频" : "音频";
  const isUnconfigured = snapshot.connStatus === "unconfigured";
  const isExpired = snapshot.connStatus === "auth-expired";
  const hostLabel = hostLabelOf(snapshot.serverUrl);
  const count = sourceTab === "link" ? (linkResolved ? 1 : 0) : selectedMap.size;
  const submitLabel =
    sourceTab === "browse" && multiple
      ? `添加${mediaLabel}${count > 0 ? ` (${count})` : ""}`
      : sourceTab === "link"
        ? `添加${mediaLabel}`
        : `选择${mediaLabel}`;

  return (
    <div className="ol-picker">
      <div className="ol-picker-top">
        <Segmented
          label="OpenList 来源模式"
          size="sm"
          value={sourceTab}
          disabled={submitting || isUnconfigured}
          onValueChange={next => {
            setSourceTab(next);
            clearSelection();
            setServerPopOpen(false);
          }}
        >
          <Segmented.Item value="browse" label="浏览目录" />
          <Segmented.Item value="link" label="粘贴链接" />
        </Segmented>

        {isUnconfigured ? (
          <span className="ol-badge ol-badge-warn">
            <span className="ol-dot" />
            未配置服务
          </span>
        ) : isExpired ? (
          <span className="ol-badge ol-badge-danger">
            <span className="ol-dot" />
            {hostLabel} · 认证失效
          </span>
        ) : (
          <button
            type="button"
            className="ol-server-pill"
            disabled={submitting}
            onClick={() => setServerPopOpen(prev => !prev)}
          >
            <span className="ol-dot" style={{ color: "var(--tau-ok)" }} />
            <span className="ol-mono" style={{ fontSize: 11.5 }}>
              {hostLabel}
            </span>
          </button>
        )}

        {serverPopOpen && !isUnconfigured && !isExpired && (
          <div className="ol-server-pop">
            <div className="ol-between">
              <strong className="ol-mono" style={{ fontSize: 12 }}>
                {hostLabel}
              </strong>
              <span className="ol-badge ol-badge-ok">已连接</span>
            </div>
            <div className="ol-meta" style={{ marginTop: 0 }}>
              {formatRoleLabel(snapshot.profile?.role ?? 0, snapshot.authMode)}
              {snapshot.profile?.username ? ` (${snapshot.profile.username})` : ""}
              {snapshot.profile?.mounts.length ? ` · ${snapshot.profile.mounts.length} 个挂载` : ""}
            </div>
            <div className="ol-row">
              <Button
                size="sm"
                variant="secondary"
                block
                onClick={() => {
                  setServerPopOpen(false);
                  openSettings();
                }}
              >
                插件设置
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setServerPopOpen(false)}>
                关闭
              </Button>
            </div>
          </div>
        )}
      </div>

      {isUnconfigured ? (
        <div className="ol-list" style={{ justifyContent: "center", padding: "18px 8px" }}>
          <ConnectForm
            context={context}
            store={store}
            badgeText="连接后自动打开目录"
            submitLabel="测试并继续"
            onOpenSettings={openSettings}
          />
        </div>
      ) : (
        <>
          {isExpired && (
            <div className="ol-banner-wrap">
              <div className="ol-notice ol-notice-warn">
                <div className="ol-notice-left">
                  <span className="ol-notice-icon">
                    <AlertIcon />
                  </span>
                  <span>OpenList 认证已失效，重新验证后将继续浏览「{currentPath}」。</span>
                </div>
                <div className="ol-row" style={{ flexShrink: 0 }}>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => setExpiredReauthOpen(prev => !prev)}
                  >
                    {expiredReauthOpen ? "收起" : "原地重登"}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={openSettings}>
                    前往设置
                  </Button>
                </div>
              </div>
            </div>
          )}

          {submitError && (
            <div className="ol-banner-wrap">
              <div className="ol-notice ol-notice-danger">
                <div className="ol-notice-left">
                  <span className="ol-notice-icon">
                    <AlertIcon />
                  </span>
                  <span>{submitError}</span>
                </div>
              </div>
            </div>
          )}

          {isExpired && expiredReauthOpen ? (
            <div className="ol-list" style={{ justifyContent: "center", padding: "16px 8px" }}>
              <ConnectForm
                context={context}
                store={store}
                initialServerUrl={snapshot.serverUrl}
                initialAuthMode={snapshot.authMode}
                hideServerUrl
                badgeText="重登后自动刷新当前目录"
                submitLabel="验证并恢复"
                onSuccess={() => setExpiredReauthOpen(false)}
              />
            </div>
          ) : sourceTab === "browse" ? (
            <BrowseTab
              context={context}
              store={store}
              serverUrl={snapshot.serverUrl}
              token={snapshot.token}
              connectionId={snapshot.connectionId}
              basePath={snapshot.profile?.basePath ?? "/"}
              mediaType={mediaType}
              multiple={multiple}
              locked={submitting || isExpired}
              paused={isExpired}
              currentPath={currentPath}
              selectedMap={selectedMap}
              flaggedPaths={flaggedPaths}
              onPathChange={setCurrentPath}
              onToggleSelect={handleToggleSelect}
              onToggleSelectAll={handleToggleSelectAll}
              onAuthExpired={handleAuthExpired}
              onOpenSettings={openSettings}
            />
          ) : (
            <LinkTab
              context={context}
              store={store}
              serverUrl={snapshot.serverUrl}
              token={snapshot.token}
              connectionId={snapshot.connectionId}
              basePath={snapshot.profile?.basePath ?? "/"}
              mediaType={mediaType}
              locked={submitting || isExpired}
              initialUrl={initialUrl}
              resolved={linkResolved}
              onResolvedChange={handleLinkResolved}
              onAuthExpired={handleAuthExpired}
            />
          )}
        </>
      )}

      {submitting && (
        <div className="ol-locked-bar">
          <div className="ol-row">
            <Spinner />
            <span>{submitStep || "正在校验所选文件…"}</span>
          </div>
          <span className="ol-row" style={{ gap: 4, fontSize: 11.5 }}>
            <LockIcon size={13} />
            处理期间已锁定关闭
          </span>
        </div>
      )}

      <div className="ol-footer">
        <div className="ol-row">
          {mediaType === "video" ? (
            <>
              <span style={{ fontSize: 12, color: "var(--tau-ink-3)" }}>播放</span>
              <Select
                aria-label="播放地址策略"
                size="sm"
                className="ol-select-stream"
                value={streamMode}
                options={STREAM_MODE_OPTIONS}
                disabled={submitting || isUnconfigured}
                onValueChange={setStreamMode}
              />
            </>
          ) : (
            <span className="ol-summary">
              {count > 0 ? (
                <>
                  已选 <strong>{count}</strong> 个音频
                </>
              ) : multiple ? (
                "支持 Shift 连续多选"
              ) : (
                "请选择 1 个音频"
              )}
            </span>
          )}
        </div>

        <div className="ol-row">
          {count > 0 && sourceTab === "browse" && mediaType === "video" && (
            <span className="ol-summary">
              已选 <strong>{count}</strong>
            </span>
          )}
          {count > 0 && sourceTab === "browse" && (
            <Button size="sm" variant="ghost" disabled={submitting} onClick={clearSelection}>
              清空
            </Button>
          )}
          {!embedded && (
            <Button size="sm" variant="secondary" disabled={submitting} onClick={onCancel}>
              取消
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            loading={submitting}
            loadingText="添加中…"
            disabled={count === 0 || isUnconfigured || isExpired}
            onClick={() => void handleSubmit()}
          >
            {submitLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

function OpenListPickerCore(props: SharedPickerProps) {
  const snapshot = useOpenListStore(props.store);
  if (!snapshot.hydrated) {
    return (
      <div className="ol-center" style={{ minHeight: 380 }}>
        <Spinner />
        <span style={{ fontSize: 12.5, color: "var(--tau-ink-3)" }}>正在读取 OpenList 配置…</span>
      </div>
    );
  }
  return <HydratedOpenListPicker key={snapshot.connectionKey || "unconfigured"} {...props} />;
}

export function createOpenListVideoPicker(store: OpenListStore) {
  return function OpenListVideoPicker(props: VideoPickerProps) {
    return (
      <OpenListPickerCore
        mediaType="video"
        context={props.context}
        store={store}
        multiple={props.multiple}
        initialUrl={props.initialUrl}
        embedded={props.embedded}
        openSettings={props.openSettings}
        setLocked={props.setLocked}
        onCancel={props.onCancel}
        onConfirmVideo={props.onConfirm}
      />
    );
  };
}

export function createOpenListAudioPicker(store: OpenListStore) {
  return function OpenListAudioPicker(props: AudioPickerProps) {
    return (
      <OpenListPickerCore
        mediaType="audio"
        context={props.context}
        store={store}
        multiple={props.multiple}
        initialUrl={props.initialUrl}
        embedded={props.embedded}
        openSettings={props.openSettings}
        setLocked={props.setLocked}
        onCancel={props.onCancel}
        onConfirmAudio={props.onConfirm}
      />
    );
  };
}
