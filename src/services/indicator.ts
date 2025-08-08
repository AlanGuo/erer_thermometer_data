import { Client, getIndicator as getTVIndicator } from '@alandlguo/tradingview-api';
import { getRedisInstance } from '../utils/redis';
import { cacheService } from './cache';
import { getTradingViewConfig } from '../../config/config';
import { loadDataWithRetry, promptDataLoadChoice, DataLoadAction } from '../utils/user-interaction';
import { Logger } from '../utils/logger';
import { getActiveProxyUrl, setupProxyEnvironment } from '../utils/proxy-setup';
require('dotenv').config();

const logger = new Logger('ThermometerIndicator');

export interface IndicatorResult {
  value: number | null;
  timestamp: number;
  symbol?: string;
  error?: string;
}

export class ThermometerIndicator {
  private redisService = getRedisInstance();

  constructor() {
    // 简化构造器
  }

  /**
   * 获取温度计指标 - 使用正确的API调用方式
   * @param scriptId 脚本ID，默认为温度计指标
   * @param interval 时间间隔，默认为"last"
   * @param customSession 可选的自定义session
   * @param customSignature 可选的自定义signature
   * @returns 指标结果
   */
  async getIndicator(
    scriptId: string = getTradingViewConfig().defaultScriptId,
    interval: string = getTradingViewConfig().defaultInterval,
    customSession?: string,
    customSignature?: string
  ): Promise<IndicatorResult> {
    try {
      // 获取session和signature
      let session: string | null;
      let signature: string | null;

      if (customSession && customSignature) {
        session = customSession;
        signature = customSignature;
      } else {
        const credentials = await this.redisService.getCredentials();
        session = credentials.session;
        signature = credentials.signature;
      }

      if (!session || !signature) {
        await this.redisService.debugCookie();
        throw new Error('Session or signature not found in Redis cookie');
      }

      logger.info(`Fetching thermometer indicator with scriptId: ${scriptId}`);
      logger.debug(`Using session: ${session.substring(0, 10)}...`);
      logger.debug(`Using signature: ${signature.substring(0, 20)}...`);

      // 使用正确的API调用方式：getIndicator(id, version, session, signature)
      // version应该是版本号，不是时间间隔
      const result = await getTVIndicator(
        scriptId,
        "last",  // version固定为"last"获取最新版本
        session,
        signature
      );

      logger.debug('TradingView API result:', JSON.stringify(result, null, 2));

      return {
        value: this.extractValue(result),
        timestamp: Date.now(),
        symbol: result?.symbol || 'Unknown',
      };

    } catch (error) {
      logger.error('Error fetching thermometer indicator:', error instanceof Error ? error.stack : undefined, error);

      // 详细错误分析
      let errorMessage = 'Unknown error';
      if (error instanceof Error) {
        errorMessage = error.message;

        // 根据错误类型提供更具体的信息
        if (errorMessage.includes('500')) {
          errorMessage = 'Server error (500) - session或signature已过期';
        } else if (errorMessage.includes('401') || errorMessage.includes('403')) {
          errorMessage = 'Authentication failed - session或signature无效';
        } else if (errorMessage.includes('InvalidCredential')) {
          errorMessage = 'Invalid credentials - 请更新Redis中的cookie';
        } else if (errorMessage.includes('network') || errorMessage.includes('ECONNRESET')) {
          errorMessage = 'Network error - 检查网络连接和代理设置';
        }
      }

      return {
        value: null,
        timestamp: Date.now(),
        error: errorMessage
      };
    }
  }

