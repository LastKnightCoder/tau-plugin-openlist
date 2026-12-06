import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Input } from "@tau/ui";
import type { PluginContext } from "@tau/plugins";
import { detectMediaKind, getFileDetail, parseOpenListLink } from "../api";
import type { OpenListStore } from "../store";
import { pickMatchingSubtitle } from "../subtitles";
import {
  baseNameOfPath,
  formatBytes,
  hostLabelOf,
  OpenListApiError,
  parentOfPath,
  type OpenListFileDetail,
  type OpenListMediaKind,
} from "../types";
import { AlertIcon, AudioIcon, LinkIcon, VideoIcon } from "./icons";

export interface LinkTabProps {
  context: PluginContext;
  store: OpenListStore;
  serverUrl: string;
  token: string;
  connectionId: string;
  basePath: string;
  mediaType: OpenListMediaKind;
  locked: boolean;
  initialUrl?: string;
  resolved: OpenListFileDetail | null;
  onResolvedChange: (detail: OpenListFileDetail | null) => void;
  onAuthExpired: () => void;
}

export function LinkTab({
  context,
  store,
  serverUrl,
  token,
  connectionId,
  basePath,
  mediaType,
  locked,
  initialUrl = "",
  resolved,
  onResolvedChange,
  onAuthExpired,
}: LinkTabProps) {
  const [rawInput, setRawInput] = useState(initialUrl);
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needPasswordPath, setNeedPasswordPath] = useState<string | null>(null);
  const [pwdInput, setPwdInput] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const mediaLabel = mediaType === "video" ? "视频" : "音频";

  const locate = useCallback(
    async (inputUrl: string, overridePassword?: string) => {
      const trimmed = inputUrl.trim();
      abortRef.current?.abort();
      onResolvedChange(null);
      setResolving(false);
      const path = parseOpenListLink(trimmed, serverUrl, basePath);
      if (!path) {
        onResolvedChange(null);
        setNeedPasswordPath(null);
        setError(
          `该链接不属于当前已连接的 OpenList 服务（${hostLabelOf(serverUrl)}），请确认链接或服务地址。`
        );
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;
      setResolving(true);
      setError(null);

      const password = overridePassword ?? store.getFolderPassword(path, connectionId);
      try {
        const detail = await getFileDetail(
          context.fetch,
          serverUrl,
          token,
          { path, password },
          controller.signal
        );
        if (controller.signal.aborted) return;
        if (detail.isDir) {
          onResolvedChange(null);
          setError("该链接指向文件夹，请切换到「浏览目录」选择具体文件。");
          return;
        }
        const name = detail.name || baseNameOfPath(path);
        const kind = detectMediaKind(name);
        if (kind && kind !== mediaType) {
          onResolvedChange(null);
          setError(
            `该链接对应的是${kind === "video" ? "视频" : "音频"}文件，与当前「${mediaLabel}来源」不匹配。`
          );
          return;
        }
        if (overridePassword) {
          await store.saveFolderPassword(parentOfPath(path), overridePassword, connectionId);
          if (controller.signal.aborted) return;
        }
        setNeedPasswordPath(null);
        setPwdInput("");
        onResolvedChange({ ...detail, name });
      } catch (caught) {
        if (controller.signal.aborted) return;
        onResolvedChange(null);
        if (caught instanceof OpenListApiError) {
          if (caught.kind === "auth") {
            onAuthExpired();
            return;
          }
          if (caught.kind === "folder_password") {
            setNeedPasswordPath(path);
            setError(overridePassword ? caught.message : null);
            return;
          }
        }
        setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        if (!controller.signal.aborted) setResolving(false);
      }
    },
    [
      serverUrl,
      token,
      connectionId,
      basePath,
      mediaType,
      mediaLabel,
      context.fetch,
      store,
      onResolvedChange,
      onAuthExpired,
    ]
  );

  const initialRanRef = useRef(false);
  useEffect(() => {
    initialRanRef.current = false;
    setResolving(false);
    setNeedPasswordPath(null);
    onResolvedChange(null);
    return () => abortRef.current?.abort();
  }, [connectionId, onResolvedChange]);

  useEffect(() => {
    if (initialRanRef.current || !initialUrl || !serverUrl) return;
    if (!parseOpenListLink(initialUrl, serverUrl, basePath)) return;
    initialRanRef.current = true;
    void locate(initialUrl);
  }, [initialUrl, serverUrl, basePath, connectionId, locate]);

  const hasSubtitle =
    resolved && mediaType === "video"
      ? Boolean(
          pickMatchingSubtitle(
            resolved.name,
            resolved.related.filter(r => !r.isDir).map(r => r.name)
          )
        )
      : false;

  return (
    <>
      <div className="ol-link-head">
        <div className="ol-row">
          <div className="ol-tools-search">
            <Input
              size="sm"
              value={rawInput}
              onChange={e => {
                setRawInput(e.target.value);
                onResolvedChange(null);
                setNeedPasswordPath(null);
                setError(null);
              }}
              onKeyDown={e => {
                if (e.key === "Enter" && !locked && !resolving && rawInput.trim()) {
                  void locate(rawInput);
                }
              }}
              placeholder={`粘贴 ${serverUrl}/... 页面链接或直链`}
              disabled={locked || resolving}
            />
          </div>
          <Button
            size="sm"
            variant="primary"
            loading={resolving}
            loadingText="定位中…"
            disabled={locked || !rawInput.trim()}
            onClick={() => void locate(rawInput)}
          >
            定位文件
          </Button>
        </div>

        {needPasswordPath && (
          <div className="ol-row">
            <div style={{ width: 200 }}>
              <Input
                size="sm"
                type="password"
                value={pwdInput}
                onChange={e => {
                  setPwdInput(e.target.value);
                  setError(null);
                }}
                onKeyDown={e => {
                  if (e.key === "Enter" && !locked && !resolving && pwdInput) {
                    void locate(rawInput, pwdInput);
                  }
                }}
                placeholder="输入所在目录访问密码"
                disabled={locked || resolving}
              />
            </div>
            <Button
              size="sm"
              variant="secondary"
              disabled={locked || resolving || !pwdInput}
              onClick={() => void locate(rawInput, pwdInput)}
            >
              解锁并定位
            </Button>
          </div>
        )}

        {error && (
          <div className="ol-notice ol-notice-danger">
            <div className="ol-notice-left">
              <span className="ol-notice-icon">
                <AlertIcon />
              </span>
              <span>{error}</span>
            </div>
          </div>
        )}
      </div>

      <div className="ol-list" style={{ height: 320 }}>
        {!resolved ? (
          <div className="ol-center">
            <div className="ol-state-icon">
              <LinkIcon size={18} />
            </div>
            <div className="ol-state-title">粘贴 OpenList 文件链接</div>
            <p className="ol-state-desc">
              支持粘贴 OpenList 网页地址或直链地址，直接定位并添加对应的{mediaLabel}
              文件，无需层层展开目录。
            </p>
          </div>
        ) : (
          <div style={{ padding: "8px 4px" }}>
            <div className="ol-preview-card">
              <div className={`ol-thumb ${mediaType === "audio" ? "ol-thumb-audio" : ""}`}>
                {mediaType === "audio" ? <AudioIcon /> : <VideoIcon />}
              </div>
              <div className="ol-file-main">
                <div className="ol-file-name" title={resolved.name}>
                  {resolved.name}
                </div>
                <div className="ol-file-meta">
                  {resolved.size > 0 && <span>{formatBytes(resolved.size)}</span>}
                  {resolved.provider && <span>· {resolved.provider}</span>}
                  {hasSubtitle && <span className="ol-badge">检测到同目录字幕</span>}
                </div>
                <div className="ol-file-meta ol-mono" style={{ fontSize: 11 }}>
                  {resolved.path}
                </div>
              </div>
              <Button
                size="sm"
                variant="ghost"
                disabled={locked}
                onClick={() => {
                  setRawInput("");
                  setError(null);
                  onResolvedChange(null);
                }}
              >
                更换
              </Button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
