import { Logger } from '../utils/logger';
import * as TradingViewAPI from '@alandlguo/tradingview-api';
import { cacheService } from './cache';
import { getTradingViewConfig } from '../../config/config';
import { loadDataWithRetry, promptDataLoadChoice, DataLoadAction } from '../utils/user-interaction';
import { getIntervalSeconds } from '../utils/timeframe-utils';

const { Client } = TradingViewAPI;

export interface KlineData {
  timestamp: number;
  datetime: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface KlineResponse {
  symbol: string;
  interval: string;
  count: number;
  candles: KlineData[];
  marketInfo: {
    description: string;
    exchange: string;
    currency: string;
    type: string;
  };
  lastUpdated: string;
}

export class KlineService {
  private readonly logger = new Logger(KlineService.name);
  private client: any;
  // 扩展charts的存储结构，添加创建时间和请求信息
  private charts: Map<string, { 
    chart: any, 
    createdAt: number, 
    symbol: string, 
    interval: string,
    timeoutRef?: NodeJS.Timeout
  }> = new Map();
  private requestCounter = 0;
  private timeoutCounter = 0; // 超时请求计数器
  private readonly RESET_THRESHOLD = 1000; // 处理1000个请求后重置客户端
  private readonly TIMEOUT_RESET_THRESHOLD = 5; // 5次超时请求后重置客户端
  private readonly CHART_TIMEOUT_MS = 15000; // 15秒超时
  private readonly STALE_CHART_THRESHOLD_MS = 30000; // 30秒视为过期chart
  
  constructor() {
    // 确保环境变量已加载
    require('dotenv').config();
    this.initClient();
    // 定期清理过期的chart
    setInterval(() => this.cleanupStaleCharts(), 60000); // 每分钟清理一次
  }
  
  private initClient(): void {
    try {
      this.client = new Client({
        server: "prodata"
      });
      this.logger.debug('TradingView client initialized');
    } catch (error) {
      this.logger.error(`Failed to initialize TradingView client: ${error.message}`, error.stack);
      throw error;
    }
  }
  
  /**
   * 清理过期的chart对象
   * 定期调用此方法可以防止资源泄漏
   */
  private cleanupStaleCharts(): void {
    const now = new Date().getTime();
    let cleanedCount = 0;
    let totalCount = 0;
    
    for (const [chartId, chartData] of this.charts.entries()) {
      totalCount++;
      if (now - chartData.createdAt > this.STALE_CHART_THRESHOLD_MS) {
        this.logger.debug(`Cleaning up stale chart: ${chartId} (${chartData.symbol}, ${chartData.interval})`);
        this.cleanupChart(chartId);
        cleanedCount++;
      }
    }
    
    if (cleanedCount > 0 || totalCount > 10) {
      this.logger.debug(`Stale charts cleanup: removed ${cleanedCount}/${totalCount} charts`);
    }
  }
  
  /**
   * 检查客户端健康状态
   * @returns 客户端是否健康
   */
  private async checkClientHealth(): Promise<boolean> {
    try {
      this.logger.debug('Performing client health check...');
      // 执行一个简单的查询测试客户端是否正常
      const testChart = new this.client.Session.Chart();
      const testPromise = new Promise<boolean>((resolve, reject) => {
        const timeoutId = setTimeout(() => {
          reject(new Error('Health check timeout'));
        }, 5000);
        
        testChart.onUpdate(() => {
          clearTimeout(timeoutId);
          resolve(true);
        });
        
        testChart.onError(() => {
          clearTimeout(timeoutId);
          reject(new Error('Health check failed'));
        });
        
        // 设置一个简单的市场查询
        testChart.setMarket(getTradingViewConfig().defaultSymbols[0], {timeframe: 'D', range: 1});
      });
      
      const result = await testPromise;
      try {
        testChart.delete();
      } catch (error) {
        this.logger.warn(`Error deleting test chart: ${error.message}`);
      }
      this.logger.debug('Client health check passed');
      return result;
    } catch (error) {
      this.logger.error(`Client health check failed: ${error.message}`, error.stack);
      return false;
    }
  }

