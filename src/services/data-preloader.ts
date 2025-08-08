// Load environment variables first
require('dotenv').config();

// Setup proxy environment variables
import { setupProxyEnvironment } from '../utils/proxy-setup';
setupProxyEnvironment();

import { thermometerIndicator } from './indicator';
import { klineService } from './kline';
import { cacheService, CacheAnalysis } from './cache';
import { Logger } from '../utils/logger';
import { getRedisInstance } from '../utils/redis';
import { getIndicator as getTVIndicator } from '@alandlguo/tradingview-api';
import { getTradingViewConfig } from '../../config/config';

/**
 * 数据预加载服务配置接口
 */
export interface DataPreloaderConfig {
  symbols: string[];
  timeframe: string;
  to: string;
  range: number;
  force?: boolean; // 强制刷新缓存
  incremental?: boolean; // 增量更新模式（默认启用）
}

/**
 * 数据预加载结果接口
 */
export interface PreloadResult {
  symbol: string;
  success: boolean;
  temperatureDataPoints: number;
  klineDataPoints: number;
  alignedDataPoints: number;
  error?: string;
  cached?: boolean; // 是否来自缓存
  incremental?: boolean; // 是否为增量更新
  cacheAnalysis?: {
    temperature: CacheAnalysis;
    market: CacheAnalysis;
  };
}

/**
 * 数据预加载服务类
 * 专门负责从TradingView API获取数据并缓存到本地
 */
export class DataPreloader {
  private logger: Logger;

  constructor(logger: Logger) {
    this.logger = logger;
  }

