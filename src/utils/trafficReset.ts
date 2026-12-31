import { LONG_TERM_EXPIRE_DAYS, resolveExpireTimestamp } from "@/utils/format";

export interface TrafficResetDisplay {
  label: string;
  title: string;
}

/**
 * 优先按后台显式配置的 `trafficResetDay`（1～31）计算下次月度流量重置；
 * 未设置（0/空）时回退为按到期日期的日号推导，与到期展示共用浏览器时区。
 */
export function getTrafficResetDisplay(
  expiredAt: string | number | null | undefined,
  now: number,
  trafficResetDay?: number | null,
): TrafficResetDisplay | null {
  if (!Number.isFinite(now)) return null;

  const explicitDay =
    typeof trafficResetDay === "number" &&
    Number.isFinite(trafficResetDay) &&
    trafficResetDay >= 1 &&
    trafficResetDay <= 31
      ? Math.floor(trafficResetDay)
      : null;

  let day: number;
  if (explicitDay != null) {
    day = explicitDay;
  } else {
    const timestamp = resolveExpireTimestamp(expiredAt);
    if (timestamp == null) return null;
    if ((timestamp - now) / 86_400_000 > LONG_TERM_EXPIRE_DAYS) return null;
    day = new Date(timestamp).getDate();
  }

  const today = new Date(now);
  const year = today.getFullYear();
  const month = today.getMonth();
  const monthlyDate = (monthIndex: number) =>
    new Date(year, monthIndex, Math.min(day, new Date(year, monthIndex + 1, 0).getDate()));
  let next = monthlyDate(month);
  // 当天整天显示“今日重置”，次日再滚动至下一月。
  if (next.getDate() < today.getDate()) next = monthlyDate(month + 1);
  // 用日历日计算，避免夏令时切换造成 23/25 小时的一天被取整错算。
  const ordinal = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const days = (ordinal(next) - ordinal(today)) / 86_400_000;
  const dateLabel = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-${String(next.getDate()).padStart(2, "0")}`;
  return {
    label: days === 0 ? "今日重置" : `${days}天后重置`,
    title:
      explicitDay != null
        ? `流量重置日：${dateLabel} · 每月${day}日重置（不足该日取月末）`
        : `流量重置日：${dateLabel} · 默认按到期日，每月${day}日重置（不足该日取月末）`,
  };
}