  /**
   * 重置TradingView客户端
   */
  private async resetClient(): Promise<void> {
    this.logger.warn('Resetting TradingView client...');
    
    // 先清理所有charts
    const chartIds = Array.from(this.charts.keys());
    for (const chartId of chartIds) {
      this.cleanupChart(chartId);
    }
    
    // 关闭旧客户端
    if (this.client) {
      try {
        await this.client.end();
        this.logger.debug('Old TradingView client closed successfully');
      } catch (error) {
        this.logger.error(`Error closing TradingView client: ${error.message}`, error.stack);
      }
    }
    
    // 创建新客户端
    this.initClient();
    this.requestCounter = 0;
    this.timeoutCounter = 0; // 重置超时计数器
    this.logger.debug('TradingView client reset completed');
  }

  /**
   * Get candlestick (K-line) data using range and to parameters (aligned with TradingView API)
   * 支持用户交互重试机制
   * @param symbol Symbol to fetch data for (e.g., 'BITSTAMP:BTCUSD')
   * @param interval Time interval (e.g., '1D', '4H', '1H', '15', '5')
   * @param to End timestamp (seconds)
   * @param range Number of data points to fetch
   * @param useCache Whether to use caching (default: true)
   * @returns Candlestick data
   */
  async getKlineDataByRange(symbol: string, interval: string, to: number, range: number, useCache: boolean = true): Promise<KlineResponse> {
    const context = `${symbol} ${interval} to=${new Date(to * 1000).toISOString().split('T')[0]} range=${range}`;
    this.logger.debug(`🚀 获取K线数据: ${context}`);
    
    // 首先检查缓存
    if (useCache) {
      try {
        const requestStartTime = to - (range * getIntervalSeconds(interval));
        const requestEndTime = to;
        const cachedData = await cacheService.findBestMarketCache(symbol, interval, requestStartTime, requestEndTime);
        if (cachedData && cachedData.data.length > 0) {
          const cachedCandles = cachedData.data;
          this.logger.debug(`📦 找到精确匹配的缓存K线数据，直接使用 (${cachedCandles.length} 个数据点)`);
          return {
            symbol,
            interval,
            count: cachedCandles.length,
            candles: cachedCandles,
            lastUpdated: new Date().toISOString(),
            marketInfo: {
              description: symbol,
              exchange: symbol.split(':')[0] || 'UNKNOWN',
              currency: 'USD',
              type: 'crypto'
            }
          };
        } else {
          this.logger.debug(`⚠️ 未找到匹配的缓存K线数据，需要重新获取`);
        }
      } catch (error) {
        this.logger.warn(`缓存检查失败: ${error.message}`);
      }
    }
    
    // 使用重试机制获取数据
    const loadFunction = async (): Promise<KlineResponse> => {
      // 检查是否需要分页获取
      const maxSingleRequest = this.getMaxSingleRequestSize(interval);
      if (range > maxSingleRequest) {
        this.logger.debug(`Range较大 (${range} > ${maxSingleRequest}), 使用分页获取...`);
        return this.getKlineDataByRangePaginated(symbol, interval, to, range, useCache);
      }
      
      return this.getKlineDataByRangeDirect(symbol, interval, to, range, useCache);
    };

    const result = await loadDataWithRetry(
      loadFunction,
      'K线数据',
      context,
      3 // 最大重试3次
    );

    if (!result) {
      // 如果用户选择继续但没有数据，返回空数据结构
      return {
        symbol,
        interval,
        count: 0,
        candles: [],
        lastUpdated: new Date().toISOString(),
        marketInfo: {
          description: symbol,
          exchange: symbol.split(':')[0] || 'UNKNOWN',
          currency: 'USD',
          type: 'crypto'
        }
      };
    }

    return result;
  }

