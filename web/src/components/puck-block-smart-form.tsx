/**
 * @module web/src/components/puck-block-smart-form
 * Puck editor block registration for Smart Form (Multi-Step Wizard + Conditional Logic + Calculated Fields) (#1686).
 */
import type { ComponentConfig } from "@puckeditor/core";
import { normalizeSmartFormProps } from "../../../shared/smart-form-schema";
import { BlockShell, defaultsFor, ENABLED_FIELD, labelFor } from "./puck-block-shared";
import SmartFormPreview from "./SmartFormPreview";

export function buildSmartFormBlock(accent: string): ComponentConfig {
  return {
    label: labelFor("smart_form"),
    defaultProps: defaultsFor("smart_form"),
    fields: {
      enabled: ENABLED_FIELD,
      title: { type: "text", label: "表单标题" },
      subtitle: { type: "textarea", label: "副标题" },
      submitLabel: { type: "text", label: "提交按钮文案" },
      submitActionUrl: { type: "text", label: "提交跳转链接" },
      showProgressBar: {
        type: "radio",
        label: "显示进度条",
        options: [
          { label: "显示", value: true },
          { label: "隐藏", value: false },
        ],
      },
      stepsJson: { type: "textarea", label: "步骤与字段配置 (JSON)" },
      rulesJson: { type: "textarea", label: "条件分支规则 (JSON)" },
    },
    render: (props: Record<string, unknown>) => {
      const config = normalizeSmartFormProps(props);
      return (
        <BlockShell type="smart_form" enabled={props.enabled !== false} accent={accent}>
          <SmartFormPreview config={config} accent={accent} />
        </BlockShell>
      );
    },
  };
}
