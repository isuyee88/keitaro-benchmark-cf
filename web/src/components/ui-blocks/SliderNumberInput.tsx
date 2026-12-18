/**
 * @module web/src/components/ui-blocks/SliderNumberInput
 * Synchronized Mantine NumberInput + Slider control for bounded numeric parameters (e.g. Flow weights).
 */
import { NumberInput, Slider, type MantineSize } from "@mantine/core";

/** Props for {@link SliderNumberInput}. */
export interface SliderNumberInputProps {
  /** Current numeric value. */
  value: number;
  /** Called with the clamped numeric value when either input or slider changes. */
  onChange: (value: number) => void;
  /** Accessible label applied to the numeric input (slider thumb uses `${ariaLabel} slider`). */
  ariaLabel: string;
  min?: number;
  max?: number;
  step?: number;
  size?: MantineSize;
  disabled?: boolean;
  className?: string;
  testId?: string;
  sliderTestId?: string;
}

function clampValue(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * Combines a Mantine `NumberInput` and `Slider` with two-way controlled synchronization.
 * Keeps the numeric input at the top of the container so row-alignment contracts remain intact.
 */
export function SliderNumberInput({
  value,
  onChange,
  ariaLabel,
  min = 0,
  max = 10000,
  step = 1,
  size = "sm",
  disabled = false,
  className,
  testId,
  sliderTestId,
}: SliderNumberInputProps) {
  const safeValue = clampValue(value, min, max);

  const handleNumberChange = (next: string | number) => {
    if (typeof next === "number" && Number.isFinite(next)) {
      onChange(clampValue(next, min, max));
    } else if (next === "") {
      onChange(min);
    }
  };

  const handleSliderChange = (next: number) => {
    onChange(clampValue(next, min, max));
  };

  return (
    <div className={`flex flex-col gap-1.5 ${className ?? "w-24"}`.trim()}>
      <NumberInput
        aria-label={ariaLabel}
        data-testid={testId}
        min={min}
        max={max}
        step={step}
        size={size}
        disabled={disabled}
        value={safeValue}
        onChange={handleNumberChange}
        hideControls
        className="w-full"
      />
      <Slider
        aria-label={`${ariaLabel} slider`}
        thumbLabel={`${ariaLabel} slider`}
        data-testid={sliderTestId}
        min={min}
        max={max}
        step={step}
        size="xs"
        disabled={disabled}
        value={safeValue}
        onChange={handleSliderChange}
        label={null}
      />
    </div>
  );
}