  /**
   * 直接获取K线数据（不含分页逻辑）
   */
  private async getKlineDataByRangeDirect(symbol: string, interval: string, to: number, range: number, useCache: boolean = true): Promise<KlineResponse> {
    this.requestCounter++;
    const requestId = `RANGE_${this.requestCounter}_${Date.now()}`;
    
    this.logger.debug(`[${requestId}] K线请求: ${symbol}, ${interval}, to=${new Date(to * 1000).toISOString().split('T')[0]}, range=${range}`);
    
    // 检查是否需要重置客户端
    if (this.requestCounter >= this.RESET_THRESHOLD) {
      this.logger.warn(`Request threshold reached (${this.requestCounter}), resetting client...`);
      await this.resetClient();
    }
    
    // 检查超时请求数量是否超过阈值
    if (this.timeoutCounter >= this.TIMEOUT_RESET_THRESHOLD) {
      this.logger.warn(`Timeout threshold reached (${this.timeoutCounter}), resetting client...`);
      await this.resetClient();
    }
    
    // 如果请求计数是100的倍数，检查客户端健康状态
    if (this.requestCounter % 100 === 0) {
      const isHealthy = await this.checkClientHealth();
      if (!isHealthy) {
        this.logger.warn('Client health check failed, resetting client...');
        await this.resetClient();
      }
    }
    
    try {
      // Format the symbol if needed
      const formattedSymbol = this.formatSymbol(symbol);
      
      // Map the interval to TradingView format
      const tvInterval = this.mapToTVInterval(interval);
      
      // Create a unique chart ID for this request with a random suffix
      const chartId = `${formattedSymbol}_${tvInterval}_${Math.random().toString(36).slice(2)}`;
      this.logger.debug(`[${requestId}] Created chart ID: ${chartId}`);
      
      if (this.charts.has(chartId)) {
        this.logger.warn(`[${requestId}] Chart ID collision detected, cleaning up existing chart`);
        this.cleanupChart(chartId);
      }
      
      const chart = new this.client.Session.Chart();
      const startTime = new Date().getTime();
      
      // 存储chart信息，包括创建时间和请求信息
      this.charts.set(chartId, {
        chart,
        createdAt: startTime,
        symbol: formattedSymbol,
        interval: tvInterval
      });
      
      this.logger.debug(`[${requestId}] Chart created, active charts: ${this.charts.size}`);
      
      // 使用Promise.race实现更可靠的超时处理
      const dataPromise = new Promise<KlineResponse>((resolve, reject) => {
        // 设置错误处理
        chart.onError((...err: any[]) => {
          this.logger.error(`[${requestId}] Chart error for ${formattedSymbol}: ${err.join(' ')}`);
          this.cleanupChart(chartId);
          reject(new Error(`Failed to fetch data for ${formattedSymbol}: ${err.join(' ')}`));
        });
        
        // 设置数据更新处理
        chart.onUpdate(() => {
          try {
            // 获取K线数据
            const periods = chart.periods || [];
            this.logger.debug(`[${requestId}] Received ${periods.length} periods for ${formattedSymbol}`);
            
            if (periods.length === 0) {
              this.logger.warn(`[${requestId}] ⚠️ 未接收到K线数据`);
              this.cleanupChart(chartId);
              reject(new Error('No K-line data received'));
              return;
            }
            
            // 格式化响应数据，不需要时间过滤
            const result = this.transformTVData(periods, formattedSymbol, tvInterval, chart.infos, range);
            
            this.logger.debug(`[${requestId}] Market data processed: ${result.candles.length} candles`);
            
            // 保存到缓存 (启用缓存时保存)
            if (useCache && result.candles.length > 0) {
              cacheService.saveMarketData(symbol, interval, result.candles)
                .then(() => {
                  this.logger.debug(`[${requestId}] Cached ${result.candles.length} market candles`);
                })
                .catch((cacheError) => {
                  this.logger.warn(`[${requestId}] Failed to cache market data: ${cacheError.message}`);
                });
            }
            
            // 计算请求耗时
            const endTime = new Date().getTime();
            const duration = endTime - startTime;
            this.logger.debug(`[${requestId}] Request completed in ${duration}ms, received ${periods.length} candles`);
            
            // 清理资源并返回结果
            this.cleanupChart(chartId);
            resolve(result);
          } catch (error) {
            this.cleanupChart(chartId);
            reject(error);
          }
        });
        
        // 设置市场和时间范围 - 直接使用range和to参数
        const marketOptions: any = {
          timeframe: tvInterval,
          range: range,
          to: to,
          adjustment: "dividends"
        };
        
        this.logger.debug(`[${requestId}] Setting market for ${formattedSymbol} with range=${range}, to=${new Date(to * 1000).toISOString()}`);
        chart.setMarket(formattedSymbol, marketOptions);
      });
      
      // 超时处理Promise
      const timeoutPromise = new Promise<KlineResponse>((_, reject) => {
        const timeoutId = setTimeout(() => {
          this.logger.error(`[${requestId}] Request timed out after ${this.CHART_TIMEOUT_MS}ms`);
          // 增加超时计数器
          this.timeoutCounter++;
          this.logger.warn(`Timeout counter increased to ${this.timeoutCounter}`);
          
          this.cleanupChart(chartId);
          reject(new Error(`Request for ${formattedSymbol} timed out after ${this.CHART_TIMEOUT_MS}ms`));
        }, this.CHART_TIMEOUT_MS);
        
        // 保存timeout引用以便在成功时清除
        const chartData = this.charts.get(chartId);
        if (chartData) {
          chartData.timeoutRef = timeoutId;
        }
      });
      
      // 使用Promise.race竞争数据获取和超时
      return await Promise.race([dataPromise, timeoutPromise]);
    } catch (error) {
      this.logger.error(`[${requestId}] Error fetching K-line data for ${symbol}: ${error.message}`, error.stack);
      throw error;
    }
  }

  
  /**
   * Map common interval strings to TradingView format
   * @param interval Interval string (e.g., '1d', '4h', '1h', '15m', '5m')
   * @returns TradingView interval format
   */
  private mapToTVInterval(interval: string): string {
    const mapping: { [key: string]: string } = {
      '1m': '1',
      '5m': '5',
      '15m': '15',
      '30m': '30',
      '1h': '60',
      '1H': '60',
      '2h': '120',
      '4h': '240',
      '4H': '240',
      '1d': 'D',
      '1D': 'D',
      '1w': 'W',
      '1W': 'W',
      '1M': 'M'
    };
    
    const result = mapping[interval] || interval;
    return result;
  }