  /**
   * 预加载多个品种的数据（增强版本 - 支持智能增量更新）
   */
  async preloadMultiSymbolData(config: DataPreloaderConfig): Promise<PreloadResult[]> {
    const results: PreloadResult[] = [];
    
    // 默认启用增量更新
    const incrementalMode = config.incremental !== false;
    
    this.logger.info('🚀 开始数据预加载...');
    this.logger.info(`📊 目标品种: ${config.symbols.join(', ')}`);
    this.logger.info(`⏰ 时间周期: ${config.timeframe}`);
    this.logger.info(`📅 结束时间: ${config.to}`);
    this.logger.info(`📈 数据条数: ${config.range}`);
    this.logger.info(`🔄 更新模式: ${incrementalMode ? '智能增量更新' : '全量更新'}`);
    if (config.force) {
      this.logger.info('🔄 强制刷新缓存模式');
    }
    
    // 🚀 预先获取温度计指标元数据，所有品种共用（优化：只获取一次）
    let tempIndicator: any = null;
    try {
      this.logger.info('🔄 预获取温度计指标元数据（全局复用）...');
      const redisService = getRedisInstance();
      const credentials = await redisService.getCredentials();
      
      if (!credentials.session || !credentials.signature) {
        throw new Error('Session or signature not found');
      }
      
      tempIndicator = await getTVIndicator(
        getTradingViewConfig().defaultScriptId,
        getTradingViewConfig().defaultInterval,
        credentials.session,
        credentials.signature
      );
      
      if (!tempIndicator) {
        throw new Error('Failed to get temperature indicator metadata');
      }
      
      this.logger.info('✅ 温度计指标元数据预获取成功，将复用于所有品种:', {
        id: tempIndicator.pineId,
        version: tempIndicator.pineVersion,
        description: tempIndicator.description
      });
    } catch (error) {
      this.logger.error('❌ 预获取温度计指标元数据失败:', error instanceof Error ? error.stack : undefined, error);
      // 如果预获取失败，不退出，让每个品种自己获取
      this.logger.warn('⚠️  将回退到每个品种单独获取元数据');
    }
    
    // 计算请求的时间参数
    const endDate = new Date(config.to);
    endDate.setHours(23, 59, 59, 999);
    const endTimestamp = Math.floor(endDate.getTime() / 1000);
    
    // 对每个品种进行智能缓存分析和数据获取
    for (const symbol of config.symbols) {
      this.logger.info(`📊 分析 ${symbol} 缓存状态...`);
      
      try {
        // 分析温度计和市场数据的缓存覆盖情况
        const tempAnalysis = await cacheService.analyzeTemperatureCacheCoverage(
          symbol, 
          config.timeframe, 
          endTimestamp, 
          config.range
        );
        
        const marketAnalysis = await cacheService.analyzeMarketCacheCoverage(
          symbol, 
          config.timeframe, 
          endTimestamp, 
          config.range
        );
        
        // 决策：是否需要获取数据
        const shouldSkip = incrementalMode && !config.force && 
                          tempAnalysis.isFullyCovered && marketAnalysis.isFullyCovered;
        
        if (shouldSkip) {
          // 完全缓存覆盖，直接使用缓存数据统计
          this.logger.info(`✅ ${symbol}: 缓存完全覆盖，跳过获取`);
          results.push({
            symbol,
            success: true,
            temperatureDataPoints: tempAnalysis.cachedRange || config.range,
            klineDataPoints: marketAnalysis.cachedRange || config.range,
            alignedDataPoints: Math.min(tempAnalysis.cachedRange || config.range, marketAnalysis.cachedRange || config.range),
            cached: true,
            incremental: false,
            cacheAnalysis: {
              temperature: tempAnalysis,
              market: marketAnalysis
            }
          });
          continue;
        }
        
        // 需要获取数据（全量或增量）
        const isIncrementalUpdate = incrementalMode && !config.force && 
                                   (tempAnalysis.needsIncremental || marketAnalysis.needsIncremental);
        
        if (isIncrementalUpdate) {
          this.logger.info(`🔄 ${symbol}: 执行增量更新`);
          const result = await this.performIncrementalUpdate(symbol, config, tempAnalysis, marketAnalysis, tempIndicator);
          results.push(result);
        } else {
          this.logger.info(`📥 ${symbol}: 执行全量获取`);
          const result = await this.performFullDataLoad(symbol, config, tempIndicator);
          results.push(result);
        }
        
      } catch (error: any) {
        this.logger.error(`❌ ${symbol} 数据获取失败: ${error.message}`);
        results.push({
          symbol,
          success: false,
          temperatureDataPoints: 0,
          klineDataPoints: 0,
          alignedDataPoints: 0,
          error: error.message,
          incremental: false
        });
      }
    }
    
    return results;
  }

  /**
   * 检查缓存数据状态
   */
  async checkCacheStatus(config: DataPreloaderConfig): Promise<{ [symbol: string]: boolean }> {
    const status: { [symbol: string]: boolean } = {};
    
    for (const symbol of config.symbols) {
      try {
        // 检查温度计缓存
        const tempCacheExists = await thermometerIndicator.checkCacheStatus(
          symbol,
          config.timeframe,
          Math.floor(new Date(config.to).getTime() / 1000),
          config.range
        );
        
        // 检查K线缓存
        const klineCacheExists = await klineService.checkCacheStatus(
          symbol,
          config.timeframe,
          Math.floor(new Date(config.to).getTime() / 1000),
          config.range
        );
        
        status[symbol] = tempCacheExists && klineCacheExists;
      } catch (error) {
        status[symbol] = false;
      }
    }
    
    return status;
  }