  /**
   * 使用Client方式获取温度计指标（基于range+to参数）
   * 支持自动分页和本地缓存，带有用户交互重试机制
   */
  async getTemperatureIndicatorByRange(
    symbol: { id: string },
    timeframe: string = "1D",
    to: number, // 结束时间戳（秒）
    range: number, // 数据点数量
    customSession?: string,
    customSignature?: string,
    useCache: boolean = true,
    preFetchedTempIndicator?: any // 预获取的温度计指标元数据
  ): Promise<any[]> {
    const context = `${symbol.id} ${timeframe} to=${new Date(to * 1000).toISOString().split('T')[0]} range=${range}`;
    logger.info(`🚀 获取温度计数据: ${context}`);
    
    // 首先检查缓存，如果有缓存数据直接返回，避免获取session/signature
    if (useCache) {
      logger.debug(`🔍 检查缓存: ${symbol.id} (to=${new Date(to * 1000).toISOString().split('T')[0]}, range=${range})...`);
      const requestStartTime = to - (range * this.getSecondsPerDataPoint(timeframe));
      const requestEndTime = to;
      const bestCache = await cacheService.findBestTemperatureCache(symbol.id, timeframe, requestStartTime, requestEndTime);
      const cachedData = bestCache ? bestCache.data : null;
      
      if (cachedData && cachedData.length > 0) {
        logger.info(`📦 找到精确匹配的缓存数据，直接返回 (${cachedData.length} 个数据点)`);
        const sortedData = [...cachedData].sort((a, b) => a.$time - b.$time);
        return sortedData;
      } else {
        logger.debug(`⚠️ 未找到匹配的缓存数据，需要重新获取`);
      }
    }
    
    // 使用重试机制获取数据
    const loadFunction = async (): Promise<any[]> => {
      // 检查是否需要分页获取
      const maxSingleRequest = this.getMaxSingleRequestSize(timeframe);
      if (range > maxSingleRequest) {
        logger.info(`📊 Range较大 (${range} > ${maxSingleRequest}), 使用分页获取...`);
        return this.getTemperatureIndicatorByRangePaginated(symbol, timeframe, to, range, customSession, customSignature, useCache, preFetchedTempIndicator);
      }
      
      return this.getTemperatureIndicatorByRangeSingle(symbol, timeframe, to, range, customSession, customSignature, useCache, preFetchedTempIndicator);
    };

    const result = await loadDataWithRetry(
      loadFunction,
      '温度计数据',
      context,
      3 // 最大重试3次
    );

    return result || [];
  }

