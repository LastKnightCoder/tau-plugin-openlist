import { useEffect, useRef, useState } from "react";
import { Button, Input, Segmented } from "@tau/ui";
import type { PluginContext } from "@tau/plugins";
import type { OpenListStore } from "../store";
import type { OpenListAuthMode } from "../types";
import { AlertIcon } from "./icons";

export interface ConnectFormProps {
  context: PluginContext;
  store: OpenListStore;
  initialServerUrl?: string;
  initialAuthMode?: OpenListAuthMode;
  hideServerUrl?: boolean;
  compact?: boolean;
  badgeText?: string;
  submitLabel?: string;
  onSuccess?: () => void;
  onOpenSettings?: () => void;
}

export function ConnectForm({
  context,
  store,
  initialServerUrl = "",
  initialAuthMode = "password",
  hideServerUrl = false,
  compact = false,
  badgeText = "视频 · 音频通用",
  submitLabel = "测试并连接",
  onSuccess,
  onOpenSettings,
}: ConnectFormProps) {
  const [serverUrl, setServerUrl] = useState(initialServerUrl);
  const [authMode, setAuthMode] = useState<OpenListAuthMode>(initialAuthMode);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showOtp, setShowOtp] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  const handleSubmit = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await store.connect(
        {
          serverUrl: hideServerUrl ? initialServerUrl : serverUrl,
          authMode,
          username,
          password,
          otpCode: showOtp ? otpCode : undefined,
          token,
        },
        controller.signal
      );
      if (context.signal.aborted || controller.signal.aborted) return;
      setPassword("");
      setOtpCode("");
      setToken("");
      onSuccess?.();
    } catch (caught) {
      if (context.signal.aborted || controller.signal.aborted) return;
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (!context.signal.aborted && !controller.signal.aborted) setBusy(false);
    }
  };

  return (
    <div className={compact ? "ol-stack-sm" : "ol-card"}>
      {!hideServerUrl && (
        <div className="ol-field">
          <label className="ol-field-label">OpenList 服务地址</label>
          <Input
            size="sm"
            value={serverUrl}
            onChange={e => {
              setServerUrl(e.target.value);
              setError("");
            }}
            placeholder="https://pan.example.com 或 http://127.0.0.1:5244"
            disabled={busy}
          />
        </div>
      )}

      <div className="ol-between" style={{ flexWrap: "wrap" }}>
        <Segmented
          label="OpenList 认证方式"
          size="sm"
          value={authMode}
          disabled={busy}
          onValueChange={next => {
            setAuthMode(next);
            setError("");
          }}
        >
          <Segmented.Item value="password" label="账号密码" />
          <Segmented.Item value="token" label="访问令牌" />
          <Segmented.Item value="guest" label="游客访问" />
        </Segmented>
        {badgeText && <span className="ol-badge">{badgeText}</span>}
      </div>

      {authMode === "password" && (
        <>
          <div className="ol-grid-2">
            <div className="ol-field">
              <label className="ol-field-label">用户名</label>
              <Input
                size="sm"
                value={username}
                onChange={e => {
                  setUsername(e.target.value);
                  setError("");
                }}
                placeholder="如 admin"
                disabled={busy}
              />
            </div>
            <div className="ol-field">
              <label className="ol-field-label">密码</label>
              <Input
                size="sm"
                type="password"
                value={password}
                onChange={e => {
                  setPassword(e.target.value);
                  setError("");
                }}
                onKeyDown={e => {
                  if (e.key === "Enter" && !showOtp) void handleSubmit();
                }}
                placeholder="输入账号密码"
                disabled={busy}
              />
            </div>
          </div>
          {showOtp ? (
            <div className="ol-field" style={{ maxWidth: 220 }}>
              <label className="ol-field-label">两步验证码（2FA）</label>
              <Input
                size="sm"
                value={otpCode}
                onChange={e => {
                  setOtpCode(e.target.value);
                  setError("");
                }}
                onKeyDown={e => {
                  if (e.key === "Enter") void handleSubmit();
                }}
                placeholder="6 位动态验证码"
                disabled={busy}
              />
            </div>
          ) : (
            <div>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setShowOtp(true)}>
                + 已开启两步验证（填写 2FA）
              </Button>
            </div>
          )}
        </>
      )}

      {authMode === "token" && (
        <div className="ol-field">
          <label className="ol-field-label">访问令牌</label>
          <Input
            size="sm"
            type="password"
            value={token}
            onChange={e => {
              setToken(e.target.value);
              setError("");
            }}
            onKeyDown={e => {
              if (e.key === "Enter") void handleSubmit();
            }}
            placeholder="粘贴 OpenList 管理后台 › 设置 › 其他 中的令牌"
            disabled={busy}
          />
          <span className="ol-field-hint">
            适合已开启两步验证或长期免重登的场景，凭据仅加密保存在本机。
          </span>
        </div>
      )}

      {authMode === "guest" && (
        <div className="ol-notice">
          <div className="ol-notice-left">
            <span className="ol-notice-icon">
              <AlertIcon />
            </span>
            <span>游客模式仅可浏览 OpenList 中对游客开放的公开目录，无需填写账号或令牌。</span>
          </div>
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

      <div className="ol-between">
        <div>
          {onOpenSettings && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={onOpenSettings}>
              去插件设置
            </Button>
          )}
        </div>
        <Button
          size="sm"
          variant="primary"
          loading={busy}
          loadingText="正在测试连接…"
          onClick={() => void handleSubmit()}
        >
          {submitLabel}
        </Button>
      </div>
    </div>
  );
}