  /**
   * 详细检查缓存数据状态（用于增量更新）
   */
  async checkCacheStatusDetailed(config: DataPreloaderConfig): Promise<{ 
    [symbol: string]: { 
      isValid: boolean; 
      temperaturePoints: number; 
      klinePoints: number; 
    }
  }> {
    const status: { 
      [symbol: string]: { 
        isValid: boolean; 
        temperaturePoints: number; 
        klinePoints: number; 
      }
    } = {};
    
    for (const symbol of config.symbols) {
      try {
        const endTimestamp = Math.floor(new Date(config.to).getTime() / 1000);
        
        // 检查温度计缓存
        const tempCacheExists = await thermometerIndicator.checkCacheStatus(
          symbol,
          config.timeframe,
          endTimestamp,
          config.range
        );
        
        // 检查K线缓存
        const klineCacheExists = await klineService.checkCacheStatus(
          symbol,
          config.timeframe,
          endTimestamp,
          config.range
        );
        
        let temperaturePoints = 0;
        let klinePoints = 0;
        
        // 如果缓存有效，获取数据点数量
        if (tempCacheExists && klineCacheExists) {
          try {
            // 尝试从缓存加载数据以获取准确的数据点数量
            const tempData = await thermometerIndicator.getTemperatureIndicatorByRange(
              { id: symbol },
              config.timeframe,
              endTimestamp,
              config.range,
              undefined,
              undefined,
              true, // 仅使用缓存
              undefined // 不需要元数据
            );
            
            const klineResponse = await klineService.getKlineDataByRange(
              symbol,
              config.timeframe,
              endTimestamp,
              config.range,
              true // 仅使用缓存
            );
            
            temperaturePoints = tempData ? tempData.length : 0;
            klinePoints = klineResponse?.candles ? klineResponse.candles.length : 0;
          } catch (cacheLoadError) {
            // 如果加载失败，标记为无效
            status[symbol] = { isValid: false, temperaturePoints: 0, klinePoints: 0 };
            continue;
          }
        }
        
        status[symbol] = {
          isValid: tempCacheExists && klineCacheExists && temperaturePoints > 0 && klinePoints > 0,
          temperaturePoints,
          klinePoints
        };
        
      } catch (error) {
        status[symbol] = { isValid: false, temperaturePoints: 0, klinePoints: 0 };
      }
    }
    
    return status;
  }

  /**
   * 清理指定品种的缓存数据
   */
  async clearCache(config: DataPreloaderConfig): Promise<void> {
    this.logger.info('🧹 开始清理缓存数据...');
    
    // 清理温度计缓存（只能清理全部缓存）
    try {
      await thermometerIndicator.clearAllCache();
      this.logger.info('🗑️ 温度计缓存已清理');
    } catch (error: any) {
      this.logger.warn(`⚠️ 温度计缓存清理失败: ${error.message}`);
    }
    
    // K线缓存清理（kline服务没有提供缓存清理方法，需要通过cache服务）
    try {
      // 注意：这里清理的是全局缓存，不是特定品种的缓存
      // 因为当前的kline服务没有提供按品种清理的功能
      this.logger.info('🗑️ K线缓存清理功能暂不可用 (服务未提供API)');
    } catch (error: any) {
      this.logger.warn(`⚠️ K线缓存清理失败: ${error.message}`);
    }
  }

  /**
   * 估算对齐后的数据点数量（简单实现，不做完整对齐）
   */
  private estimateAlignedDataPoints(temperatureData: any[], klineData: any[]): number {
    if (!temperatureData.length || !klineData.length) {
      return 0;
    }
    
    // 创建时间戳集合 - 温度计数据使用 $time 字段
    const tempTimestamps = new Set(temperatureData.map((item: any) => 
      item.$time || Math.floor((item.time || item.timestamp) / 1000)
    ));
    
    let alignedCount = 0;
    for (const kline of klineData) {
      const klineTimestamp = Math.floor(kline.timestamp / 1000);
      if (tempTimestamps.has(klineTimestamp)) {
        alignedCount++;
      }
    }
    
    return alignedCount;
  }

  /**
   * 合并温度计数据：去重、排序
   */
  private mergeTemperatureData(existingData: any[], newData: any[]): any[] {
    // 创建时间戳映射，用于去重
    const timestampMap = new Map<number, any>();
    
    // 添加现有数据
    existingData.forEach(item => {
      const timestamp = item.time || item.timestamp;
      const key = Math.floor(timestamp / 1000); // 转换为秒级时间戳作为key
      timestampMap.set(key, item);
    });
    
    // 添加新数据（会覆盖相同时间戳的旧数据）
    newData.forEach(item => {
      const timestamp = item.time || item.timestamp;
      const key = Math.floor(timestamp / 1000);
      timestampMap.set(key, item);
    });
    
    // 转换回数组并按时间排序
    const mergedData = Array.from(timestampMap.values());
    mergedData.sort((a, b) => {
      const aTime = a.time || a.timestamp;
      const bTime = b.time || b.timestamp;
      return aTime - bTime;
    });
    
    return mergedData;
  }

