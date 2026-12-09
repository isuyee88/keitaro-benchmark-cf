import React, { type ReactNode } from "react";

import { Button } from "@mantine/core";

export interface CursorPagerProps {
  onPrevious: () => void;
  onNext: () => void;
  previousDisabled: boolean;
  nextDisabled: boolean;
  /** 按钮可见文本（默认 "Previous page" / "Next page"）。 */
  textPrevious?: string;
  textNext?: string;
  /** 可选的 aria-label 覆盖（「以文案为名」与「以无障标识为名」两种 e2e 契约均可满足）。 */
  ariaPrevious?: string;
  ariaNext?: string;
  /** 渲染在两个按钮之间（例如当前页指示）。 */
  separator?: ReactNode;
}

/**
 * #1148 分页统一：共享的「上一页/下一页」游标分页对（cursor pagination），供没有总页数的
 * 游标型列表复用（maintenance/Logs、maintenance/S2SLogs）。旧实现两处手写重复；此原语只
 * 负责按钮对 + 禁用/无障语义，标签与分隔内容由调用方原样传入，各页 e2e 契约保持不变。
 */
export default function CursorPager({
  onPrevious,
  onNext,
  previousDisabled,
  nextDisabled,
  textPrevious = "Previous page",
  textNext = "Next page",
  ariaPrevious,
  ariaNext,
  separator,
}: CursorPagerProps) {
  return (
    <>
      <Button
        size="xs"
        variant="default"
        type="button"
        disabled={previousDisabled}
        aria-label={ariaPrevious}
        onClick={onPrevious}
      >
        {textPrevious}
      </Button>
      {separator}
      <Button size="xs" variant="default" type="button" disabled={nextDisabled} aria-label={ariaNext} onClick={onNext}>
        {textNext}
      </Button>
    </>
  );
}
