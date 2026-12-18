# OpenList

[Source repository](https://github.com/LastKnightCoder/tau-plugin-openlist) · [Download releases](https://github.com/LastKnightCoder/tau-plugin-openlist/releases)

Connect your self-hosted OpenList server to browse videos and audio across all mounted cloud drives, WebDAV shares, and local NAS folders directly from Tau notes, projects, Media Library, whiteboards, and Notebooks.

## Highlights

- **Single connection for both video and audio**: Supports username/password (with 2FA), permanent API token, and guest access; credentials and folder passwords are stored encrypted on this device.
- **Unified multi-storage browsing**: Navigate mounted drives with breadcrumbs, unlock password-protected folders inline, force-refresh directory cache, paginate, and Shift-select multiple files.
- **Search & direct link resolution**: Search across mounts (gracefully falling back to current-folder filtering when server search indexing is disabled) or paste an OpenList URL directly.
- **Flexible playback & sidecar subtitles**: Choose between direct streaming and OpenList server proxying, with automatic sibling `.srt` / `.vtt` subtitle loading for videos.

## Connection and playback

- Requires Tau desktop 0.77.0 or mobile 0.12.18 or later. Connect in Settings › Plugins › OpenList, or directly in a media picker.
- Password authentication uses hash login, including servers that only expose that endpoint. API tokens and folder passwords stay in encrypted local storage.
- Saved media belongs to its server and account directory. Reconnect to the original server and account to play it after switching connections. Reconnect older configurations without ownership information and add older unbound media again.
- For storage that requires Cookie or Referer headers, enable web proxy for the mount in OpenList before choosing server proxy playback. This option respects server proxy permissions.
- Sidecar subtitles support UTF-8, UTF-16 with a BOM, and GBK. When related subtitles are absent, the plugin checks all directory pages.
