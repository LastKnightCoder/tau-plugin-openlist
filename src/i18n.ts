import { defineI18n } from "@tau/plugins";

export const messages = defineI18n({
  fallbackLocale: "zh-CN",
  resources: {
    "zh-CN": {
      "provider.name": "OpenList",
      "settings.title": "服务连接与播放偏好",
      "settings.description":
        "连接一次即可在任意视频或音频入口访问所有可见挂载目录，偏好设置自动保存。",
    },
    "zh-TW": {
      "provider.name": "OpenList",
      "settings.title": "服務連接與播放偏好",
      "settings.description":
        "連接一次即可在任意影片或音訊入口存取所有可見掛載目錄，偏好設定自動儲存。",
    },
    "en-US": {
      "provider.name": "OpenList",
      "settings.title": "Server Connection & Playback Preferences",
      "settings.description":
        "Connect once to browse all visible mounts from both Video and Audio pickers. Preference changes save automatically.",
    },
  },
});
