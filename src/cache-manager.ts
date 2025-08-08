// Load environment variables first
require('dotenv').config();

import { thermometerIndicator } from './services/indicator';
import { cacheService } from './services/cache';
import { getTradingViewConfig } from '../config/config';

/**
 * 缓存管理工具
 * 提供缓存操作的命令行接口
 */

async function showHelp() {
  console.log(`
📦 温度计数据缓存管理工具

使用方法:
  yarn cache-manager <command> [options]

命令:
  stats                           - 显示缓存统计信息
  clear                          - 清空所有缓存
  check <symbol> <timeframe>     - 检查特定数据的缓存状态
  refresh <symbol> <timeframe>   - 强制刷新特定数据的缓存
  preload <symbol> <timeframe>   - 预加载数据到缓存

示例:
  yarn cache-manager stats
  yarn cache-manager check ${getTradingViewConfig().defaultSymbols[0]} ${getTradingViewConfig().supportedIntervals[0]}
  yarn cache-manager refresh ${getTradingViewConfig().defaultSymbols[0]} ${getTradingViewConfig().supportedIntervals[0]}
  yarn cache-manager preload ${getTradingViewConfig().defaultSymbols[0]} ${getTradingViewConfig().supportedIntervals[0]}
  `);
}

async function showStats() {
  console.log('📊 获取缓存统计信息...\n');
  
  try {
    const stats = await thermometerIndicator.getCacheStats();
    
    if (stats.totalFiles === 0) {
      console.log('💭 当前没有缓存文件');
      return;
    }
    
    const validPercent = stats.totalFiles > 0 ? (stats.validFiles / stats.totalFiles * 100).toFixed(1) : 0;
    
    console.log('═'.repeat(50));
    console.log(`📁 总文件数: ${stats.totalFiles}`);
    console.log(`💽 总大小: ${(stats.totalSize / 1024 / 1024).toFixed(2)} MB`);
    console.log(`✅ 有效文件: ${stats.validFiles} (${validPercent}%)`);
    console.log('═'.repeat(50));
    
  } catch (error) {
    console.error('❌ 获取缓存统计失败:', error);
  }
}

async function clearCache() {
  console.log('🗑️ 清空所有缓存...\n');
  
  try {
    await thermometerIndicator.clearAllCache();
    console.log('✅ 所有缓存已清空');
    
  } catch (error) {
    console.error('❌ 清空缓存失败:', error);
  }
}

async function checkCacheStatus(symbol: string, timeframe: string) {
  console.log(`🔍 检查缓存状态: ${symbol}:${timeframe}\n`);
  
  try {
    const isValid = await thermometerIndicator.checkCacheStatus(symbol, timeframe);
    
    if (isValid) {
      console.log(`✅ 缓存有效: ${symbol}:${timeframe}`);
    } else {
      console.log(`❌ 缓存无效或不存在: ${symbol}:${timeframe}`);
      console.log(`💡 可以运行 'yarn cache-manager preload ${symbol} ${timeframe}' 预加载数据`);
    }
    
  } catch (error) {
    console.error(`❌ 检查缓存状态失败:`, error);
  }
}

async function refreshCache(symbol: string, timeframe: string) {
  console.log(`🔄 强制刷新缓存: ${symbol}:${timeframe}\n`);
  
  try {
    // 清理所有相关的缓存文件 (包括新旧格式)
    const cleanedCount = await cacheService.cleanupCacheByPattern(symbol, timeframe);
    console.log(`🗑️ 清理了 ${cleanedCount} 个相关缓存文件`);
    
    // 获取新数据（使用当前时间往前1000个数据点）
    const now = Math.floor(Date.now() / 1000);
    const data = await thermometerIndicator.getTemperatureIndicatorByRange(
      { id: symbol }, 
      timeframe, 
      now, 
      1000, 
      undefined, 
      undefined, 
      false // 强制不使用缓存
    );
    
    // 保存新缓存
    if (data.length > 0) {
      await cacheService.saveTemperatureData(symbol, timeframe, data);
    }
    
    if (data.length > 0) {
      console.log(`✅ 缓存刷新成功: ${symbol}:${timeframe} (${data.length} 个数据点)`);
      
      // 显示数据概览
      const latestPoint = data[0];
      if (latestPoint && latestPoint.plot_0 !== undefined) {
        const timestamp = new Date(latestPoint.$time * 1000).toISOString();
        console.log(`📊 最新温度值: ${latestPoint.plot_0.toFixed(2)} (${timestamp})`);
      }
    } else {
      console.log(`⚠️ 刷新缓存完成，但没有获取到数据`);
    }
    
  } catch (error) {
    console.error(`❌ 刷新缓存失败:`, error);
  }
}

