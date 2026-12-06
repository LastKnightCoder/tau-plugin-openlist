import {
  formatBytes,
  formatDate,
  type OpenListFileItem,
  type OpenListMediaKind,
} from "../types";
import {
  AlertIcon,
  AudioIcon,
  CheckIcon,
  ChevronRightIcon,
  FolderIcon,
  MountIcon,
  VideoIcon,
} from "./icons";

export function SkeletonRows({ count = 5 }: { count?: number }) {
  return (
    <>
      {Array.from({ length: count }).map((_, idx) => (
        <div key={idx} className="ol-skel-row">
          <div className="ol-skel" style={{ width: 30, height: 30, borderRadius: 7 }} />
          <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
            <div className="ol-skel" style={{ height: 13, width: `${54 + ((idx * 11) % 30)}%` }} />
            <div className="ol-skel" style={{ height: 10, width: "28%" }} />
          </div>
          <div className="ol-skel" style={{ width: 58, height: 11 }} />
          <div className="ol-skel" style={{ width: 16, height: 16, borderRadius: 4 }} />
        </div>
      ))}
    </>
  );
}

export interface FileRowProps {
  item: OpenListFileItem;
  mediaType: OpenListMediaKind;
  multiple: boolean;
  selected: boolean;
  flagged?: boolean;
  disabled?: boolean;
  showPath?: boolean;
  onEnterDir?: (item: OpenListFileItem) => void;
  onToggleSelect?: (item: OpenListFileItem, shiftKey: boolean) => void;
}

export function FileRow({
  item,
  mediaType,
  multiple,
  selected,
  flagged = false,
  disabled = false,
  showPath = false,
  onEnterDir,
  onToggleSelect,
}: FileRowProps) {
  if (item.isDir) {
    return (
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        className={`ol-file-row${disabled ? " ol-disabled" : ""}`}
        onClick={() => !disabled && onEnterDir?.(item)}
        onKeyDown={e => {
          if (!disabled && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            onEnterDir?.(item);
          }
        }}
      >
        <div className={`ol-thumb ${item.isMount ? "ol-thumb-mount" : "ol-thumb-folder"}`}>
          {item.isMount ? <MountIcon /> : <FolderIcon />}
        </div>
        <div className="ol-file-main">
          <div className="ol-file-name" title={item.name}>
            {item.name}
          </div>
          <div className="ol-file-meta">
            <span>{item.isMount ? "挂载存储" : "文件夹"}</span>
          </div>
        </div>
        <div className="ol-file-right">
          {item.modified > 0 && <span>{formatDate(item.modified)}</span>}
          <span className="ol-end-slot">
            <ChevronRightIcon />
          </span>
        </div>
      </div>
    );
  }

  const thumbCls = flagged
    ? "ol-thumb ol-thumb-danger"
    : mediaType === "audio"
      ? "ol-thumb ol-thumb-audio"
      : "ol-thumb";

  return (
    <div
      role={multiple ? "checkbox" : "radio"}
      aria-checked={selected}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : 0}
      className={`ol-file-row${flagged ? " ol-flagged" : selected ? " ol-selected" : ""}${disabled ? " ol-disabled" : ""}`}
      onClick={e => {
        if (!disabled) onToggleSelect?.(item, e.shiftKey);
      }}
      onKeyDown={e => {
        if (!disabled && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onToggleSelect?.(item, e.shiftKey);
        }
      }}
    >
      <div className={thumbCls}>
        {flagged ? (
          <AlertIcon />
        ) : mediaType === "audio" ? (
          <AudioIcon />
        ) : (
          <VideoIcon />
        )}
      </div>

      <div className="ol-file-main">
        <div className="ol-file-name" title={item.name}>
          {item.name}
        </div>
        <div className="ol-file-meta">
          {item.size > 0 && <span>{formatBytes(item.size)}</span>}
          {item.hasSubtitle && mediaType === "video" && !flagged && (
            <span className="ol-badge">含字幕</span>
          )}
          {showPath && item.parentPath && <span>· {item.parentPath}</span>}
          {flagged && <span style={{ color: "var(--tau-danger)" }}>· 源文件不可用或已移动</span>}
        </div>
      </div>

      <div className="ol-file-right">
        {flagged && <span className="ol-badge ol-badge-danger">异常项</span>}
        {item.modified > 0 && <span>{formatDate(item.modified)}</span>}
        <span className="ol-end-slot">
          <span
            className={`ol-check${multiple ? "" : " ol-check-radio"}${selected ? " ol-check-on" : ""}`}
          >
            {selected && <CheckIcon />}
          </span>
        </span>
      </div>
    </div>
  );
}
