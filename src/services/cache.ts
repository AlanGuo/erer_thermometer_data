import { promises as fs } from 'fs';
import * as path from 'path';
import { Logger } from '../utils/logger';
import { getIntervalSeconds } from '../utils/timeframe-utils';

const logger = new Logger('CacheService');

export interface CachedTemperatureData {
  symbol: string;
  timeframe: string;
  data: any[];
  timestamp: number;
  startTime: number; // 数据开始时间戳（秒）
  endTime: number;   // 数据结束时间戳（秒）
  dataPoints: number; // 数据点数
}

export interface CachedMarketData {
  symbol: string;
  timeframe: string;
  candles: any[];
  timestamp: number;
  startTime: number; // 数据开始时间戳（秒）
  endTime: number;   // 数据结束时间戳（秒）
  dataPoints: number; // 数据点数
}

export interface CacheConfig {
  baseDir: string;
  maxFileSize: number; // Maximum file size in bytes
}

/**
 * 缓存覆盖分析结果
 */
export interface CacheAnalysis {
  hasCache: boolean;            // 是否存在缓存
  isFullyCovered: boolean;      // 请求范围是否完全被缓存覆盖
  hasPartialCoverage: boolean;  // 是否有部分覆盖
  needsIncremental: boolean;    // 是否需要增量更新
  
  // 时间范围信息（Unix时间戳，秒）
  cachedStartTime?: number;
  cachedEndTime?: number;
  requestStartTime: number;
  requestEndTime: number;
  
  // 缓存文件信息
  cacheFilePath?: string;
  cachedRange?: number;
  
  // 缺失的时间范围（需要增量获取）
  missingRanges: Array<{start: number, end: number, range: number}>;
}

export class CacheService {
  private config: CacheConfig;

  constructor(config?: Partial<CacheConfig>) {
    this.config = {
      baseDir: path.join(process.cwd(), 'data', 'cache'),
      maxFileSize: 50 * 1024 * 1024, // 50MB default
      ...config
    };
  }

  /**
   * Generate cache key for temperature data using time range format
   * Format: temp_{symbol}_{timeframe}_{startDate}_{endDate}
   */
  private getTempCacheKey(symbol: string, timeframe: string, startTime: number, endTime: number): string {
    const cleanSymbol = symbol.replace(/[^a-zA-Z0-9]/g, '_');
    const startDate = new Date(startTime * 1000).toISOString().split('T')[0]; // YYYY-MM-DD
    const endDate = new Date(endTime * 1000).toISOString().split('T')[0]; // YYYY-MM-DD
    return `temp_${cleanSymbol}_${timeframe}_${startDate}_${endDate}`;
  }

  /**
   * Generate cache key for market data using time range format  
   * Format: market_{symbol}_{timeframe}_{startDate}_{endDate}
   */
  private getMarketCacheKey(symbol: string, timeframe: string, startTime: number, endTime: number): string {
    const cleanSymbol = symbol.replace(/[^a-zA-Z0-9]/g, '_');
    const startDate = new Date(startTime * 1000).toISOString().split('T')[0]; // YYYY-MM-DD
    const endDate = new Date(endTime * 1000).toISOString().split('T')[0]; // YYYY-MM-DD
    return `market_${cleanSymbol}_${timeframe}_${startDate}_${endDate}`;
  }

  /**
   * Parse cache file name to extract time range information
   * Returns null if file name doesn't match expected format
   */
  private parseCacheFileName(fileName: string): { 
    type: 'temp' | 'market', 
    symbol: string, 
    timeframe: string, 
    startTime: number, 
    endTime: number 
  } | null {
    const match = fileName.match(/^(temp|market)_(.+)_([^_]+)_(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})\.json$/);
    if (!match) return null;

    const [, type, symbol, timeframe, startDate, endDate] = match;
    const startTime = Math.floor(new Date(startDate + 'T00:00:00.000Z').getTime() / 1000);
    const endTime = Math.floor(new Date(endDate + 'T23:59:59.999Z').getTime() / 1000);