  /**
   * 合并市场数据：去重、排序
   */
  private mergeMarketData(existingData: any[], newData: any[]): any[] {
    // 创建时间戳映射，用于去重
    const timestampMap = new Map<number, any>();
    
    // 添加现有数据
    existingData.forEach(candle => {
      const key = Math.floor(candle.timestamp / 1000); // 转换为秒级时间戳作为key
      timestampMap.set(key, candle);
    });
    
    // 添加新数据（会覆盖相同时间戳的旧数据）
    newData.forEach(candle => {
      const key = Math.floor(candle.timestamp / 1000);
      timestampMap.set(key, candle);
    });
    
    // 转换回数组并按时间排序
    const mergedData = Array.from(timestampMap.values());
    mergedData.sort((a, b) => a.timestamp - b.timestamp);
    
    return mergedData;
  }

  /**
   * 执行增量数据更新
   */
  private async performIncrementalUpdate(
    symbol: string, 
    config: DataPreloaderConfig, 
    tempAnalysis: CacheAnalysis, 
    marketAnalysis: CacheAnalysis,
    tempIndicator: any
  ): Promise<PreloadResult> {
    const tempMissing = tempAnalysis.missingRanges[0];
    const marketMissing = marketAnalysis.missingRanges[0];
    
    if (!tempMissing && !marketMissing) {
      this.logger.warn(`${symbol} 没有缺失数据，但被标记为需要增量更新`);
      return {
        symbol,
        success: true,
        temperatureDataPoints: 0,
        klineDataPoints: 0,
        alignedDataPoints: 0,
        incremental: true,
        cached: true
      };
    }

    // 分别记录温度计和市场数据的增量信息
    const tempIncrementalInfo = tempMissing ? `温度计${tempMissing.range}个点(到${new Date(tempMissing.end * 1000).toISOString().split('T')[0]})` : '无';
    const marketIncrementalInfo = marketMissing ? `市场${marketMissing.range}个点(到${new Date(marketMissing.end * 1000).toISOString().split('T')[0]})` : '无';
    
    this.logger.info(`📈 ${symbol} 增量更新: ${tempIncrementalInfo}, ${marketIncrementalInfo}`);
    
    try {
      // 加载现有缓存数据
      let existingTempData: any[] = [];
      let existingMarketData: any[] = [];
      
      if (tempAnalysis.cacheFilePath) {
        const tempCache = await cacheService.findBestTemperatureCache(
          symbol, 
          config.timeframe, 
          tempAnalysis.requestStartTime, 
          tempAnalysis.requestEndTime
        );
        if (tempCache) {
          existingTempData = tempCache.data;
          this.logger.debug(`📦 加载现有温度计数据: ${existingTempData.length} 点`);
        }
      }
      
      if (marketAnalysis.cacheFilePath) {
        const marketCache = await cacheService.findBestMarketCache(
          symbol, 
          config.timeframe, 
          marketAnalysis.requestStartTime, 
          marketAnalysis.requestEndTime
        );
        if (marketCache) {
          existingMarketData = marketCache.data;
          this.logger.debug(`📦 加载现有市场数据: ${existingMarketData.length} 点`);
        }
      }
      
      // 获取增量数据 - 分别处理温度计和市场数据
      let newTempData: any[] = [];
      if (tempMissing && tempMissing.range > 0) {
        newTempData = await thermometerIndicator.getTemperatureIndicatorByRange(
          { id: symbol },
          config.timeframe,
          tempMissing.end,        // 使用温度计数据的结束时间
          tempMissing.range,      // 使用温度计数据的范围
          undefined,
          undefined,
          false, // 强制获取新数据，不使用缓存
          tempIndicator
        );
        this.logger.debug(`📥 获取新温度计数据: ${newTempData.length} 点`);
      }
      
      let newMarketData: any[] = [];
      if (marketMissing && marketMissing.range > 0) {
        const klineResponse = await klineService.getKlineDataByRange(
          symbol,
          config.timeframe,
          marketMissing.end,      // 使用市场数据的结束时间
          marketMissing.range,    // 使用市场数据的范围
          false // 强制获取新数据，不使用缓存
        );
        newMarketData = klineResponse.candles;
        this.logger.debug(`📥 获取新市场数据: ${newMarketData.length} 点`);
      }
      
      // 合并数据并保存
      const mergedTempData = this.mergeTemperatureData(existingTempData, newTempData);
      const mergedMarketData = this.mergeMarketData(existingMarketData, newMarketData);
      
      this.logger.info(`🔄 ${symbol} 数据合并完成: 温度 ${mergedTempData.length} 点, 市场 ${mergedMarketData.length} 点`);
      
      // 删除旧缓存文件
      if (tempAnalysis.cacheFilePath) {
        await cacheService.removeCacheFile(tempAnalysis.cacheFilePath);
      }
      if (marketAnalysis.cacheFilePath && marketAnalysis.cacheFilePath !== tempAnalysis.cacheFilePath) {
        await cacheService.removeCacheFile(marketAnalysis.cacheFilePath);
      }
      
      // 保存合并后的完整数据
      if (mergedTempData.length > 0) {
        await cacheService.saveTemperatureData(symbol, config.timeframe, mergedTempData);
      }
      if (mergedMarketData.length > 0) {
        await cacheService.saveMarketData(symbol, config.timeframe, mergedMarketData);
      }
      
      const alignedCount = this.estimateAlignedDataPoints(mergedTempData, mergedMarketData);
      
      return {
        symbol,
        success: true,
        temperatureDataPoints: mergedTempData.length,
        klineDataPoints: mergedMarketData.length,
        alignedDataPoints: alignedCount,
        incremental: true,
        cacheAnalysis: {
          temperature: tempAnalysis,
          market: marketAnalysis
        }
      };
      
    } catch (error: any) {
      this.logger.error(`❌ ${symbol} 增量更新失败: ${error.message}`);
      throw error;
    }
  }

