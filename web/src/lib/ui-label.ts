// #474：实体列表的 chrome 与标签统一走 i18n。
// entity-ui 里的英文常量是「源文案」，展示时经 L() 查 `ui.<源文案>`；
// 未翻译时回落英文本身，保证 en-US 与缺词条时都不崩。
import i18n from "./i18n";

export const L = (text: string): string => i18n.t(`ui.${text}`, { defaultValue: text });
