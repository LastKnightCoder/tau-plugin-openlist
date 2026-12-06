import { useMemo, useState } from "react";
import { Button, Select, SettingRow, Spinner, Switch } from "@tau/ui";
import type { PluginContext } from "@tau/plugins";
import { useOpenListStore, type OpenListStore } from "../store";
import { formatAuthModeLabel, formatRoleLabel, OpenListApiError } from "../types";
import { ConnectForm } from "./ConnectForm";
import { AlertIcon, LockIcon, RefreshIcon, ServerIcon, WifiOffIcon } from "./icons";
import { buildRootPathOptions, STREAM_MODE_OPTIONS } from "./options";

export interface SettingsViewProps {
  context: PluginContext;
  store: OpenListStore;
}

export function SettingsView({ context, store }: SettingsViewProps) {
  const snapshot = useOpenListStore(store);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [reauthOpen, setReauthOpen] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [offlineError, setOfflineError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const rootOptions = useMemo(
    () => buildRootPathOptions(snapshot.profile?.mounts ?? [], snapshot.prefs.rootPath),
    [snapshot.profile?.mounts, snapshot.prefs.rootPath]
  );

  if (!snapshot.hydrated) {
    return (
      <div className="ol-row" style={{ padding: "12px 0", color: "var(--tau-ink-3)" }}>
        <Spinner />
        <span>正在读取 OpenList 配置…</span>
      </div>
    );
  }

  const { connStatus, serverUrl, authMode, profile, prefs } = snapshot;

  const handleTest = async () => {
    setVerifying(true);
    setFeedback(null);
    setOfflineError(null);
    try {
      await store.verifyConnection(context.signal);
      if (!context.signal.aborted) {
        setFeedback({ kind: "ok", text: "连接测试通过，已同步挂载目录" });
      }
    } catch (caught) {
      if (context.signal.aborted) return;
      const msg = caught instanceof Error ? caught.message : String(caught);
      if (caught instanceof OpenListApiError && caught.kind === "offline") {
        setOfflineError(msg);
      } else {
        setFeedback({ kind: "error", text: msg });
      }
    } finally {
      if (!context.signal.aborted) setVerifying(false);
    }
  };

  const handleDisconnect = async () => {
    try {
      await store.disconnect();
      setFeedback(null);
    } catch {
      setFeedback({ kind: "error", text: "连接已停用，但本机配置未完全清除，请重试断开连接。" });
    } finally {
      setConfirmDisconnect(false);
      setReauthOpen(false);
      setOfflineError(null);
    }
  };

  const renderConnectionSection = () => {
    if (connStatus === "unconfigured") {
      return (
        <ConnectForm
          context={context}
          store={store}
          onSuccess={() => setFeedback({ kind: "ok", text: "已成功连接 OpenList 服务" })}
        />
      );
    }

    if (connStatus === "auth-expired" || offlineError) {
      const isOffline = Boolean(offlineError);
      return (
        <div className="ol-card">
          <div className="ol-server-top">
            <div className="ol-server-ident">
              <div
                className={`ol-server-icon ${isOffline ? "ol-server-icon-danger" : "ol-server-icon-warn"}`}
              >
                {isOffline ? <WifiOffIcon /> : <LockIcon size={17} />}
              </div>
              <div>
                <div className="ol-row" style={{ flexWrap: "wrap", gap: 6 }}>
                  <span className="ol-host ol-mono">{serverUrl}</span>
                  <span className="ol-badge ol-badge-danger">
                    <span className="ol-dot" />
                    {isOffline ? "服务不可达" : "认证已失效"}
                  </span>
                </div>
                <div className="ol-meta">服务地址与偏好设置已保留</div>
              </div>
            </div>
            <div className="ol-row">
              {isOffline ? (
                <Button
                  size="sm"
                  variant="primary"
                  loading={verifying}
                  loadingText="重试中…"
                  onClick={() => void handleTest()}
                >
                  重试连接
                </Button>
              ) : (
                <Button size="sm" variant="primary" onClick={() => setReauthOpen(prev => !prev)}>
                  {reauthOpen ? "收起" : "重新验证凭证"}
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setConfirmDisconnect(true)}>
                断开连接
              </Button>
            </div>
          </div>

          <div className={`ol-notice ${isOffline ? "ol-notice-danger" : "ol-notice-warn"}`}>
            <div className="ol-notice-left">
              <span className="ol-notice-icon">
                <AlertIcon />
              </span>
              <span>
                {isOffline
                  ? offlineError
                  : "当前登录会话或访问令牌已失效，请重新登录或更换有效令牌以恢复浏览和播放。"}
              </span>
            </div>
          </div>

          {!isOffline && reauthOpen && (
            <ConnectForm
              context={context}
              store={store}
              initialServerUrl={serverUrl}
              initialAuthMode={authMode}
              hideServerUrl
              compact
              submitLabel="验证并恢复"
              onSuccess={() => {
                setReauthOpen(false);
                setFeedback({ kind: "ok", text: "已恢复 OpenList 连接" });
              }}
            />
          )}

          {confirmDisconnect && (
            <div className="ol-notice ol-notice-danger">
              <div className="ol-notice-left">
                <span className="ol-notice-icon">
                  <AlertIcon />
                </span>
                <span>确认断开当前 OpenList 服务连接？重新连接前无法播放已添加的媒体。</span>
              </div>
              <div className="ol-row" style={{ flexShrink: 0 }}>
                <Button size="sm" variant="secondary" onClick={() => setConfirmDisconnect(false)}>
                  取消
                </Button>
                <Button size="sm" variant="danger" onClick={() => void handleDisconnect()}>
                  确认断开
                </Button>
              </div>
            </div>
          )}
        </div>
      );
    }

    const roleLabel = formatRoleLabel(profile?.role ?? 0, authMode);
    const mounts = profile?.mounts ?? [];

    return (
      <div className="ol-card">
        <div className="ol-server-top">
          <div className="ol-server-ident">
            <div className="ol-server-icon">
              <ServerIcon />
            </div>
            <div>
              <div className="ol-row" style={{ flexWrap: "wrap", gap: 6 }}>
                <span className="ol-host ol-mono">{serverUrl}</span>
                <span className="ol-badge">
                  {roleLabel}
                  {profile?.username ? ` · ${profile.username}` : ""}
                </span>
                <span className="ol-badge ol-badge-ok">
                  <span className="ol-dot" />
                  已连接
                </span>
              </div>
              <div className="ol-meta">
                {profile?.version ? `OpenList ${profile.version} · ` : ""}
                认证方式：{formatAuthModeLabel(authMode)} · 视频与音频共用
              </div>
            </div>
          </div>
          {!confirmDisconnect && (
            <div className="ol-row">
              <Button
                size="sm"
                variant="secondary"
                loading={verifying}
                loadingText="测试中…"
                onClick={() => void handleTest()}
              >
                {!verifying && <RefreshIcon size={13} />}
                <span>测试连接</span>
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmDisconnect(true)}>
                断开连接
              </Button>
            </div>
          )}
        </div>

        {mounts.length > 0 && (
          <div className="ol-chips">
            <span style={{ fontSize: 11.5, color: "var(--tau-ink-3)" }}>可见挂载：</span>
            {mounts.slice(0, 8).map(name => (
              <span key={name} className="ol-badge">
                {name}
              </span>
            ))}
            {mounts.length > 8 && <span className="ol-badge">+{mounts.length - 8}</span>}
          </div>
        )}

        {confirmDisconnect && (
          <div className="ol-notice ol-notice-danger">
            <div className="ol-notice-left">
              <span className="ol-notice-icon">
                <AlertIcon />
              </span>
              <div>
                <strong>确认断开当前 OpenList 服务连接？</strong>
                <br />
                已创建的视频和音频笔记不会被删除，但重新连接前将无法播放 OpenList 中的媒体文件。
              </div>
            </div>
            <div className="ol-row" style={{ flexShrink: 0 }}>
              <Button size="sm" variant="secondary" onClick={() => setConfirmDisconnect(false)}>
                取消
              </Button>
              <Button size="sm" variant="danger" onClick={() => void handleDisconnect()}>
                确认断开
              </Button>
            </div>
          </div>
        )}

        {feedback && !confirmDisconnect && (
          <div
            className="ol-meta"
            style={{
              marginTop: 0,
              color: feedback.kind === "error" ? "var(--tau-danger)" : "var(--tau-ok)",
            }}
          >
            {feedback.text}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="ol-stack">
      {renderConnectionSection()}
      {connStatus === "unconfigured" && feedback?.kind === "error" && (
        <div className="ol-notice ol-notice-danger">
          <span>{feedback.text}</span>
          <Button size="sm" variant="secondary" onClick={() => void handleDisconnect()}>
            重试清除
          </Button>
        </div>
      )}

      <div className="ol-setting-group">
        <SettingRow
          title="默认起始目录"
          description="选片弹窗默认打开的路径；若挂载目录较多可直接定位到常用学习目录。"
        >
          <Select
            aria-label="默认起始目录"
            size="sm"
            className="ol-select-md"
            value={prefs.rootPath}
            options={rootOptions}
            onValueChange={rootPath => void store.updatePrefs({ rootPath })}
          />
        </SettingRow>

        <SettingRow
          title="播放地址策略"
          description="直链优先直接播放网盘源地址；若网盘限制直链可改为经 OpenList 服务中转。"
        >
          <Select
            aria-label="播放地址策略"
            size="sm"
            className="ol-select-md"
            value={prefs.streamMode}
            options={STREAM_MODE_OPTIONS}
            onValueChange={streamMode => void store.updatePrefs({ streamMode })}
          />
        </SettingRow>

        <SettingRow
          title="自动匹配同目录字幕"
          description="打开视频时自动查找同名 .srt / .vtt 外挂字幕，无需手动导入。"
        >
          <Switch
            aria-label="自动匹配同目录字幕"
            checked={prefs.autoSubtitle}
            onCheckedChange={autoSubtitle => void store.updatePrefs({ autoSubtitle })}
          />
        </SettingRow>

        <SettingRow
          title="记住上次浏览目录"
          description="再次打开选片弹窗时自动回到上次停留的挂载目录。"
        >
          <Switch
            aria-label="记住上次浏览目录"
            checked={prefs.rememberDir}
            onCheckedChange={rememberDir => void store.updatePrefs({ rememberDir })}
          />
        </SettingRow>
      </div>
    </div>
  );
}
