import * as winston from 'winston';
import * as path from 'path';
import * as fs from 'fs';
import { getAppConfig } from '../../config/config';

// 确保logs目录存在
const logsDir = path.join(process.cwd(), 'logs');
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

// 自定义日志格式
const logFormat = winston.format.combine(
  winston.format.timestamp({
    format: 'YYYY-MM-DD HH:mm:ss'
  }),
  winston.format.errors({ stack: true }),
  winston.format.printf(({ timestamp, level, message, context, stack }) => {
    const contextStr = context ? `[${context}]` : '';
    const baseLog = `${timestamp} [${level.toUpperCase()}] ${contextStr} ${message}`;
    return stack ? `${baseLog}\n${stack}` : baseLog;
  })
);

// Console专用格式（不使用colorize避免格式问题）
const consoleFormat = winston.format.combine(
  winston.format.timestamp({
    format: 'YYYY-MM-DD HH:mm:ss'
  }),
  winston.format.errors({ stack: true }),
  winston.format.printf(({ timestamp, level, message, context, stack }) => {
    const contextStr = context ? `[${context}]` : '';
    const baseLog = `${timestamp} [${level.toUpperCase()}] ${contextStr} ${message}`;
    return stack ? `${baseLog}\n${stack}` : baseLog;
  })
);

// 创建winston logger实例
const appConfig = getAppConfig();
const winstonLogger = winston.createLogger({
  level: appConfig.logLevel,
  format: logFormat,
  transports: [
    // Console transport
    new winston.transports.Console({
      format: consoleFormat
    }),
    // File transport for all logs
    new winston.transports.File({
      filename: path.join(logsDir, 'app.log'),
      maxsize: 10 * 1024 * 1024, // 10MB
      maxFiles: 5
    }),
    // File transport for error logs only
    new winston.transports.File({
      filename: path.join(logsDir, 'error.log'),
      level: 'error',
      maxsize: 10 * 1024 * 1024, // 10MB
      maxFiles: 3
    })
  ]
});

export class Logger {
  constructor(private context: string) {}

  debug(message: string, ...optionalParams: any[]): void {
    const msg = this.formatMessage(message, optionalParams);
    winstonLogger.debug(msg, { context: this.context });
  }

  info(message: string, ...optionalParams: any[]): void {
    const msg = this.formatMessage(message, optionalParams);
    winstonLogger.info(msg, { context: this.context });
  }

  warn(message: string, ...optionalParams: any[]): void {
    const msg = this.formatMessage(message, optionalParams);
    winstonLogger.warn(msg, { context: this.context });
  }

  error(message: string, stack?: string, ...optionalParams: any[]): void {
    const msg = this.formatMessage(message, optionalParams);
    if (stack) {
      winstonLogger.error(msg, { context: this.context, stack });
    } else {
      winstonLogger.error(msg, { context: this.context });
    }
  }

  // 兼容FittingLogger的方法
  async startLogging(): Promise<void> {
    // 空实现，保持API兼容
  }

  async stopLogging(): Promise<void> {
    // 空实现，保持API兼容  
  }

  async logFittingResult(result: any): Promise<void> {
    this.info(`🎯 拟合结果: 算法=${result.bestAlgorithm || 'N/A'}, R²=${result.bestR2 || 'N/A'}, RMSE=${result.bestRmse || 'N/A'}, 用时=${result.executionTime || 'N/A'}ms, 收敛=${result.converged || false}, ID=${result.fittingId || 'N/A'}`);
  }

  async logError(errorOrMessage: Error | string): Promise<void> {
    if (errorOrMessage instanceof Error) {
      this.error(`拟合过程发生错误: ${errorOrMessage.message}`, errorOrMessage.stack);
    } else {
      this.error(`拟合过程发生错误: ${errorOrMessage}`);
    }
  }

  getLogFilePath(): string {
    // 兼容方法，返回通用日志路径
    return path.join(logsDir, 'app.log');
  }

  private formatMessage(message: string, optionalParams: any[]): string {
    if (optionalParams.length === 0) {
      return message;
    }
    
    const formatted = optionalParams.map(param => {
      if (typeof param === 'object') {
        return JSON.stringify(param, null, 2);
      }
      return String(param);
    }).join(' ');
    
    return `${message} ${formatted}`;
  }
}

// 导出winston实例供特殊用途使用
export { winstonLogger };