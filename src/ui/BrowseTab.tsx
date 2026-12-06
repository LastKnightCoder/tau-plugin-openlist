import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Input, Select, Spinner } from "@tau/ui";
import type { PluginContext } from "@tau/plugins";
import { listDirectory, searchDirectory, sortOpenListItems } from "../api";
import type { OpenListStore } from "../store";
import {
  baseNameOfPath,
  normalizeDirPath,
  OpenListApiError,
  parentOfPath,
  splitBreadcrumbs,
  type OpenListFileItem,
  type OpenListMediaKind,
  type OpenListSortBy,
} from "../types";
import { FileRow, SkeletonRows } from "./FileRows";
import { AlertIcon, FolderIcon, LockIcon, RefreshIcon, SearchIcon, WifiOffIcon } from "./icons";
import { SORT_OPTIONS } from "./options";

export interface BrowseTabProps {
  context: PluginContext;
  store: OpenListStore;
  serverUrl: string;
  token: string;
  connectionId: string;
  basePath: string;
  mediaType: OpenListMediaKind;
  multiple: boolean;
  locked: boolean;
  paused?: boolean;
  currentPath: string;
  selectedMap: ReadonlyMap<string, OpenListFileItem>;
  flaggedPaths: ReadonlySet<string>;
  onPathChange: (path: string) => void;
  onToggleSelect: (
    item: OpenListFileItem,
    visibleMedia: readonly OpenListFileItem[],
    shiftKey: boolean
  ) => void;
  onToggleSelectAll: (selectable: readonly OpenListFileItem[]) => void;
  onAuthExpired: () => void;
  onOpenSettings: () => void;
}

type BrowseError = { kind: "offline" | "storage" | "not_found" | "api"; text: string } | null;