async function preloadData(symbol: string, timeframe: string) {
  console.log(`📥 预加载数据到缓存: ${symbol}:${timeframe}\n`);
  
  try {
    // 检查缓存是否已存在（使用示例时间范围）
    const endTime = Math.floor(Date.now() / 1000);
    const range = 200; // 默认检查200个数据点
    const startTime = endTime - (range * 86400); // 假设1天间隔
    const bestCache = await cacheService.findBestTemperatureCache(symbol, timeframe, startTime, endTime);
    const isValid = bestCache !== null;
    
    if (isValid) {
      console.log(`✅ 缓存已存在且有效: ${symbol}:${timeframe}`);
      console.log(`💡 如需强制刷新，请使用 'yarn cache-manager refresh ${symbol} ${timeframe}'`);
      return;
    }
    
    // 获取数据并缓存（获取最近1000个数据点）
    const now = Math.floor(Date.now() / 1000);
    const data = await thermometerIndicator.getTemperatureIndicatorByRange({ id: symbol }, timeframe, now, 1000);
    
    if (data.length > 0) {
      console.log(`✅ 预加载成功: ${symbol}:${timeframe} (${data.length} 个数据点)`);
      
      // 显示数据概览
      const latestPoint = data[0];
      if (latestPoint && latestPoint.plot_0 !== undefined) {
        const timestamp = new Date(latestPoint.$time * 1000).toISOString();
        console.log(`📊 最新温度值: ${latestPoint.plot_0.toFixed(2)} (${timestamp})`);
      }
    } else {
      console.log(`⚠️ 预加载完成，但没有获取到数据`);
    }
    
  } catch (error) {
    console.error(`❌ 预加载数据失败:`, error);
  }
}

async function main() {
  const args = process.argv.slice(2);
  
  if (args.length === 0 || args[0] === 'help' || args[0] === '--help' || args[0] === '-h') {
    await showHelp();
    return;
  }
  
  const command = args[0];
  
  try {
    switch (command) {
      case 'stats':
        await showStats();
        break;
        
      case 'clear':
        await clearCache();
        break;
        
      case 'check':
        if (args.length < 3) {
          console.error('❌ 错误: check 命令需要 symbol 和 timeframe 参数');
          console.log(`示例: yarn cache-manager check ${getTradingViewConfig().defaultSymbols[0]} ${getTradingViewConfig().supportedIntervals[0]}`);
          process.exit(1);
        }
        await checkCacheStatus(args[1], args[2]);
        break;
        
      case 'refresh':
        if (args.length < 3) {
          console.error('❌ 错误: refresh 命令需要 symbol 和 timeframe 参数');
          console.log(`示例: yarn cache-manager refresh ${getTradingViewConfig().defaultSymbols[0]} ${getTradingViewConfig().supportedIntervals[0]}`);
          process.exit(1);
        }
        await refreshCache(args[1], args[2]);
        break;
        
      case 'preload':
        if (args.length < 3) {
          console.error('❌ 错误: preload 命令需要 symbol 和 timeframe 参数');
          console.log(`示例: yarn cache-manager preload ${getTradingViewConfig().defaultSymbols[0]} ${getTradingViewConfig().supportedIntervals[0]}`);
          process.exit(1);
        }
        await preloadData(args[1], args[2]);
        break;
        
      default:
        console.error(`❌ 未知命令: ${command}`);
        await showHelp();
        process.exit(1);
    }
    
  } catch (error) {
    console.error('❌ 执行命令时发生错误:', error);
    process.exit(1);
  }
  
  console.log('\n✅ 操作完成');
  process.exit(0);
}

// 运行主函数
if (require.main === module) {
  main().catch((error) => {
    console.error('❌ 缓存管理失败:', error);
    process.exit(1);
  });
}

export { main as runCacheManager };