  /**
   * Format a symbol to ensure it's compatible with TradingView
   * @param symbol Symbol string (e.g., 'BTCUSD' or 'BITSTAMP:BTCUSD')
   * @returns Formatted symbol string
   */
  private formatSymbol(symbol: string): string {
    // Convert to uppercase for case-insensitive comparison
    const upperSymbol = symbol.toUpperCase();
    
    // If the symbol already contains a colon, use it as is
    if (upperSymbol.includes(':')) {
      return upperSymbol;
    }
    
    // Add BINANCE prefix for crypto symbols if no exchange is specified
    if (upperSymbol.includes('USDT') || upperSymbol.includes('BTC') || upperSymbol.includes('ETH')) {
      return `BINANCE:${upperSymbol}`;
    }
    
    // Return as is if it has other formatting
    return upperSymbol;
  }

  /**
   * Transform TradingView data into a standardized format
   * @param periods TradingView periods data
   * @param symbol The trading symbol
   * @param interval The time interval
   * @param marketInfo Market information
   * @param requestedLimit Optional limit for number of candles to return
   * @returns Transformed data
   */
  private transformTVData(periods: any[], symbol: string, interval: string, marketInfo: any, requestedLimit?: number): KlineResponse {
    // Map periods to candles format
    const candles: KlineData[] = periods.map(period => ({
      timestamp: period.time * 1000, // Convert to milliseconds
      datetime: new Date(period.time * 1000).toISOString(),
      open: period.open || 0,
      high: period.max || 0,  // TradingView uses 'max' instead of 'high'
      low: period.min || 0,   // TradingView uses 'min' instead of 'low'
      close: period.close || 0,
      volume: period.volume || 0
    }));

    // Sort candles by timestamp in ascending order (oldest first)
    candles.sort((a, b) => a.timestamp - b.timestamp);
    
    // 如果指定了 requestedLimit，确保返回精确长度
    let finalCandles = candles;
    if (requestedLimit && candles.length > requestedLimit) {
      finalCandles = candles.slice(-requestedLimit); // 取最新的 requestedLimit 个数据点
      this.logger.debug(`Trimmed market data to requested limit: ${finalCandles.length}/${candles.length} candles`);
    }

    // Create response object
    return {
      symbol,
      interval,
      count: finalCandles.length,
      candles: finalCandles,
      marketInfo: {
        description: marketInfo?.description || symbol,
        exchange: marketInfo?.exchange || '',
        currency: marketInfo?.currency_code || '',
        type: marketInfo?.type || ''
      },
      lastUpdated: new Date().toISOString()
    };
  }
  
