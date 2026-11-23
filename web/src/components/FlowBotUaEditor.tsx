/**
 * Flow 级自定义 Bot UA 模式编辑器（#440）
 *
 * 独立表格，添加、编辑、删除和启停 Flow 级 UA 字面规则。
 */
import { useState, useEffect } from "react";

interface BotUaPattern {
  pattern: string;
  enabled: boolean;
  comment: string;
}

interface FlowBotUaEditorProps {
  value: string | null | undefined; // JSON 文本、null 或空字符串（都表示无模式）
  onChange: (value: string | null) => void;
  active: boolean; // 当前 tab 是否激活
}

export default function FlowBotUaEditor({ value, onChange, active }: FlowBotUaEditorProps) {
  const [patterns, setPatterns] = useState<BotUaPattern[]>([]);
  const [parseError, setParseError] = useState<string | null>(null);

  // value 变化时解析并更新 patterns。
  // #440：props.value 来自服务端已保存数据，patterns 为本地编辑态（未保存前可编辑）。
  // 豁免 set-state-in-effect：此处同步 setState 将外部数据源（服务端 JSON）加载为本地编辑态，
  // 属于"从外部系统同步状态到 React"的正当场景（React 文档允许的模式之一）。
  useEffect(() => {
    if (!value || value === "") {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPatterns([]);
      setParseError(null);
      return;
    }
    try {
      const parsed = JSON.parse(value) as BotUaPattern[];
      if (!Array.isArray(parsed)) throw new Error("Must be an array");
      setPatterns(parsed);
      setParseError(null);
    } catch (e) {
      setParseError(e instanceof Error ? e.message : String(e));
      setPatterns([]);
    }
  }, [value]); // 依赖 value 字符串，不是解析后的数组

  // 提交编辑
  const commitPatterns = (newPatterns: BotUaPattern[]) => {
    setPatterns(newPatterns);
    if (newPatterns.length === 0) {
      onChange(null); // 空数组存为 NULL，节省空间
    } else {
      onChange(JSON.stringify(newPatterns));
    }
  };

  const addPattern = () => {
    commitPatterns([...patterns, { pattern: "", enabled: true, comment: "" }]);
  };

  const updatePattern = (index: number, field: keyof BotUaPattern, val: string | boolean) => {
    commitPatterns(patterns.map((p, i) => (i === index ? { ...p, [field]: val } : p)));
  };

  const removePattern = (index: number) => {
    commitPatterns(patterns.filter((_, i) => i !== index));
  };

  if (!active) return null;

  return (
    <div className="space-y-4" data-testid="flow-bot-ua-editor">
      <div className="text-sm text-gray-400">
        <p className="mb-2">
          Mark matching User-Agents as bots in this Flow’s reporting. This does not change routing or click cost.
        </p>
        <p>
          Use case-insensitive ASCII text, up to eight alternatives separated by |, and optional ^ or $ anchors. Escape
          punctuation such as a literal dot (\.). Unsupported legacy rules are ignored; revise them before enabling or
          saving changes to the rule list.
        </p>
      </div>

      {parseError && (
        <div className="rounded bg-red-500/10 p-3 text-sm text-red-400" role="alert">
          Failed to parse existing patterns: {parseError}
        </div>
      )}

      <div className="space-y-3">
        {patterns.map((pat, idx) => (
          <div
            key={idx}
            data-testid={`bot-ua-row-${idx}`}
            className="flex items-start gap-2 rounded border border-gray-700 bg-gray-800/50 p-3"
          >
            <div className="flex items-center">
              <input
                type="checkbox"
                checked={pat.enabled}
                onChange={(e) => updatePattern(idx, "enabled", e.target.checked)}
                className="h-4 w-4"
                data-testid={`bot-ua-enabled-${idx}`}
                aria-label={`Enable pattern ${idx + 1}`}
              />
            </div>
            <div className="flex-1 space-y-2">
              <input
                type="text"
                value={pat.pattern}
                onChange={(e) => updatePattern(idx, "pattern", e.target.value)}
                placeholder="UA text (e.g. qa-runner|testagent/)"
                className="tc-input w-full font-mono text-sm"
                data-testid={`bot-ua-pattern-${idx}`}
                aria-label={`Pattern ${idx + 1}`}
              />
              <input
                type="text"
                value={pat.comment}
                onChange={(e) => updatePattern(idx, "comment", e.target.value)}
                placeholder="Comment (optional)"
                className="tc-input w-full text-sm"
                data-testid={`bot-ua-comment-${idx}`}
                aria-label={`Comment ${idx + 1}`}
              />
            </div>
            <button
              type="button"
              onClick={() => removePattern(idx)}
              className="tc-btn-sm text-red-400 hover:text-red-300"
              aria-label={`Remove pattern ${idx + 1}`}
            >
              Remove
            </button>
          </div>
        ))}
      </div>

      <button type="button" onClick={addPattern} className="tc-btn" data-testid="add-bot-ua-pattern">
        Add Pattern
      </button>

      {patterns.length > 0 && (
        <div className="rounded bg-blue-500/10 p-3 text-sm text-blue-300">
          {patterns.filter((p) => p.enabled).length} enabled pattern(s),{" "}
          {patterns.length - patterns.filter((p) => p.enabled).length} disabled.
        </div>
      )}
    </div>
  );
}