  /**
   * 分页获取温度计指标数据（基于range+to参数）
   * 优化：只获取一次tempIndicator，避免重复网络请求
   */
  private async getTemperatureIndicatorByRangePaginated(
    symbol: { id: string },
    timeframe: string = "1D",
    to: number, // 结束时间戳（秒）
    range: number, // 数据点数量
    customSession?: string,
    customSignature?: string,
    useCache: boolean = true,
    preFetchedTempIndicator?: any // 预获取的温度计指标元数据
  ): Promise<any[]> {
    const maxChunkSize = this.getMaxSingleRequestSize(timeframe);
    const totalChunks = Math.ceil(range / maxChunkSize);
    
    logger.info(`📊 分页请求: ${totalChunks}个分片, 每片最大${maxChunkSize}个数据点, 总共请求${range}个数据点`);
    
    // 🚀 优化：使用预获取的温度计指标元数据，避免重复请求
    let session: string | null;
    let signature: string | null;
    let tempIndicator: any = null;
    
    if (preFetchedTempIndicator) {
      logger.debug('🚀 使用预获取的温度计指标元数据（多品种优化）');
      tempIndicator = preFetchedTempIndicator;
      
      // 仍需要获取session和signature用于后续API调用
      if (customSession && customSignature) {
        session = customSession;
        signature = customSignature;
      } else {
        const credentials = await this.redisService.getCredentials();
        session = credentials.session;
        signature = credentials.signature;
      }
      
      if (!session || !signature) {
        throw new Error('Session or signature not found');
      }
    } else {
      // 回退到原来的逻辑：现场获取温度计指标元数据
      try {
        if (customSession && customSignature) {
          session = customSession;
          signature = customSignature;
        } else {
          const credentials = await this.redisService.getCredentials();
          session = credentials.session;
          signature = credentials.signature;
        }
        
        if (!session || !signature) {
          throw new Error('Session or signature not found');
        }
        
        logger.debug('🔄 获取温度计指标元数据（分页优化）...');
        tempIndicator = await getTVIndicator(
          getTradingViewConfig().defaultScriptId,
          getTradingViewConfig().defaultInterval,
          session,
          signature
        );
        
        if (!tempIndicator) {
          throw new Error('Failed to get temperature indicator metadata');
        }
        
        logger.info('✅ 温度计指标元数据获取成功:', {
          id: tempIndicator.pineId,
          version: tempIndicator.pineVersion,
          description: tempIndicator.description
        });
      } catch (error) {
        logger.error('❌ 获取温度计指标元数据失败:', error instanceof Error ? error.stack : undefined, error);
        throw error;
      }
    }
    
    let allData: any[] = [];
    const seenTimestamps = new Set<number>();
    let shouldAbort = false; // 标记是否需要跳过当前品种
    
    // 计算每个分片的时间范围
    const intervalSeconds = this.getSecondsPerDataPoint(timeframe);
    let currentTo = to;
    
    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const remainingRange = range - allData.length;
      const chunkRange = Math.min(maxChunkSize, remainingRange);
      
      logger.debug(`🔄 获取分片 ${chunkIndex + 1}/${totalChunks}: to=${new Date(currentTo * 1000).toISOString()}, range=${chunkRange}`);
      
      try {
        // 获取这一分片的数据，传入预获取的tempIndicator
        const chunkData = await this.getTemperatureIndicatorByRangeSingle(
          symbol, 
          timeframe, 
          currentTo,
          chunkRange,
          session, 
          signature, 
          false, // 不使用缓存，避免递归
          tempIndicator // 传入预获取的指标元数据
        );
        
        if (chunkData && chunkData.length > 0) {
          // 去重并合并数据
          const uniqueData = chunkData.filter(item => 
            !seenTimestamps.has(item.$time)
          );
          uniqueData.forEach(item => seenTimestamps.add(item.$time));
          
          allData = [...allData, ...uniqueData];
          
          logger.info(`✅ 分片 ${chunkIndex + 1} 完成: +${uniqueData.length} 个唯一数据点, 总计: ${allData.length}`);
          
          // 更新下一个分片的to时间戳（往前推）
          if (uniqueData.length > 0) {
            const sortedData = [...uniqueData].sort((a, b) => a.$time - b.$time);
            const earliestTimestamp = sortedData[0].$time;
            currentTo = earliestTimestamp - intervalSeconds; // 往前推一个时间间隔
          }
          
          // 分批之间的延迟，避免API限流
          if (chunkIndex < totalChunks - 1) {
            logger.debug(`⏱️  等待2秒后继续下一分片...`);
            await new Promise(resolve => setTimeout(resolve, 2000));
          }
        } else {
          // 数据未返回，询问用户
          const chunkContext = `分片 ${chunkIndex + 1}/${totalChunks} (${symbol.id} ${timeframe}, to=${new Date(currentTo * 1000).toISOString().split('T')[0]}, range=${chunkRange})`;
          const action = await promptDataLoadChoice('温度计分片数据', chunkContext);
          
          switch (action) {
            case DataLoadAction.RETRY:
              logger.info(`🔄 重试分片 ${chunkIndex + 1}...`);
              chunkIndex--; // 重试当前分片
              continue;
              
            case DataLoadAction.CONTINUE:
              logger.warn(`⏭️ 跳过分片 ${chunkIndex + 1}，数据可能不完整`);
              // 即使跳过了分片，也要更新时间戳以继续下一分片
              currentTo = currentTo - intervalSeconds;
              break;
              
            case DataLoadAction.ABORT:
              logger.info(`🛑 用户选择跳过当前品种，保存已获取数据`);
              shouldAbort = true;
              break; // 跳出当前分片循环，继续执行缓存保存逻辑
          }
        }
      } catch (error) {
        logger.error(`❌ 分片 ${chunkIndex + 1} 获取出错:`, error instanceof Error ? error.stack : undefined, error.message);
        
        // 询问用户如何处理错误
        const chunkContext = `分片 ${chunkIndex + 1}/${totalChunks} (错误: ${error.message})`;
        const action = await promptDataLoadChoice('温度计分片数据', chunkContext);
        
        switch (action) {
          case DataLoadAction.RETRY:
            logger.info(`🔄 重试分片 ${chunkIndex + 1}...`);
            chunkIndex--; // 重试当前分片
            continue;
            
          case DataLoadAction.CONTINUE:
            logger.warn(`⏭️ 跳过分片 ${chunkIndex + 1}，数据可能不完整`);
            // 即使跳过了分片，也要更新时间戳以继续下一分片
            currentTo = currentTo - intervalSeconds;
            break;
            
          case DataLoadAction.ABORT:
            logger.info(`🛑 用户选择跳过当前品种，保存已获取数据`);
            shouldAbort = true;
            break; // 跳出当前分片循环，继续执行缓存保存逻辑
        }
      }
      
      // 检查是否需要跳过当前品种
      if (shouldAbort) {
        logger.info(`🛑 跳过当前品种，结束分页获取`);
        break;
      }
      
      // 检查是否已获取足够数据
      if (allData.length >= range) {
        logger.info(`🎯 已获取足够数据 (${allData.length}/${range}), 提前结束分页`);
        break;
      }
    }
    