  /**
   * 清理单个chart会话
   * @param chartId 要清理的chart ID
   */
  private cleanupChart(chartId: string): void {
    const chartData = this.charts.get(chartId);
    if (chartData) {
      try {
        // 清除超时定时器
        if (chartData.timeoutRef) {
          clearTimeout(chartData.timeoutRef);
        }
        
        // 移除所有事件监听器
        if (chartData.chart) {
          try {
            chartData.chart.onUpdate(null);
            chartData.chart.onError(null);
            chartData.chart.delete();
          } catch (innerError) {
            this.logger.error(`Error cleaning up chart events for ${chartId}: ${innerError.message}`);
          }
        }
      } catch (error) {
        this.logger.error(`Error deleting chart ${chartId}: ${error.message}`, error.stack);
      } finally {
        // 无论如何都要从Map中删除
        this.charts.delete(chartId);
        this.logger.debug(`Chart ${chartId} removed, remaining charts: ${this.charts.size}`);
      }
    }
  }


  /**
   * 获取单个请求的最大数据量限制
   */
  private getMaxSingleRequestSize(interval: string): number {
    return 1000; // 统一限制为1000个数据点，不区分周期和品种
  }

  /**
   * 分页获取K线数据（基于range+to参数）
   */
  async getKlineDataByRangePaginated(
    symbol: string, 
    interval: string, 
    to: number,
    range: number,
    useCache: boolean = true,
    requestId?: string
  ): Promise<KlineResponse> {
    const logId = requestId || `PAGINATED_RANGE_${Date.now()}`;
    
    // 首先检查缓存
    if (useCache) {
      try {
        const requestStartTime = to - (range * getIntervalSeconds(interval));
        const requestEndTime = to;
        const cachedData = await cacheService.findBestMarketCache(symbol, interval, requestStartTime, requestEndTime);
        if (cachedData && cachedData.data.length > 0) {
          const cachedCandles = cachedData.data;
          this.logger.debug(`[${logId}] 📦 找到精确匹配的缓存分页K线数据，直接使用 (${cachedCandles.length} 个数据点)`);
          return {
            symbol,
            interval,
            count: cachedCandles.length,
            candles: cachedCandles,
            lastUpdated: new Date().toISOString(),
            marketInfo: {
              description: symbol,
              exchange: symbol.split(':')[0] || 'UNKNOWN',
              currency: 'USD',
              type: 'crypto'
            }
          };
        } else {
          this.logger.debug(`[${logId}] ⚠️ 未找到匹配的缓存分页K线数据，需要重新获取`);
        }
      } catch (error) {
        this.logger.warn(`[${logId}] 缓存检查失败: ${error.message}`);
      }
    }
    
    const maxChunkSize = this.getMaxSingleRequestSize(interval);
    const totalChunks = Math.ceil(range / maxChunkSize);
    
    this.logger.info(`[${logId}] 🔄 分页K线请求: ${totalChunks}个分片, 每片最大${maxChunkSize}个数据点, 总共请求${range}个数据点`);
    
    let allCandles: any[] = [];
    const seenTimestamps = new Set<number>();
    let shouldAbort = false; // 标记是否需要跳过当前品种
    
    // 计算每个分片的时间范围
    let currentTo = to;
    
    const intervalSeconds = getIntervalSeconds(interval);
    
    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const remainingRange = range - allCandles.length;
      const chunkRange = Math.min(maxChunkSize, remainingRange);
      
      this.logger.info(`[${logId}] 📥 获取分片 ${chunkIndex + 1}/${totalChunks}: range=${chunkRange}`);
      
      try {
        // 获取这一分片的数据
        const startTime = Date.now();
        const chunkResponse = await this.getKlineDataByRangeSingle(
          symbol, 
          interval, 
          currentTo,
          chunkRange
        );
        const duration = Date.now() - startTime;
        
        if (chunkResponse && chunkResponse.candles.length > 0) {
          // 去重并合并数据
          const uniqueCandles = chunkResponse.candles.filter(candle => 
            !seenTimestamps.has(candle.timestamp)
          );
          uniqueCandles.forEach(candle => seenTimestamps.add(candle.timestamp));
          
          allCandles = [...allCandles, ...uniqueCandles];
          
          this.logger.info(`[${logId}] ✅ 分片 ${chunkIndex + 1} 完成: +${uniqueCandles.length} 个唯一数据点, 总计: ${allCandles.length}`);
          
          // 更新下一个分片的to时间戳（往前推）
          if (uniqueCandles.length > 0) {
            const sortedCandles = [...uniqueCandles].sort((a, b) => a.timestamp - b.timestamp);
            const earliestTimestamp = Math.floor(sortedCandles[0].timestamp / 1000);
            currentTo = earliestTimestamp - intervalSeconds; // 往前推一个时间间隔
          }
          
          // 分批之间的延迟，避免API限流
          if (chunkIndex < totalChunks - 1) {
            this.logger.debug(`[${logId}] ⏱️ 等待2秒后继续下一分片...`);
            await new Promise(resolve => setTimeout(resolve, 2000));
          }
        } else {
          // 数据未返回，询问用户
          this.logger.warn(`[${logId}] ⚠️ 分片 ${chunkIndex + 1} 未返回数据`);
          const chunkContext = `分片 ${chunkIndex + 1}/${totalChunks} (${symbol} ${interval}, to=${new Date(currentTo * 1000).toISOString().split('T')[0]}, range=${chunkRange})`;
          const action = await promptDataLoadChoice('K线分片数据', chunkContext);
          
          switch (action) {
            case DataLoadAction.RETRY:
              this.logger.debug(`[${logId}] 重试分片 ${chunkIndex + 1}...`);
              chunkIndex--; // 重试当前分片
              continue;
              
            case DataLoadAction.CONTINUE:
              this.logger.warn(`[${logId}] 跳过分片 ${chunkIndex + 1}，数据可能不完整`);
              // 即使跳过了分片，也要更新时间戳以继续下一分片
              currentTo = currentTo - intervalSeconds;
              break;
              
            case DataLoadAction.ABORT:
              this.logger.debug(`[${logId}] 用户选择跳过当前品种，保存已获取数据`);
              shouldAbort = true;
              break; // 跳出当前分片循环，继续执行缓存保存逻辑
          }
        }
        
        // 检查是否需要跳过当前品种
        if (shouldAbort) {
          this.logger.debug(`[${logId}] 跳过当前品种，结束分页获取`);
          break;
        }
        
        // 检查是否已获取足够数据
        if (allCandles.length >= range) {
          this.logger.debug(`[${logId}] 已获取足够数据 (${allCandles.length}/${range}), 提前结束分页`);
          break;
        }
      } catch (error) {
        this.logger.error(`[${logId}] ❌ 分片 ${chunkIndex + 1} 获取出错: ${error.message}`);
        
        // 询问用户如何处理错误
        const chunkContext = `分片 ${chunkIndex + 1}/${totalChunks} (${symbol} ${interval}, to=${new Date(currentTo * 1000).toISOString().split('T')[0]}, range=${chunkRange}, 错误: ${error.message})`;
        const action = await promptDataLoadChoice('K线分片数据', chunkContext);
        
        switch (action) {
          case DataLoadAction.RETRY:
            this.logger.info(`[${logId}] 🔄 重试分片 ${chunkIndex + 1}...`);
            chunkIndex--; // 重试当前分片
            continue;
            
          case DataLoadAction.CONTINUE:
            this.logger.warn(`[${logId}] ⏭️ 跳过分片 ${chunkIndex + 1}，数据可能不完整`);
            // 即使跳过了分片，也要更新时间戳以继续下一分片
            currentTo = currentTo - intervalSeconds;
            break;
            
          case DataLoadAction.ABORT:
            this.logger.info(`[${logId}] 🛑 用户选择跳过当前品种，保存已获取数据`);
            shouldAbort = true;
            break; // 跳出当前分片循环，继续执行缓存保存逻辑
        }
      }
      
      // 在catch块处理完错误后，再次检查是否需要跳过当前品种
      if (shouldAbort) {
        this.logger.debug(`[${logId}] 跳过当前品种，结束分页获取`);
        break;
      }
    }
    
