/**
 * @module web/src/pages/settings/PostbackSettings
 * Main-workspace Settings page for Postback URL, key, and parameter aliases (#1651 PR-3).
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { PostbackPanelBody } from "../../components/PostbackModal";
import type { PostbackAliases, PostbackSettings as PostbackSettingsValue } from "../../lib/settings";
import { SettingsShell } from "./SettingsShell";

export default function PostbackSettings({
  initial,
  postbackPath,
  postbackKey,
  onSave,
  saving,
  saved,
  error,
}: {
  initial: PostbackSettingsValue;
  postbackPath: string;
  postbackKey: string;
  onSave: (v: PostbackSettingsValue) => void;
  saving: boolean;
  saved: boolean;
  error: string | null;
}) {
  const { t } = useTranslation();
  const [aliases, setAliases] = useState<PostbackAliases>(initial.aliases);
  const [draftTexts, setDraftTexts] = useState<Record<string, string>>({});

  const [prevInitial, setPrevInitial] = useState(initial);
  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setAliases(initial.aliases);
  }

  const pendingAliasText = Object.values(draftTexts).some((value) => value.trim().length > 0);
  const dirty = pendingAliasText || JSON.stringify(aliases) !== JSON.stringify(initial.aliases);
  const setAliasDraft = (label: string, value: string) =>
    setDraftTexts((current) => (current[label] === value ? current : { ...current, [label]: value }));

  const url = typeof window !== "undefined" ? `${window.location.origin}${postbackPath}` : postbackPath;

  return (
    <SettingsShell
      title={t("postback.title")}
      pageId="postback"
      help={t("settings.shell.help", { defaultValue: "Help" })}
      helpTopic="settings"
      dirty={dirty}
      saving={saving}
      saved={saved}
      error={error}
      wide
      onSave={() => onSave({ aliases })}
    >
      <PostbackPanelBody
        url={url}
        keyValue={postbackKey}
        aliases={aliases}
        onAliasesChange={setAliases}
        onDraftChange={setAliasDraft}
        error={null}
      />
    </SettingsShell>
  );
}
