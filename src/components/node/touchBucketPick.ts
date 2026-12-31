/**
 * 触屏点选延迟/丢包柱子的共用口径。
 * 柱子的数值原来只有鼠标 hover 能看，触屏上 supportsFineHover() 恒为 false；
 * 统一在按下时按整条宽度定位对应柱子，支持手指按住横滑切换，抬手后保留 2.5 秒自动收起。
 */
export const TOUCH_BUCKET_HOLD_MS = 2_500;

export function resolveTouchBucketIndex(
  clientX: number,
  rect: { left: number; width: number },
  count: number,
): number | null {
  if (count <= 0 || rect.width <= 0) return null;
  const ratio = (clientX - rect.left) / rect.width;
  return Math.max(0, Math.min(count - 1, Math.floor(ratio * count)));
}