    // 按时间升序排序
    allCandles.sort((a, b) => a.timestamp - b.timestamp);
    
    // 确保返回精确的数据量
    if (allCandles.length > range) {
      allCandles = allCandles.slice(-range); // 取最新的range个数据点
      this.logger.debug(`[${logId}] 裁剪数据到精确范围: ${allCandles.length}个数据点`);
    }
    
    // 保存合并后的数据到缓存
    if (useCache && allCandles.length > 0) {
      try {
        await cacheService.saveMarketData(symbol, interval, allCandles);
        this.logger.debug(`[${logId}] 已缓存分页结果: ${allCandles.length} 个数据点`);
      } catch (error) {
        this.logger.warn(`[${logId}] 缓存分页数据失败: ${error}`);
      }
    }
    
    this.logger.debug(`[${logId}] 分页请求完成: 获取${allCandles.length}个数据点`);
    
    return {
      symbol,
      interval,
      count: allCandles.length,
      candles: allCandles,
      marketInfo: {
        description: symbol,
        exchange: '',
        currency: '',
        type: ''
      },
      lastUpdated: new Date().toISOString()
    };
  }

  /**
   * 单次请求获取K线数据（基于range+to参数）
   */
  async getKlineDataByRangeSingle(
    symbol: string, 
    interval: string, 
    to: number,
    range: number
  ): Promise<KlineResponse> {
    // 直接实现单次请求逻辑，避免递归调用
    this.requestCounter++;
    const requestId = `SINGLE_RANGE_${this.requestCounter}_${Date.now()}`;
    
    this.logger.info(`[${requestId}] 📡 获取K线数据: ${symbol}, ${interval}, range=${range}`);
    
    try {
      // Format the symbol if needed
      const formattedSymbol = this.formatSymbol(symbol);
      
      // Map the interval to TradingView format
      const tvInterval = this.mapToTVInterval(interval);
      
      // Create a unique chart ID for this request with a random suffix
      const chartId = `${formattedSymbol}_${tvInterval}_${Math.random().toString(36).slice(2)}`;
      
      if (this.charts.has(chartId)) {
        this.logger.warn(`[${requestId}] Chart ID collision detected, cleaning up existing chart`);
        this.cleanupChart(chartId);
      }
      
      const chart = new this.client.Session.Chart();
      const startTime = new Date().getTime();
      
      // 存储chart信息，包括创建时间和请求信息
      this.charts.set(chartId, {
        chart,
        createdAt: startTime,
        symbol: formattedSymbol,
        interval: tvInterval
      });
      
      // 使用Promise.race实现更可靠的超时处理
      const dataPromise = new Promise<KlineResponse>((resolve, reject) => {
        // 设置错误处理
        chart.onError((...err: any[]) => {
          this.logger.error(`[${requestId}] Chart error for ${formattedSymbol}: ${err.join(' ')}`);
          this.cleanupChart(chartId);
          reject(new Error(`Failed to fetch data for ${formattedSymbol}: ${err.join(' ')}`));
        });
        
        // 设置数据更新处理
        chart.onUpdate(() => {
          try {
            // 获取K线数据
            const periods = chart.periods || [];
            this.logger.debug(`[${requestId}] Received ${periods.length} periods for ${formattedSymbol}`);
            
            // 格式化响应数据
            const result = this.transformTVData(periods, formattedSymbol, tvInterval, chart.infos, range);
            
            this.logger.debug(`[${requestId}] Market data processed: ${result.candles.length} candles`);
            
            // 计算请求耗时
            const endTime = new Date().getTime();
            const duration = endTime - startTime;
            this.logger.debug(`[${requestId}] Request completed in ${duration}ms, received ${periods.length} candles`);
            
            // 清理资源并返回结果
            this.cleanupChart(chartId);
            resolve(result);
          } catch (error) {
            this.cleanupChart(chartId);
            reject(error);
          }
        });
        
        // 设置市场和时间范围
        const marketOptions: any = {
          timeframe: tvInterval,
          range: range,
          to: to,
          adjustment: "dividends"
        };
        
        this.logger.debug(`[${requestId}] Setting market for ${formattedSymbol} with range=${range}, to=${new Date(to * 1000).toISOString()}`);
        chart.setMarket(formattedSymbol, marketOptions);
      });
      
      // 超时处理Promise
      const timeoutPromise = new Promise<KlineResponse>((_, reject) => {
        const timeoutId = setTimeout(() => {
          this.logger.error(`[${requestId}] Request timed out after ${this.CHART_TIMEOUT_MS}ms`);
          this.cleanupChart(chartId);
          reject(new Error(`Request for ${formattedSymbol} timed out after ${this.CHART_TIMEOUT_MS}ms`));
        }, this.CHART_TIMEOUT_MS);
        
        // 保存timeout引用以便在成功时清除
        const chartData = this.charts.get(chartId);
        if (chartData) {
          chartData.timeoutRef = timeoutId;
        }
      });
      
      // 使用Promise.race竞争数据获取和超时
      return await Promise.race([dataPromise, timeoutPromise]);
    } catch (error) {
      this.logger.error(`[${requestId}] Error fetching K-line data for ${symbol}: ${error.message}`, error.stack);
      throw error;
    }
  }





