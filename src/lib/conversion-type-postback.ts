import { normalizeStatus } from "./conversion";
import { normalizeConversionStatus, type ConversionType } from "./settings-defaults";

/** Match the stored conversion_type; unknown legacy types keep their existing Source delivery behavior. */
export function sourcePostbackEnabled(status: string | undefined, types: ConversionType[]): boolean {
  const mapped = types.some((type) => type.id === status) ? status : normalizeConversionStatus(status, types);
  const typeId = types.some((type) => type.id === mapped) ? mapped : normalizeStatus(mapped).conversion_type;
  return types.find((type) => type.id === typeId)?.sendPostback !== false;
}
