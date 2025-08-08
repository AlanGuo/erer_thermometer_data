/**
 * 时间周期相关工具函数
 */

/**
 * 获取时间间隔的秒数
 * @param timeframe 时间周期 (e.g., '1M', '5M', '1H', '1D')
 * @returns 对应的秒数
 */
export function getIntervalSeconds(timeframe: string): number {
  switch (timeframe.toUpperCase()) {
    case '1M': return 60;
    case '5M': return 300;
    case '15M': return 900;
    case '30M': return 1800;
    case '1H': return 3600;
    case '4H': return 14400;
    case '1D': return 86400;
    case '1W': return 604800;
    case '1M': return 2592000; // 30天
    default: 
      // 尝试解析数字部分
      const match = timeframe.match(/^(\d+)([MHDW])$/i);
      if (match) {
        const value = parseInt(match[1]);
        const unit = match[2].toUpperCase();
        switch (unit) {
          case 'M': return value * 60;
          case 'H': return value * 3600;
          case 'D': return value * 86400;
          case 'W': return value * 604800;
          default: return 3600;
        }
      }
      return 3600; // 默认1小时
  }
}

/**
 * 格式化时间周期显示
 * @param timeframe 时间周期
 * @returns 格式化的显示文本
 */
export function formatTimeframe(timeframe: string): string {
  switch (timeframe.toUpperCase()) {
    case '1M': return '1分钟';
    case '5M': return '5分钟';
    case '15M': return '15分钟';
    case '30M': return '30分钟';
    case '1H': return '1小时';
    case '4H': return '4小时';
    case '1D': return '1天';
    case '1W': return '1周';
    default: return timeframe;
  }
}

/**
 * 验证时间周期格式
 * @param timeframe 时间周期
 * @returns 是否为有效格式
 */
export function isValidTimeframe(timeframe: string): boolean {
  const validTimeframes = ['1M', '5M', '15M', '30M', '1H', '4H', '1D', '1W'];
  return validTimeframes.includes(timeframe.toUpperCase()) || 
         /^\d+[MHDW]$/i.test(timeframe);
}