  /**
   * Clean up resources when service is destroyed
   */
  async destroy(): Promise<void> {
    this.logger.debug('KlineService is being destroyed, cleaning up resources...');
    
    // Clean up all chart sessions
    const chartIds = Array.from(this.charts.keys());
    this.logger.debug(`Cleaning up ${chartIds.length} active charts`);
    
    for (const chartId of chartIds) {
      try {
        this.cleanupChart(chartId);
      } catch (error) {
        this.logger.error(`Error cleaning up chart ${chartId}: ${error.message}`);
      }
    }
    this.charts.clear();
    
    // Close the client connection
    if (this.client) {
      try {
        await this.client.end();
        this.logger.debug('TradingView client connection closed successfully');
      } catch (error) {
        this.logger.error(`Error closing TradingView client connection: ${error.message}`, error.stack);
      }
    }
    
    this.logger.debug('KlineService cleanup completed');
  }

  /**
   * 检查特定K线数据的缓存状态
   * 保持与thermometerIndicator.checkCacheStatus API一致
   */
  async checkCacheStatus(symbol: string, timeframe: string, to?: number, range?: number): Promise<boolean> {
    try {
      if (!to || !range) {
        return false; // 没有足够信息检查缓存
      }
      
      const requestStartTime = to - (range * getIntervalSeconds(timeframe));
      const requestEndTime = to;
      const cachedData = await cacheService.findBestMarketCache(symbol, timeframe, requestStartTime, requestEndTime);
      const isValid = cachedData !== null;
      
      const keyInfo = ` (to=${new Date(to * 1000).toISOString().split('T')[0]}, range=${range})`;
      this.logger.debug(`K-line cache status for ${symbol}:${timeframe}${keyInfo}: ${isValid ? 'Valid' : 'Invalid/Missing'}`);
      return isValid;
    } catch (error) {
      this.logger.error(`Failed to check K-line cache status for ${symbol}:${timeframe}:`, error instanceof Error ? error.stack : undefined, error);
      return false;
    }
  }
}

// 创建单例实例
export const klineService = new KlineService();