export function BrowseTab({
  context,
  store,
  serverUrl,
  token,
  connectionId,
  basePath,
  mediaType,
  multiple,
  locked,
  paused = false,
  currentPath,
  selectedMap,
  flaggedPaths,
  onPathChange,
  onToggleSelect,
  onToggleSelectAll,
  onAuthExpired,
  onOpenSettings,
}: BrowseTabProps) {
  const [searchDraft, setSearchDraft] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [localFilterMode, setLocalFilterMode] = useState(false);
  const [sortBy, setSortBy] = useState<OpenListSortBy>("updated");
  const [items, setItems] = useState<readonly OpenListFileItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [otherFileCount, setOtherFileCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<BrowseError>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [needPassword, setNeedPassword] = useState(false);
  const [pwdInput, setPwdInput] = useState("");
  const [pwdError, setPwdError] = useState("");
  const [unlocking, setUnlocking] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const mediaLabel = mediaType === "video" ? "视频" : "音频";
  const crumbs = useMemo(() => splitBreadcrumbs(currentPath), [currentPath]);

  const fetchPage = useCallback(
    async (
      targetPage: number,
      append: boolean,
      options?: { refresh?: boolean; overridePassword?: string; skipServerSearch?: boolean }
    ) => {
      if (!serverUrl || paused) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (append) {
        setLoadingMore(true);
        setLoadMoreError(null);
      } else {
        setLoading(true);
        setError(null);
        setLoadMoreError(null);
        if (!options?.overridePassword) setNeedPassword(false);
      }

      const folderPwd =
        options?.overridePassword ?? store.getFolderPassword(currentPath, connectionId);
      const useServerSearch = Boolean(
        activeQuery && !localFilterMode && !options?.skipServerSearch
      );

      try {
        const result = useServerSearch
          ? await searchDirectory(
              context.fetch,
              serverUrl,
              token,
              {
                parent: currentPath,
                basePath,
                keywords: activeQuery,
                password: folderPwd,
                page: targetPage,
                perPage: 50,
                mediaType,
              },
              controller.signal
            )
          : await listDirectory(
              context.fetch,
              serverUrl,
              token,
              {
                path: currentPath,
                password: folderPwd,
                page: targetPage,
                perPage: 50,
                refresh: Boolean(options?.refresh),
                mediaType,
              },
              controller.signal
            );

        if (controller.signal.aborted) return;
        if (options?.overridePassword) {
          await store.saveFolderPassword(currentPath, options.overridePassword, connectionId);
          if (controller.signal.aborted) return;
          setNeedPassword(false);
          setPwdInput("");
          setPwdError("");
        }
        setItems(prev => (append ? [...prev, ...result.items] : result.items));
        setPage(result.page);
        setHasMore(result.hasMore);
        setOtherFileCount(prev => (append ? prev + result.otherFileCount : result.otherFileCount));
      } catch (caught) {
        if (controller.signal.aborted) return;
        if (caught instanceof OpenListApiError) {
          if (caught.kind === "auth") {
            onAuthExpired();
            return;
          }
          if (caught.kind === "folder_password") {
            setNeedPassword(true);
            setPwdError(options?.overridePassword ? caught.message : "");
            return;
          }
          if (caught.kind === "search_disabled" && useServerSearch) {
            // 服务端未开启索引搜索时自动降级为当前目录文件名筛选
            setLocalFilterMode(true);
            return;
          }
        }
        const message = caught instanceof Error ? caught.message : String(caught);
        if (options?.overridePassword) {
          setPwdError(message);
          return;
        }
        if (append) {
          setLoadMoreError(message);
        } else {
          const kind =
            caught instanceof OpenListApiError &&
            (caught.kind === "offline" || caught.kind === "storage" || caught.kind === "not_found")
              ? caught.kind
              : "api";
          setError({ kind, text: message });
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        if (!controller.signal.aborted) {
          setLoading(false);
          setLoadingMore(false);
          setUnlocking(false);
        }
      }
    },
    [
      serverUrl,
      token,
      connectionId,
      basePath,
      paused,
      currentPath,
      activeQuery,
      localFilterMode,
      mediaType,
      context.fetch,
      store,
      onAuthExpired,
    ]
  );

  useEffect(() => {
    void fetchPage(1, false);
    return () => {
      abortRef.current?.abort();
    };
  }, [fetchPage]);

  useEffect(() => {
    const trimmed = searchDraft.trim();
    if (trimmed === activeQuery) return;
    const timer = setTimeout(() => setActiveQuery(trimmed), 320);
    return () => clearTimeout(timer);
  }, [searchDraft, activeQuery]);

  const navigate = (nextPath: string) => {
    const norm = normalizeDirPath(nextPath);
    setNeedPassword(false);
    setPwdInput("");
    setPwdError("");
    onPathChange(norm);
    store.rememberPath(norm, connectionId);
  };

  const handleUnlockFolder = async () => {
    if (!pwdInput || unlocking) return;
    setUnlocking(true);
    setPwdError("");
    await fetchPage(1, false, { overridePassword: pwdInput });
  };

  const displayedItems = useMemo(() => {
    let base = items;
    if (localFilterMode && activeQuery) {
      const q = activeQuery.toLowerCase();
      base = base.filter(item => item.name.toLowerCase().includes(q));
    }
    return sortOpenListItems(base, sortBy);
  }, [items, localFilterMode, activeQuery, sortBy]);

  const mediaItems = useMemo(() => displayedItems.filter(item => !item.isDir), [displayedItems]);
  const allSelected = mediaItems.length > 0 && mediaItems.every(item => selectedMap.has(item.path));

  const renderListBody = () => {
    if (needPassword) {
      return (
        <div className="ol-center">
          <div className="ol-lock-card">
            <div className="ol-row" style={{ gap: 10 }}>
              <div className="ol-thumb ol-thumb-lock">
                <LockIcon />
              </div>
              <div>
                <div className="ol-state-title" style={{ textAlign: "left" }}>
                  「{baseNameOfPath(currentPath)}」已设置访问密码
                </div>
                <div className="ol-meta" style={{ marginTop: 1 }}>
                  输入密码解锁浏览，解锁后本机加密记住
                </div>
              </div>
            </div>
            <div className="ol-row">
              <div style={{ flex: 1 }}>
                <Input
                  size="sm"
                  type="password"
                  value={pwdInput}
                  onChange={e => {
                    setPwdInput(e.target.value);
                    setPwdError("");
                  }}
                  onKeyDown={e => {
                    if (e.key === "Enter") void handleUnlockFolder();
                  }}
                  placeholder="输入目录访问密码"
                  disabled={unlocking}
                />
              </div>
              <Button
                size="sm"
                variant="primary"
                loading={unlocking}
                disabled={!pwdInput}
                onClick={() => void handleUnlockFolder()}
              >
                解锁
              </Button>
            </div>
            {pwdError && <div style={{ fontSize: 12, color: "var(--tau-danger)" }}>{pwdError}</div>}
            <div className="ol-between">
              <Button size="sm" variant="ghost" onClick={() => navigate(parentOfPath(currentPath))}>
                返回上一级
              </Button>
            </div>
          </div>
        </div>
      );
    }

    if (loading) return <SkeletonRows count={5} />;

    if (error) {
      if (error.kind === "offline") {
        return (
          <div className="ol-center">
            <div className="ol-state-icon ol-state-icon-danger">
              <WifiOffIcon />
            </div>
            <div className="ol-state-title">无法连接到 OpenList 服务</div>
            <p className="ol-state-desc">{error.text}</p>
            <div className="ol-state-actions">
              <Button size="sm" variant="primary" onClick={() => void fetchPage(1, false)}>
                重试连接
              </Button>
              <Button size="sm" variant="secondary" onClick={onOpenSettings}>
                修改服务地址
              </Button>
            </div>
          </div>
        );
      }

      if (error.kind === "storage") {
        return (
          <div className="ol-center">
            <div className="ol-state-icon ol-state-icon-danger">
              <AlertIcon size={18} />
            </div>
            <div className="ol-state-title">该挂载存储暂时无法读取</div>
            <p className="ol-state-desc">{error.text}</p>
            <div className="ol-state-actions">
              <Button
                size="sm"
                variant="primary"
                onClick={() => void fetchPage(1, false, { refresh: true })}
              >
                强制刷新缓存
              </Button>
              {currentPath !== "/" && (
                <Button size="sm" variant="secondary" onClick={() => navigate("/")}>
                  返回根目录
                </Button>
              )}
            </div>
          </div>
        );
      }

      return (
        <div className="ol-center">
          <div className="ol-state-icon ol-state-icon-danger">
            <AlertIcon size={18} />
          </div>
          <div className="ol-state-title">无法加载目录内容</div>
          <p className="ol-state-desc">{error.text}</p>
          <div className="ol-state-actions">
            <Button size="sm" variant="primary" onClick={() => void fetchPage(1, false)}>
              重新加载
            </Button>
            {currentPath !== "/" && (
              <Button size="sm" variant="secondary" onClick={() => navigate("/")}>
                返回根目录
              </Button>
            )}
          </div>
        </div>
      );
    }

    if (displayedItems.length === 0) {
      if (activeQuery) {
        return (
          <div className="ol-center">
            <div className="ol-state-icon">
              <SearchIcon size={18} />
            </div>
            <div className="ol-state-title">没有找到匹配的{mediaLabel}</div>
            <p className="ol-state-desc">
              未找到名称包含“{activeQuery}”的{mediaLabel}文件。
            </p>
            <div className="ol-state-actions">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setSearchDraft("");
                  setActiveQuery("");
                }}
              >
                清空关键词
              </Button>
            </div>
          </div>
        );
      }

      const hasOther = otherFileCount > 0;
      return (
        <div className="ol-center">
          <div className="ol-state-icon">
            <FolderIcon size={18} />
          </div>
          <div className="ol-state-title">
            {hasOther ? `当前目录没有可用${mediaLabel}` : "此目录为空"}
          </div>
          <p className="ol-state-desc">
            {hasOther
              ? `目录内有 ${otherFileCount} 个其他类型文件，已按当前「${mediaLabel}来源」自动过滤。`
              : "该目录下还没有任何文件，可尝试强制刷新缓存或返回上一级。"}
          </p>
          <div className="ol-state-actions">
            {currentPath !== "/" && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => navigate(parentOfPath(currentPath))}
              >
                返回上一级
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void fetchPage(1, false, { refresh: true })}
            >
              强制刷新缓存
            </Button>
          </div>
        </div>
      );
    }

    return (
      <>
        {displayedItems.map(item => (
          <FileRow
            key={item.path}
            item={item}
            mediaType={mediaType}
            multiple={multiple}
            selected={selectedMap.has(item.path)}
            flagged={flaggedPaths.has(item.path)}
            disabled={locked}
            showPath={Boolean(activeQuery && !localFilterMode)}
            onEnterDir={dir => navigate(dir.path)}
            onToggleSelect={(target, shift) => onToggleSelect(target, mediaItems, shift)}
          />
        ))}
      </>
    );
  };

  const renderPagination = () =>
    hasMore &&
    !loading &&
    !error &&
    !needPassword && (
      <div className={`ol-load-more${loadMoreError ? " ol-load-more-err" : ""}`}>
        {loadingMore ? (
          <>
            <Spinner />
            <span>正在加载更多文件…</span>
          </>
        ) : loadMoreError ? (
          <>
            <AlertIcon size={14} />
            <span>加载下一页失败，已选项已保留</span>
            <Button
              size="sm"
              variant="secondary"
              disabled={locked}
              onClick={() => void fetchPage(page + 1, true)}
            >
              重试
            </Button>
          </>
        ) : (
          <>
            <span>当前目录还有更多文件</span>
            <Button
              size="sm"
              variant="secondary"
              disabled={locked}
              onClick={() => void fetchPage(page + 1, true)}
            >
              加载更多
            </Button>
          </>
        )}
      </div>
    );

  return (
    <>
      <div className="ol-tools">
        <div className="ol-tools-search">
          <Input
            size="sm"
            value={searchDraft}
            onChange={e => setSearchDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter") setActiveQuery(searchDraft.trim());
            }}
            placeholder={
              localFilterMode
                ? `筛选当前目录中的${mediaLabel}文件名…`
                : `搜索 OpenList 中的${mediaLabel}文件名…`
            }
            disabled={locked}
          />
        </div>
        <Select
          aria-label="排序方式"
          size="sm"
          className="ol-select-sm"
          value={sortBy}
          options={SORT_OPTIONS}
          disabled={locked}
          onValueChange={setSortBy}
        />
      </div>

      <div className="ol-crumb-bar">
        <div className="ol-crumbs">
          {activeQuery && !localFilterMode ? (
            <span className="ol-crumb-btn ol-crumb-current">全站搜索：“{activeQuery}”</span>
          ) : (
            crumbs.map((crumb, idx) => {
              const isLast = idx === crumbs.length - 1;
              return (
                <span key={crumb.path} className="ol-row" style={{ gap: 2 }}>
                  {idx > 0 && <span className="ol-crumb-sep">/</span>}
                  {isLast ? (
                    <span className="ol-crumb-btn ol-crumb-current">{crumb.name}</span>
                  ) : (
                    <button
                      type="button"
                      className="ol-crumb-btn"
                      disabled={locked}
                      onClick={() => navigate(crumb.path)}
                    >
                      {crumb.name}
                    </button>
                  )}
                </span>
              );
            })
          )}
        </div>

        <div className="ol-row" style={{ gap: 4 }}>
          {activeQuery && (
            <Button
              size="sm"
              variant="ghost"
              disabled={locked}
              onClick={() => {
                setSearchDraft("");
                setActiveQuery("");
              }}
            >
              清空搜索
            </Button>
          )}
          {multiple && mediaItems.length > 0 && !loading && !needPassword && (
            <Button
              size="sm"
              variant="ghost"
              disabled={locked}
              onClick={() => onToggleSelectAll(mediaItems)}
            >
              {allSelected ? "取消全选" : "全选本页"}
            </Button>
          )}
          <button
            type="button"
            className="ol-icon-btn"
            title="强制刷新 OpenList 目录缓存"
            disabled={locked || loading}
            onClick={() => void fetchPage(1, false, { refresh: true })}
          >
            <RefreshIcon />
          </button>
        </div>
      </div>

      {localFilterMode && activeQuery && (
        <div className="ol-banner-wrap">
          <div className="ol-notice ol-notice-warn">
            <div className="ol-notice-left">
              <span className="ol-notice-icon">
                <AlertIcon />
              </span>
              <span>
                当前 OpenList 服务未开启全文索引搜索，已自动切换为按当前目录名称筛选（命中{" "}
                {displayedItems.length} 项）。
              </span>
            </div>
          </div>
        </div>
      )}

      <div className="ol-list">
        {renderListBody()}
        {renderPagination()}
      </div>
    </>
  );
}