    // 按时间升序排序（最旧在前，最新在后）
    allData.sort((a, b) => a.$time - b.$time);
    
    // 确保返回精确的数据量
    if (allData.length > range) {
      allData = allData.slice(-range); // 取最新的range个数据点
      logger.debug(`📊 裁剪数据到精确范围: ${allData.length}个数据点`);
    }
    
    // 保存合并后的数据到缓存
    if (useCache && allData.length > 0) {
      try {
        await cacheService.saveTemperatureData(symbol.id, timeframe, allData);
        logger.info(`💾 已缓存分页结果: ${allData.length} 个数据点`);
      } catch (error) {
        logger.warn(`缓存分页数据失败: ${error}`);
      }
    }
    
    logger.info(`🎯 分页请求完成: 获取${allData.length}个数据点`);
    
    return allData;
  }


  /**
   * 单次请求获取温度计指标数据（基于range+to参数）
   * 支持传入预获取的tempIndicator以提高性能
   */
  async getTemperatureIndicatorByRangeSingle(
    symbol: { id: string },
    timeframe: string = "1D",
    to: number, // 结束时间戳（秒）
    range: number, // 数据点数量
    customSession?: string,
    customSignature?: string,
    useCache: boolean = true,
    preFetchedTempIndicator?: any // 预获取的温度计指标元数据
  ): Promise<any[]> {
    const startTime = new Date().getTime();

    // 智能缓存策略：检查缓存中是否有相关数据
    let cachedData: any[] = [];
    
    if (useCache) {
      logger.debug(`🔍 检查缓存: ${symbol.id} (to=${new Date(to * 1000).toISOString().split('T')[0]}, range=${range})...`);
      const requestStartTime = to - (range * this.getSecondsPerDataPoint(timeframe));
      const requestEndTime = to;
      const bestCache = await cacheService.findBestTemperatureCache(symbol.id, timeframe, requestStartTime, requestEndTime);
      const allCachedData = bestCache ? bestCache.data : [];
      
      if (allCachedData.length > 0) {
        logger.info(`📦 找到精确匹配的缓存数据，直接使用 (${allCachedData.length} 个数据点)`);
        
        // 缓存数据已经是匹配的，直接返回
        const sortedData = [...allCachedData].sort((a, b) => a.$time - b.$time);
        return sortedData;
      } else {
        logger.debug(`⚠️ 未找到匹配的缓存数据，需要重新获取`);
      }
    }

    return new Promise(async (resolve, _reject) => {
      let client: any = null;

      try {
        // 获取session和signature
        let session: string | null;
        let signature: string | null;

        if (customSession && customSignature) {
          session = customSession;
          signature = customSignature;
        } else {
          const credentials = await this.redisService.getCredentials();
          session = credentials.session;
          signature = credentials.signature;
        }

        if (!session || !signature) {
          throw new Error('Session or signature not found');
        }

        logger.debug(`创建 ${symbol.id} 的 Client，时间框架: ${timeframe}`);

        // 配置代理
        setupProxyEnvironment();
        const proxyUrl = getActiveProxyUrl();
        if (proxyUrl) {
          logger.debug('🌐 使用代理:', proxyUrl);
        } else {
          logger.warn('⚠️  未设置代理，可能无法访问TradingView API');
        }

        client = new Client({
          token: session,
          signature,
          server: "prodata"
        });

        const chart = new client.Session.Chart();
        let timeoutId: NodeJS.Timeout | undefined = undefined;

        const resolver = (data: any) => {
          if (timeoutId) {
            clearTimeout(timeoutId);
          }
          if (client) {
            client.end();
          }
          resolve(data);
        };

        // 设置市场数据 - 使用range和to参数
        const marketOptions: any = {
          timeframe,
          range: range,
          to: to,
          adjustment: "dividends"
        };
        
        chart.setMarket(symbol.id, marketOptions);

        logger.debug(`📡 请求温度计数据: range=${range}, to=${new Date(to * 1000).toISOString().split('T')[0]}`);

        let tempIndicator: any;
        
        if (preFetchedTempIndicator) {
          // 使用预获取的指标元数据，提高性能
          tempIndicator = preFetchedTempIndicator;
          logger.debug("🚀 使用预获取的温度计指标元数据");
        } else {
          // 传统方式：现在获取指标
          logger.debug("加载温度计指标...");
          tempIndicator = await getTVIndicator(
            getTradingViewConfig().defaultScriptId,
            getTradingViewConfig().defaultInterval,
            session,
            signature
          );
          
          logger.info("温度计指标已加载:", {
            id: tempIndicator.pineId,
            version: tempIndicator.pineVersion,
            description: tempIndicator.description
          });
        }

        if (tempIndicator) {
          const liveIndicator = new chart.Study(tempIndicator);

          // 添加错误处理监听
          liveIndicator.onError((error: any, details: any) => {
            logger.error('🚨 温度计指标错误:', error instanceof Error ? error.stack : undefined, error);
            if (details) logger.error('🔍 错误详情:', undefined, details);
            if (timeoutId) {
              clearTimeout(timeoutId);
            }
            resolver([]);
          });

          liveIndicator.onReady(() => {
            if (timeoutId) {
              clearTimeout(timeoutId);
            }
            logger.debug("温度计指标就绪!");
          });

          liveIndicator.onUpdate(async (changes: any) => {
            if ((global as any).TW_DEBUG) {
              logger.debug('🐛 Study Update Changes:', changes);
              logger.debug('🐛 Study Graphic Data:', liveIndicator.graphic);
              logger.debug('🐛 Study Strategy Report:', liveIndicator.strategyReport);
            }
            
            logger.debug(`📥 接收到 ${liveIndicator.periods?.length || 0} 个新数据点`);
            const newPeriods = liveIndicator.periods || [];
            
            if (newPeriods.length === 0) {
              logger.warn(`⚠️ 未接收到数据`);
              logger.error(liveIndicator);
              // 返回空数组，让上层的重试机制处理
              resolver([]);
              return;
            }
            
            // 过滤有效数据
            const filteredPeriods = newPeriods.filter((item: any) => 
              item.plot_0 !== undefined && 
              !isNaN(item.plot_0) && 
              item.plot_0 < 1e+99 && 
              item.plot_0 > 0
            );
            
            logger.debug(`🔍 过滤后数据: ${filteredPeriods.length}/${newPeriods.length} 个有效数据点`);
            
            let allData: any[] = [];
            
            if (cachedData.length > 0 && filteredPeriods.length > 0) {
              // 合并数据，去重（基于时间戳）
              const cachedTimestamps = new Set(cachedData.map((item: any) => item.$time));
              const uniqueNewPeriods = filteredPeriods.filter((item: any) => !cachedTimestamps.has(item.$time));
              
              allData = [...cachedData, ...uniqueNewPeriods];
              logger.debug(`🔄 合并数据: ${cachedData.length} 缓存 + ${uniqueNewPeriods.length} 新增 = ${allData.length} 总计`);
            } else if (filteredPeriods.length > 0) {
              allData = filteredPeriods;
              logger.debug(`📊 使用 ${allData.length} 个新数据点（无缓存合并）`);
            } else {
              logger.warn(`⚠️ 无有效数据点`);
              resolver([]);
              return;
            }
            
            // 按时间升序排序（最旧在前，最新在后）
            allData.sort((a: any, b: any) => a.$time - b.$time);
            
            // 确保返回精确的数据量
            if (allData.length > range) {
              allData = allData.slice(-range); // 取最新的range个数据点
              logger.debug(`📊 裁剪数据到精确范围: ${allData.length}个数据点`);
            }
            
            logger.info(`✅ 返回 ${allData.length} 个数据点 (range: ${range})`);
            
            // 保存数据到缓存
            if (useCache && allData.length > 0) {
              try {
                await cacheService.saveTemperatureData(symbol.id, timeframe, allData);
                logger.info(`💾 已更新缓存: ${allData.length} 个数据点`);
              } catch (error) {
                logger.warn(`缓存更新失败: ${error}`);
              }
            }
            
            resolver(allData);
          });

        } else {
          logger.error("获取温度计指标失败");
          resolver([]);
        }

        // 超时处理
        const TIMEOUT_MS = 30000; // 30秒超时
        const timeoutResolver = () => {
          const now = new Date().getTime();
          if (now - startTime > TIMEOUT_MS) {
            logger.error(`获取 ${symbol.id} 温度计指标超时 (${TIMEOUT_MS/1000}秒)`);
            resolver([]);
          } else {
            timeoutId = setTimeout(timeoutResolver, 1000);
          }
        };
        timeoutId = setTimeout(timeoutResolver, 1000);

      } catch (error) {
        logger.error('获取温度计指标时出错:', error instanceof Error ? error.stack : undefined, error);
        if (client) {
          try {
            client.end();
          } catch (endError) {
            logger.error('关闭客户端时出错:', endError instanceof Error ? endError.stack : undefined, endError);
          }
        }
        resolve([]);
      }
    });
  }


  /**
   * 获取单个请求的最大数据量限制
   */
  private getMaxSingleRequestSize(_timeframe: string): number {
    return 1000; // 统一限制为1000个数据点，不区分周期和品种
  }



  /**
   * 获取每个数据点对应的时间间隔（秒）
   */
  private getSecondsPerDataPoint(timeframe: string): number {
    switch (timeframe.toUpperCase()) {
      case '1M':
      case '1MIN':
        return 60; // 1分钟
      case '5M':
      case '5MIN':
        return 300; // 5分钟
      case '15M':
      case '15MIN':
        return 900; // 15分钟
      case '30M':
      case '30MIN':
        return 1800; // 30分钟
      case '1H':
        return 3600; // 1小时
      case '2H':
        return 7200; // 2小时
      case '4H':
        return 14400; // 4小时
      case '1D':
        return 86400; // 1天
      case '1W':
        return 604800; // 1周
      default:
        return 86400; // 默认1天
    }
  }



  /**
   * 从API结果中提取数值
   */
  private extractValue(result: any): number | null {
    if (typeof result === 'number') {
      return result;
    }

    if (result && typeof result === 'object') {
      // 尝试不同的可能字段
      if (typeof result.value === 'number') return result.value;
      if (typeof result.data === 'number') return result.data;
      if (typeof result.result === 'number') return result.result;
      if (typeof result.last === 'number') return result.last;
      if (typeof result.close === 'number') return result.close;

      // 如果是数组，尝试获取最后一个值
      if (Array.isArray(result) && result.length > 0) {
        const lastValue = result[result.length - 1];
        if (typeof lastValue === 'number') return lastValue;
        if (lastValue && typeof lastValue.value === 'number') return lastValue.value;
        if (lastValue && typeof lastValue.close === 'number') return lastValue.close;
      }

      // 尝试深度搜索数值
      for (const key in result) {
        const value = result[key];
        if (typeof value === 'number' && !isNaN(value)) {
          return value;
        }
        if (Array.isArray(value) && value.length > 0) {
          const lastItem = value[value.length - 1];
          if (typeof lastItem === 'number') return lastItem;
        }
      }
    }

    logger.warn('Could not extract numeric value from result:', result);
    return null;
  }

  /**
   * 批量获取多个时间间隔的指标数据
   */
  async getMultipleIndicators(
    scriptId: string = getTradingViewConfig().defaultScriptId,
    versions: string[] = [getTradingViewConfig().defaultInterval]  // 改为版本列表，而不是时间间隔
  ): Promise<IndicatorResult[]> {
    const results: IndicatorResult[] = [];

    for (const version of versions) {
      logger.debug(`Fetching indicator for version: ${version}`);

      const result = await this.getIndicator(scriptId, version);
      results.push({
        ...result,
        symbol: `${result.symbol || 'Unknown'}_${version}`
      });

      // 添加延迟避免API限制
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    return results;
  }

  /**
   * 更新Redis中的session和signature
   */
  async updateCredentials(session: string, signature: string): Promise<void> {
    try {
      await this.redisService.updateCredentials(session, signature);
      logger.info('Credentials updated successfully');
    } catch (error) {
      logger.error('Error updating credentials:', error instanceof Error ? error.stack : undefined, error);
      throw error;
    }
  }

  /**
   * 检查连接状态
   */
  async checkConnection(): Promise<boolean> {
    try {
      // 先尝试连接Redis
      await this.redisService.connect();
      
      // 检查cookie是否有效
      const isValidCookie = await this.redisService.isValidCookie();
      
      if (!isValidCookie) {
        logger.warn('❌ Redis cookie无效或未设置');
        logger.info('💡 请使用以下命令设置cookie:');
        logger.info('   docker exec -it <redis-container> redis-cli');
        logger.info('   SET cookie "sessionid=your_session_value;sessionid_sign=your_signature_value;"');
        return false;
      }

      return true;
    } catch (error) {
      logger.error('Connection check failed:', error instanceof Error ? error.stack : undefined, error);
      return false;
    }
  }

  /**
   * 关闭连接
   */
  async disconnect(): Promise<void> {
    await this.redisService.disconnect();
  }

  /**
   * 调试方法：打印当前cookie信息
   */
  async debugCredentials(): Promise<void> {
    await this.redisService.debugCookie();
  }

  /**
   * 测试API连接
   */
  async testConnection(): Promise<boolean> {
    try {
      logger.info('Testing API connection...');

      const testResult = await this.getIndicator(
        getTradingViewConfig().defaultScriptId,
        "1D"
      );

      const isSuccessful = !testResult.error && testResult.value !== null;
      logger.info(`Connection test result: ${isSuccessful ? 'SUCCESS' : 'FAILED'}`);

      return isSuccessful;
    } catch (error) {
      logger.error('Connection test failed:', error instanceof Error ? error.stack : undefined, error);
      return false;
    }
  }

  /**
   * 获取指标的详细信息（用于调试）
   */
  async getIndicatorDebug(
    scriptId: string = getTradingViewConfig().defaultScriptId
  ): Promise<any> {
    try {
      const credentials = await this.redisService.getCredentials();

      if (!credentials.session || !credentials.signature) {
        throw new Error('Missing credentials');
      }

      logger.debug('Debug API call with full logging...');
      logger.debug('ScriptId:', scriptId);
      logger.debug('Session:', credentials.session);
      logger.debug('Signature:', credentials.signature);

      const result = await getTVIndicator(
        scriptId,
        "last",  // 使用固定版本号
        credentials.session,
        credentials.signature
      );

      logger.debug('Raw API response:');
      logger.debug('Type:', typeof result);
      logger.debug('Value:', result);
      logger.debug('JSON:', JSON.stringify(result, null, 2));

      return result;
    } catch (error) {
      logger.error('Debug call failed:', error instanceof Error ? error.stack : undefined, error);
      throw error;
    }
  }


  /**
   * 清空所有缓存
   */
  async clearAllCache(): Promise<void> {
    try {
      logger.info('🗑️ Clearing all temperature data cache...');
      await cacheService.clearCache();
      logger.info('✅ All cache cleared');
    } catch (error) {
      logger.error('Failed to clear cache:', error instanceof Error ? error.stack : undefined, error);
      throw error;
    }
  }

  /**
   * 获取缓存统计信息
   */
  async getCacheStats(): Promise<any> {
    try {
      const stats = await cacheService.getCacheStats();
      logger.info('📊 Cache Statistics:');
      logger.info(`   Total files: ${stats.totalFiles}`);
      logger.info(`   Total size: ${(stats.totalSize / 1024 / 1024).toFixed(2)} MB`);
      logger.info(`   Valid files: ${stats.validFiles}`);
      return stats;
    } catch (error) {
      logger.error('Failed to get cache stats:', error instanceof Error ? error.stack : undefined, error);
      throw error;
    }
  }

  /**
   * 检查特定数据的缓存状态
   */
  async checkCacheStatus(symbol: string, timeframe: string, to?: number, range?: number): Promise<boolean> {
    try {
      const requestStartTime = to && range ? to - (range * this.getSecondsPerDataPoint(timeframe)) : 0;
      const requestEndTime = to || 0;
      const bestCache = await cacheService.findBestTemperatureCache(symbol, timeframe, requestStartTime, requestEndTime);
      const isValid = bestCache !== null;
      const keyInfo = to && range ? ` (to=${new Date(to * 1000).toISOString().split('T')[0]}, range=${range})` : '';
      logger.info(`Cache status for ${symbol}:${timeframe}${keyInfo}: ${isValid ? 'Valid' : 'Invalid/Missing'}`);
      return isValid;
    } catch (error) {
      logger.error(`Failed to check cache status for ${symbol}:${timeframe}:`, error instanceof Error ? error.stack : undefined, error);
      return false;
    }
  }


  /**
   * 解析温度计指标数据
   */
  parseTemperatureData(periods: any[]): IndicatorResult {
    try {
      if (!periods || periods.length === 0) {
        return {
          value: null,
          timestamp: Date.now(),
          error: 'No temperature data available'
        };
      }

      const lastPeriod = periods[0];

      // 尝试提取plot_0（温度计分数）
      let temperatureValue = null;

      if (lastPeriod && typeof lastPeriod.plot_0 === 'number') {
        temperatureValue = lastPeriod.plot_0;
      }

      return {
        value: temperatureValue,
        timestamp: lastPeriod?.$time ? lastPeriod.$time * 1000 : Date.now(),
        symbol: 'Temperature',
      };
    } catch (error) {
      logger.error('Error parsing temperature data:', error instanceof Error ? error.stack : undefined, error);
      return {
        value: null,
        timestamp: Date.now(),
        error: 'Failed to parse temperature data'
      };
    }
  }
}

// 导出单例实例
export const thermometerIndicator = new ThermometerIndicator();

// 便捷方法，直接使用示例中的调用方式
export async function getIndicator(
  scriptId: string,
  interval: string,
  session?: string,
  signature?: string
): Promise<IndicatorResult> {
  return thermometerIndicator.getIndicator(scriptId, interval, session, signature);
}

