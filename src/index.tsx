import { definePlugin, type PluginSettingsProps } from "@tau/plugins";
import "./styles.css";
import { messages } from "./i18n";
import { createOpenListAudioInstance, createOpenListVideoInstance } from "./provider";
import { OpenListStore } from "./store";
import { OpenListPluginIcon } from "./ui/icons";
import { createOpenListAudioPicker, createOpenListVideoPicker } from "./ui/OpenListPicker";
import { SettingsView } from "./ui/SettingsView";

declare const __PLUGIN_META__: { id: string; name: string; version: string };

export default definePlugin({
  id: __PLUGIN_META__.id,
  name: __PLUGIN_META__.name,
  version: __PLUGIN_META__.version,
  i18n: messages,
  create: () => ({
    async activate(context) {
      const store = new OpenListStore(context);
      await store.ensureHydrated();
      context.signal.throwIfAborted();

      const providerName = context.i18n.t("provider.name");
      const VideoPicker = createOpenListVideoPicker(store);
      const AudioPicker = createOpenListAudioPicker(store);
      function OpenListSettings({ context: settingsContext }: PluginSettingsProps) {
        return <SettingsView context={settingsContext} store={store} />;
      }

      context.register(
        context.settings.register({
          id: "connection",
          title: context.i18n.t("settings.title"),
          description: context.i18n.t("settings.description"),
          component: OpenListSettings,
        })
      );

      if (context.video) {
        context.register(
          context.video.register({
            id: context.pluginId,
            name: providerName,
            icon: OpenListPluginIcon,
            picker: VideoPicker,
            pickerSize: "lg",
            create: () => createOpenListVideoInstance(store, context.fetch),
          })
        );
      }

      if (context.audio) {
        context.register(
          context.audio.register({
            id: context.pluginId,
            name: providerName,
            icon: OpenListPluginIcon,
            picker: AudioPicker,
            pickerSize: "lg",
            create: () => createOpenListAudioInstance(store, context.fetch),
          })
        );
      }
    },
  }),
});