  /**
   * 执行全量数据加载
   */
  private async performFullDataLoad(
    symbol: string, 
    config: DataPreloaderConfig, 
    tempIndicator: any
  ): Promise<PreloadResult> {
    const endDate = new Date(config.to);
    endDate.setHours(23, 59, 59, 999);
    const endTimestamp = Math.floor(endDate.getTime() / 1000);
    
    // 获取温度计数据（复用全局元数据）
    const temperatureData = await thermometerIndicator.getTemperatureIndicatorByRange(
      { id: symbol },
      config.timeframe,
      endTimestamp,
      config.range,
      undefined,
      undefined,
      !config.force, // 如果force=true则不使用缓存，force=false则使用缓存
      tempIndicator // 使用预获取的温度计指标元数据
    );
    
    // 获取K线数据
    const klineResponse = await klineService.getKlineDataByRange(
      symbol,
      config.timeframe,
      endTimestamp,
      config.range,
      !config.force // 如果force=true则不使用缓存，force=false则使用缓存
    );
    const klineData = klineResponse.candles;
    
    // 简单的数据对齐检查（不进行完整对齐，只统计）
    const alignedCount = this.estimateAlignedDataPoints(temperatureData, klineData);
    
    return {
      symbol,
      success: true,
      temperatureDataPoints: temperatureData.length,
      klineDataPoints: klineData.length,
      alignedDataPoints: alignedCount,
      incremental: false
    };
  }
}