    return {
      type: type as 'temp' | 'market',
      symbol: symbol.replace(/_/g, ':'), // Convert back to original symbol format
      timeframe,
      startTime,
      endTime
    };
  }

  /**
   * Calculate actual time boundaries from data points
   */
  private calculateDataTimeBoundaries(data: any[], dataType: 'temperature' | 'market'): { startTime: number, endTime: number } {
    if (data.length === 0) {
      return { startTime: 0, endTime: 0 };
    }

    let timestamps: number[] = [];
    
    if (dataType === 'temperature') {
      // Temperature data: extract timestamps from time or timestamp field
      timestamps = data.map(item => {
        const rawTimestamp = item.time || item.timestamp || item.$time;
        return this.normalizeTimestamp(rawTimestamp);
      }).filter(ts => !isNaN(ts) && ts > 0);
    } else {
      // Market data: extract timestamps from candles
      timestamps = data.map(candle => {
        const rawTimestamp = candle.timestamp;
        return this.normalizeTimestamp(rawTimestamp);
      }).filter(ts => !isNaN(ts) && ts > 0);
    }

    if (timestamps.length === 0) {
      logger.error(`No valid timestamps found in ${dataType} data`);
      // Return current time as fallback
      const now = Math.floor(Date.now() / 1000);
      return { startTime: now, endTime: now };
    }

    timestamps.sort((a, b) => a - b);
    return {
      startTime: timestamps[0],
      endTime: timestamps[timestamps.length - 1]
    };
  }

  /**
   * Normalize timestamp to seconds (Unix timestamp)
   * Handles various timestamp formats: seconds, milliseconds, strings
   */
  private normalizeTimestamp(rawTimestamp: any): number {
    if (rawTimestamp === null || rawTimestamp === undefined) {
      return NaN;
    }

    let timestamp: number;
    
    // Convert string to number if needed
    if (typeof rawTimestamp === 'string') {
      timestamp = parseFloat(rawTimestamp);
      if (isNaN(timestamp)) {
        return NaN;
      }
    } else if (typeof rawTimestamp === 'number') {
      timestamp = rawTimestamp;
    } else {
      return NaN;
    }

    // Detect if timestamp is in milliseconds (if > year 2000 in seconds)
    if (timestamp > 946684800000) {
      // Convert milliseconds to seconds
      return Math.floor(timestamp / 1000);
    } else if (timestamp > 946684800) {
      // Already in seconds
      return Math.floor(timestamp);
    } else {
      // Invalid timestamp (too old)
      return NaN;
    }
  }

  /**
   * Get cache file path
   */
  private getCacheFilePath(cacheKey: string): string {
    return path.join(this.config.baseDir, `${cacheKey}.json`);
  }

  /**
   * Ensure cache directory exists
   */
  private async ensureCacheDir(): Promise<void> {
    try {
      await fs.mkdir(this.config.baseDir, { recursive: true });
    } catch (error) {
      logger.error(`Failed to create cache directory: ${error}`);
      throw error;
    }
  }

  /**
   * Save temperature data to cache using time range format
   */
  async saveTemperatureData(
    symbol: string,
    timeframe: string,
    data: any[]
  ): Promise<void> {
    try {
      if (data.length === 0) {
        logger.warn(`No temperature data to cache for ${symbol}:${timeframe}`);
        return;
      }

      await this.ensureCacheDir();

      // Calculate actual time boundaries from data
      const { startTime, endTime } = this.calculateDataTimeBoundaries(data, 'temperature');
      
      // Validate time boundaries
      if (isNaN(startTime) || isNaN(endTime) || startTime <= 0 || endTime <= 0) {
        logger.error(`Invalid time boundaries for ${symbol}:${timeframe}: startTime=${startTime}, endTime=${endTime}`);
        logger.debug(`Sample data points:`, data.slice(0, 3).map(item => ({
          time: item.time,
          timestamp: item.timestamp,
          $time: item.$time
        })));
        throw new Error(`Invalid time boundaries: startTime=${startTime}, endTime=${endTime}`);
      }
      
      const cacheKey = this.getTempCacheKey(symbol, timeframe, startTime, endTime);
      const filePath = this.getCacheFilePath(cacheKey);

      const cachedData: CachedTemperatureData = {
        symbol,
        timeframe,
        data,
        timestamp: Date.now(),
        startTime,
        endTime,
        dataPoints: data.length
      };

      const jsonData = JSON.stringify(cachedData, null, 2);
      
      // Check file size
      if (Buffer.byteLength(jsonData, 'utf8') > this.config.maxFileSize) {
        logger.warn(`Cache data too large for ${cacheKey}, skipping save`);
        return;
      }

      try {
        await fs.writeFile(filePath, jsonData, 'utf8');
        logger.debug(`Cached temperature data for ${symbol}:${timeframe} (${data.length} points, ${new Date(startTime * 1000).toISOString().split('T')[0]} ~ ${new Date(endTime * 1000).toISOString().split('T')[0]})`);
      } catch (writeError) {
        if (writeError.code === 'EPIPE') {
          logger.warn(`Cache file write interrupted for ${symbol}:${timeframe}, retrying...`);
          // 尝试重新保存一次
          try {
            await fs.writeFile(filePath, jsonData, 'utf8');
            logger.debug(`Cached temperature data for ${symbol}:${timeframe} (${data.length} points) - retry successful`);
          } catch (retryError) {
            logger.error(`Failed to save cache for ${symbol}:${timeframe} after retry: ${retryError}`);
            throw retryError;
          }
        } else {
          throw writeError;
        }
      }
    } catch (error) {
      logger.error(`Failed to save temperature cache for ${symbol}:${timeframe}: ${error}`);
      throw error;
    }
  }

  /**
   * Find the best matching temperature cache file for a time range request
   */
  async findBestTemperatureCache(
    symbol: string,
    timeframe: string,
    requestStartTime: number,
    requestEndTime: number
  ): Promise<{ data: any[], filePath: string } | null> {
    try {
      const files = await fs.readdir(this.config.baseDir);
      const cleanSymbol = symbol.replace(/[^a-zA-Z0-9]/g, '_');
      const tempPattern = `temp_${cleanSymbol}_${timeframe}_`;
      
      let bestMatch: {
        data: CachedTemperatureData;
        filePath: string;
        coverage: number;
      } | null = null;

      for (const file of files) {
        if (file.startsWith(tempPattern) && file.endsWith('.json')) {
          try {
            const parsedInfo = this.parseCacheFileName(file);
            if (!parsedInfo || parsedInfo.type !== 'temp' || parsedInfo.symbol !== symbol || parsedInfo.timeframe !== timeframe) {
              continue;
            }

            const filePath = path.join(this.config.baseDir, file);
            const fileContent = await fs.readFile(filePath, 'utf8');
            const cachedData: CachedTemperatureData = JSON.parse(fileContent);
            
            // Calculate overlap and coverage
            const overlapStart = Math.max(cachedData.startTime, requestStartTime);
            const overlapEnd = Math.min(cachedData.endTime, requestEndTime);
            const overlapDuration = Math.max(0, overlapEnd - overlapStart);
            const requestDuration = requestEndTime - requestStartTime;
            const coverage = overlapDuration / requestDuration;
            
            if (coverage > 0 && (!bestMatch || coverage > bestMatch.coverage)) {
              bestMatch = {
                data: cachedData,
                filePath,
                coverage
              };
            }
          } catch (fileError) {
            logger.warn(`Failed to parse cache file ${file}: ${fileError.message}`);
            continue;
          }
        }
      }

      if (bestMatch) {
        logger.debug(`Found temperature cache with ${(bestMatch.coverage * 100).toFixed(1)}% coverage for ${symbol}:${timeframe}`);
        return {
          data: bestMatch.data.data,
          filePath: bestMatch.filePath
        };
      }

      return null;
    } catch (error) {
      logger.error(`Failed to find temperature cache for ${symbol}:${timeframe}: ${error}`);
      return null;
    }
  }

  /**
   * 分析温度计缓存覆盖情况（时间范围版本）
   */
  async analyzeTemperatureCacheCoverage(symbol: string, timeframe: string, to: number, range: number): Promise<CacheAnalysis> {
    const requestStartTime = to - (range * getIntervalSeconds(timeframe));
    const requestEndTime = to;
    
    const baseAnalysis: CacheAnalysis = {
      hasCache: false,
      isFullyCovered: false,
      hasPartialCoverage: false,
      needsIncremental: false,
      requestStartTime,
      requestEndTime,
      missingRanges: []
    };

    try {
      // 查找最佳匹配的缓存文件
      const bestCache = await this.findBestTemperatureCache(symbol, timeframe, requestStartTime, requestEndTime);
      
      if (!bestCache) {
        // 没有找到任何缓存，需要全量获取
        return {
          ...baseAnalysis,
          needsIncremental: false,
          missingRanges: [{
            start: requestStartTime,
            end: requestEndTime,
            range: range
          }]
        };
      }

      // 从缓存文件名解析时间范围信息
      const fileName = path.basename(bestCache.filePath);
      const parsedInfo = this.parseCacheFileName(fileName);
      
      if (!parsedInfo) {
        logger.warn(`Failed to parse cache file name: ${fileName}`);
        return baseAnalysis;
      }

      const cachedStartTime = parsedInfo.startTime;
      const cachedEndTime = parsedInfo.endTime;
      const isFullyCovered = cachedStartTime <= requestStartTime && cachedEndTime >= requestEndTime;
      
      const analysis: CacheAnalysis = {
        ...baseAnalysis,
        hasCache: true,
        isFullyCovered,
        hasPartialCoverage: !isFullyCovered,
        cachedStartTime,
        cachedEndTime,
        cacheFilePath: bestCache.filePath,
        cachedRange: bestCache.data.length
      };

      // 计算缺失的范围
      if (!isFullyCovered) {
        // 如果缓存的结束时间早于请求的结束时间，需要获取增量数据
        if (cachedEndTime < requestEndTime) {
          const incrementalStart = cachedEndTime + getIntervalSeconds(timeframe);
          const incrementalRange = Math.ceil((requestEndTime - incrementalStart) / getIntervalSeconds(timeframe)) + 1;
          
          if (incrementalRange > 0) {
            analysis.needsIncremental = true;
            analysis.missingRanges.push({
              start: incrementalStart,
              end: requestEndTime,
              range: incrementalRange
            });
          }
        }
      }

      return analysis;

    } catch (error) {
      logger.error(`Failed to analyze temperature cache coverage for ${symbol}:${timeframe}:`, error);
      return {
        ...baseAnalysis,
        needsIncremental: false,
        missingRanges: [{
          start: requestStartTime,
          end: requestEndTime,  
          range: range
        }]
      };
    }
  }



  /**
   * Save market data to cache using time range format
   */
  async saveMarketData(
    symbol: string,
    timeframe: string,
    candles: any[]
  ): Promise<void> {
    try {
      if (candles.length === 0) {
        logger.warn(`No market data to cache for ${symbol}:${timeframe}`);
        return;
      }

      await this.ensureCacheDir();

      // Calculate actual time boundaries from data
      const { startTime, endTime } = this.calculateDataTimeBoundaries(candles, 'market');
      
      // Validate time boundaries
      if (isNaN(startTime) || isNaN(endTime) || startTime <= 0 || endTime <= 0) {
        logger.error(`Invalid time boundaries for market ${symbol}:${timeframe}: startTime=${startTime}, endTime=${endTime}`);
        logger.debug(`Sample market data:`, candles.slice(0, 3).map(candle => ({
          timestamp: candle.timestamp,
          datetime: candle.datetime
        })));
        throw new Error(`Invalid market time boundaries: startTime=${startTime}, endTime=${endTime}`);
      }
      
      const cacheKey = this.getMarketCacheKey(symbol, timeframe, startTime, endTime);
      const filePath = this.getCacheFilePath(cacheKey);

      const cachedData: CachedMarketData = {
        symbol,
        timeframe,
        candles,
        timestamp: Date.now(),
        startTime,
        endTime,
        dataPoints: candles.length
      };

      const jsonData = JSON.stringify(cachedData, null, 2);
      
      // Check file size
      if (Buffer.byteLength(jsonData, 'utf8') > this.config.maxFileSize) {
        logger.warn(`Cache data too large for ${cacheKey}, skipping save`);
        return;
      }

      try {
        await fs.writeFile(filePath, jsonData, 'utf8');
        logger.debug(`Cached market data for ${symbol}:${timeframe} (${candles.length} candles, ${new Date(startTime * 1000).toISOString().split('T')[0]} ~ ${new Date(endTime * 1000).toISOString().split('T')[0]})`);
      } catch (writeError) {
        if (writeError.code === 'EPIPE') {
          logger.warn(`Market cache file write interrupted for ${symbol}:${timeframe}, retrying...`);
          // 尝试重新保存一次
          try {
            await fs.writeFile(filePath, jsonData, 'utf8');
            logger.debug(`Cached market data for ${symbol}:${timeframe} (${candles.length} candles) - retry successful`);
          } catch (retryError) {
            logger.error(`Failed to save market cache for ${symbol}:${timeframe} after retry: ${retryError}`);
            throw retryError;
          }
        } else {
          throw writeError;
        }
      }
    } catch (error) {
      logger.error(`Failed to save market cache for ${symbol}:${timeframe}: ${error}`);
      throw error;
    }
  }

  /**
   * Find the best matching market cache file for a time range request
   */
  async findBestMarketCache(
    symbol: string,
    timeframe: string,
    requestStartTime: number,
    requestEndTime: number
  ): Promise<{ data: any[], filePath: string } | null> {
    try {
      const files = await fs.readdir(this.config.baseDir);
      const cleanSymbol = symbol.replace(/[^a-zA-Z0-9]/g, '_');
      const marketPattern = `market_${cleanSymbol}_${timeframe}_`;
      
      let bestMatch: {
        data: CachedMarketData;
        filePath: string;
        coverage: number;
      } | null = null;

      for (const file of files) {
        if (file.startsWith(marketPattern) && file.endsWith('.json')) {
          try {
            const parsedInfo = this.parseCacheFileName(file);
            if (!parsedInfo || parsedInfo.type !== 'market' || parsedInfo.symbol !== symbol || parsedInfo.timeframe !== timeframe) {
              continue;
            }

            const filePath = path.join(this.config.baseDir, file);
            const fileContent = await fs.readFile(filePath, 'utf8');
            const cachedData: CachedMarketData = JSON.parse(fileContent);
            
            // Calculate overlap and coverage
            const overlapStart = Math.max(cachedData.startTime, requestStartTime);
            const overlapEnd = Math.min(cachedData.endTime, requestEndTime);
            const overlapDuration = Math.max(0, overlapEnd - overlapStart);
            const requestDuration = requestEndTime - requestStartTime;
            const coverage = overlapDuration / requestDuration;
            
            if (coverage > 0 && (!bestMatch || coverage > bestMatch.coverage)) {
              bestMatch = {
                data: cachedData,
                filePath,
                coverage
              };
            }
          } catch (fileError) {
            logger.warn(`Failed to parse market cache file ${file}: ${fileError.message}`);
            continue;
          }
        }
      }

      if (bestMatch) {
        logger.debug(`Found market cache with ${(bestMatch.coverage * 100).toFixed(1)}% coverage for ${symbol}:${timeframe}`);
        return {
          data: bestMatch.data.candles,
          filePath: bestMatch.filePath
        };
      }

      return null;
    } catch (error) {
      logger.error(`Failed to find market cache for ${symbol}:${timeframe}: ${error}`);
      return null;
    }
  }

  /**
   * Remove cache file by file path
   */
  async removeCacheFile(filePath: string): Promise<void> {
    try {
      await fs.unlink(filePath);
      logger.debug(`Removed cache file: ${path.basename(filePath)}`);
    } catch (error) {
      if ((error as any).code !== 'ENOENT') {
        logger.error(`Failed to remove cache file ${filePath}: ${error}`);
        throw error;
      }
    }
  }

  /**
   * Clean up all cache
   */
  async clearCache(): Promise<void> {
    try {
      const files = await fs.readdir(this.config.baseDir);
      
      for (const file of files) {
        if (file.endsWith('.json')) {
          const filePath = path.join(this.config.baseDir, file);
          await fs.unlink(filePath);
        }
      }

      logger.info(`Cleared all cache files (${files.length} files)`);

    } catch (error) {
      if ((error as any).code !== 'ENOENT') {
        logger.error(`Failed to clear cache: ${error}`);
        throw error;
      }
    }
  }

  /**
   * Get cache statistics
   */
  async getCacheStats(): Promise<{
    totalFiles: number;
    totalSize: number;
    validFiles: number;
  }> {
    const stats = {
      totalFiles: 0,
      totalSize: 0,
      validFiles: 0
    };

    try {
      await this.ensureCacheDir();
      const files = await fs.readdir(this.config.baseDir);

      for (const file of files) {
        if (file.endsWith('.json')) {
          const filePath = path.join(this.config.baseDir, file);
          
          try {
            const fileStat = await fs.stat(filePath);
            stats.totalFiles++;
            stats.totalSize += fileStat.size;

            const fileContent = await fs.readFile(filePath, 'utf8');
            const cachedData: CachedTemperatureData = JSON.parse(fileContent);

            stats.validFiles++;
          } catch (error) {
            stats.totalFiles++;
            // Count corrupted files but not as valid
          }
        }
      }

    } catch (error) {
      logger.error(`Failed to get cache stats: ${error}`);
    }

    return stats;
  }

  /**
   * 分析市场数据缓存覆盖情况（时间范围版本）
   */
  async analyzeMarketCacheCoverage(symbol: string, timeframe: string, to: number, range: number): Promise<CacheAnalysis> {
    const requestStartTime = to - (range * getIntervalSeconds(timeframe));
    const requestEndTime = to;
    
    const baseAnalysis: CacheAnalysis = {
      hasCache: false,
      isFullyCovered: false,
      hasPartialCoverage: false,
      needsIncremental: false,
      requestStartTime,
      requestEndTime,
      missingRanges: []
    };

    try {
      // 查找最佳匹配的缓存文件
      const bestCache = await this.findBestMarketCache(symbol, timeframe, requestStartTime, requestEndTime);
      
      if (!bestCache) {
        // 没有找到任何缓存，需要全量获取
        return {
          ...baseAnalysis,
          needsIncremental: false,
          missingRanges: [{
            start: requestStartTime,
            end: requestEndTime,
            range: range
          }]
        };
      }

      // 从缓存文件名解析时间范围信息
      const fileName = path.basename(bestCache.filePath);
      const parsedInfo = this.parseCacheFileName(fileName);
      
      if (!parsedInfo) {
        logger.warn(`Failed to parse market cache file name: ${fileName}`);
        return baseAnalysis;
      }

      const cachedStartTime = parsedInfo.startTime;
      const cachedEndTime = parsedInfo.endTime;
      const isFullyCovered = cachedStartTime <= requestStartTime && cachedEndTime >= requestEndTime;
      
      const analysis: CacheAnalysis = {
        ...baseAnalysis,
        hasCache: true,
        isFullyCovered,
        hasPartialCoverage: !isFullyCovered,
        cachedStartTime,
        cachedEndTime,
        cacheFilePath: bestCache.filePath,
        cachedRange: bestCache.data.length
      };

      // 计算缺失的范围
      if (!isFullyCovered) {
        // 如果缓存的结束时间早于请求的结束时间，需要获取增量数据
        if (cachedEndTime < requestEndTime) {
          const incrementalStart = cachedEndTime + getIntervalSeconds(timeframe);
          const incrementalRange = Math.ceil((requestEndTime - incrementalStart) / getIntervalSeconds(timeframe)) + 1;
          
          if (incrementalRange > 0) {
            analysis.missingRanges.push({
              start: incrementalStart,
              end: requestEndTime,
              range: incrementalRange
            });
          }
        }
      }

      // Only set needsIncremental to true if there are actually missing ranges
      analysis.needsIncremental = analysis.missingRanges.length > 0;

      return analysis;

    } catch (error) {
      logger.error(`Failed to analyze market cache coverage for ${symbol}:${timeframe}:`, error);
      return {
        ...baseAnalysis,
        needsIncremental: false,
        missingRanges: [{
          start: requestStartTime,
          end: requestEndTime,  
          range: range
        }]
      };
    }
  }

  async cleanupCacheByPattern(symbol: string, timeframe: string): Promise<number> {
    let cleanedCount = 0;

    try {
      await this.ensureCacheDir();
      const files = await fs.readdir(this.config.baseDir);
      
      // Generate base patterns for both temperature and market data
      const tempBasePattern = `temp_${symbol.replace(/[^a-zA-Z0-9]/g, '_')}_${timeframe}`;
      const marketBasePattern = `market_${symbol.replace(/[^a-zA-Z0-9]/g, '_')}_${timeframe}`;

      for (const file of files) {
        if (file.endsWith('.json')) {
          const baseName = file.replace('.json', '');
          
          // Check if file matches our pattern (both old and new formats)
          if (baseName === tempBasePattern || 
              baseName === marketBasePattern ||
              baseName.startsWith(`${tempBasePattern}_`) ||
              baseName.startsWith(`${marketBasePattern}_`)) {
            
            const filePath = path.join(this.config.baseDir, file);
            
            try {
              await fs.unlink(filePath);
              cleanedCount++;
              logger.debug(`Cleaned up cache file: ${file}`);
            } catch (error) {
              logger.warn(`Failed to delete cache file ${file}: ${error}`);
            }
          }
        }
      }

      if (cleanedCount > 0) {
        logger.info(`Cleaned up ${cleanedCount} cache files for ${symbol}:${timeframe}`);
      }

    } catch (error) {
      logger.error(`Failed to cleanup cache by pattern for ${symbol}:${timeframe}: ${error}`);
    }

    return cleanedCount;
  }
}

// Export singleton instance
export const cacheService = new CacheService();