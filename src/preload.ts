// Load environment variables first
require('dotenv').config();

// Setup proxy environment variables
import { setupProxyEnvironment } from './utils/proxy-setup';
setupProxyEnvironment();

import { DataPreloader, DataPreloaderConfig, PreloadResult } from './services/data-preloader';
import { Logger } from './utils/logger';
import { thermometerIndicator } from './services/indicator';

/**
 * 数据预加载工具
 * 专门负责从TradingView API获取数据并缓存到本地，与拟合功能完全分离
 */

// 全局中断标志
let isInterrupted = false;

// 设置信号处理
process.on('SIGINT', () => {
  console.log('\n🛑 检测到中断信号 (Ctrl+C)，正在安全停止...');
  isInterrupted = true;
  
  // 给主循环一些时间来检查中断标志
  setTimeout(() => {
    console.log('⚠️ 强制退出程序');
    process.exit(0);
  }, 3000); // 3秒后强制退出
});

/**
 * 数据预加载主函数
 */
async function runDataPreload(config: DataPreloaderConfig & { 
  checkCache?: boolean; 
  clearCache?: boolean;
  incremental?: boolean;
}): Promise<void> {
  // 创建日志记录器
  const logger = new Logger('DataPreload');
  
  try {
    // 启动日志记录
    await logger.startLogging();
    
    logger.info('🚀 开始数据预加载任务...');
    logger.info(`📊 目标品种: ${config.symbols.join(', ')}`);
    logger.info(`⏰ 时间周期: ${config.timeframe}`);
    logger.info(`📅 结束时间: ${config.to}`);
    logger.info(`📈 数据条数: ${config.range}`);
    
    // 创建数据预加载器
    const preloader = new DataPreloader(logger);
    
    // 检查缓存状态
    if (config.checkCache) {
      console.log('\n📋 检查缓存状态...');
      const cacheStatus = await preloader.checkCacheStatus(config);
      
      console.log('\n缓存状态报告:');
      for (const [symbol, exists] of Object.entries(cacheStatus)) {
        console.log(`   ${symbol}: ${exists ? '✅ 已缓存' : '❌ 未缓存'}`);
      }
      
      const allCached = Object.values(cacheStatus).every(status => status);
      console.log(`\n总体状态: ${allCached ? '✅ 所有数据已缓存' : '⚠️ 部分数据缺失'}`);
      
      logger.info('✅ 缓存状态检查完成');
      await logger.stopLogging();
      return;
    }
    
    // 清理缓存
    if (config.clearCache) {
      console.log('\n🧹 清理缓存数据...');
      await preloader.clearCache(config);
      console.log('✅ 缓存清理完成');
      
      logger.info('✅ 缓存清理完成');
      await logger.stopLogging();
      return;
    }
    
    // 检查中断
    if (isInterrupted) {
      console.log('\n⚠️ 检测到中断信号，跳过数据预加载');
      logger.info('⚠️ 任务被用户中断');
      await logger.stopLogging();
      return;
    }
    
    // 执行数据预加载
    console.log('\n📥 开始数据预加载...');
    const results: PreloadResult[] = await preloader.preloadMultiSymbolData(config);
    
    // 输出预加载结果摘要
    console.log('\n📋 预加载结果摘要:');
    let successCount = 0;
    let cachedCount = 0;
    let updatedCount = 0;
    let totalTemperaturePoints = 0;
    let totalKlinePoints = 0;
    let totalAlignedPoints = 0;
    
    for (const result of results) {
      if (result.success) {
        successCount++;
        totalTemperaturePoints += result.temperatureDataPoints;
        totalKlinePoints += result.klineDataPoints;
        totalAlignedPoints += result.alignedDataPoints;
        
        const cacheIcon = result.cached ? '📦' : (result.incremental ? '🔄' : '🆕');
        const updateType = result.cached ? '缓存' : (result.incremental ? '增量' : '全量');
        console.log(`✅ ${result.symbol} ${cacheIcon}: 温度 ${result.temperatureDataPoints} 点, K线 ${result.klineDataPoints} 点, 对齐 ${result.alignedDataPoints} 点 (${updateType})`);
        
        if (result.cached) {
          cachedCount++;
        } else if (result.incremental) {
          // 增量更新也算作更新
          updatedCount++;
        } else {
          // 全量获取
          updatedCount++;
        }
      } else {
        console.log(`❌ ${result.symbol}: ${result.error}`);
        logger.error(`${result.symbol} 预加载失败: ${result.error}`); // 错误信息记录到日志
      }
    }
    
    console.log(`\n📊 汇总统计:`);
    console.log(`   成功品种: ${successCount}/${results.length}`);
    if (config.incremental !== false) {
      console.log(`   来自缓存: ${cachedCount} 个品种`);
      console.log(`   新获取/更新: ${updatedCount} 个品种`);
    }
    console.log(`   温度数据总计: ${totalTemperaturePoints} 点`);
    console.log(`   K线数据总计: ${totalKlinePoints} 点`);
    console.log(`   对齐数据总计: ${totalAlignedPoints} 点`);
    
    if (successCount === results.length) {
      console.log('\n🎉 所有数据预加载完成！现在可以运行拟合命令:');
      console.log(`   yarn dev:fitting --symbols=${config.symbols.join(',')}`);
    } else {
      console.log(`\n⚠️ ${results.length - successCount} 个品种加载失败，请检查日志或重试`);
      logger.warn(`预加载部分失败: ${results.length - successCount}/${results.length} 个品种失败`);
    }
    
    logger.info(`✅ 数据预加载完成 - 成功: ${successCount}/${results.length}`);
    
    // 停止日志记录
    await logger.stopLogging();
    
  } catch (error: any) {
    logger.error('❌ 数据预加载失败:', error);
    // 即使出错也要停止日志记录
    await logger.stopLogging();
    console.error('❌ 数据预加载失败:', error.message);
    throw error;
  }
}

// 如果直接运行此脚本
if (require.main === module) {
  (async () => {
    const args = process.argv.slice(2);
    
    if (args.includes('--help')) {
      console.log(`
🚀 数据预加载工具使用说明:

用途: 从TradingView API获取数据并缓存到本地，为拟合分析做准备

特性:
  ✨ 智能增量更新: 仅更新过期或缺失的数据 (默认启用)
  🚀 温度计元数据复用: 一次获取，多品种共享
  📦 高效缓存管理: 自动检测数据有效性

用法:
  yarn dev:preload --symbols=BITSTAMP:BTCUSD,AMEX:SPY --range=1000
  yarn dev:preload --symbols=BITSTAMP:BTCUSD,AMEX:SPY --check-cache
  yarn dev:preload --symbols=BITSTAMP:BTCUSD,AMEX:SPY --clear-cache

参数说明:
  --symbols=SYM1,SYM2,...  交易对列表，用逗号分隔 (必需)
  --to=YYYY-MM-DD          结束时间 (默认: 当前日期)
  --range=NUM              数据条数 (默认: 1000)
  --timeframe=PERIOD       时间周期 (默认: 1D)
  --incremental            启用增量更新 (默认启用)
  --no-incremental         禁用增量更新，强制全量更新
  --force                  强制刷新缓存，忽略已有缓存数据
  --check-cache            仅检查缓存状态，不执行预加载
  --clear-cache            清理指定品种的缓存数据
  --help                   显示此帮助信息

示例:
  # 智能增量预加载 (推荐)
  yarn dev:preload --symbols=BITSTAMP:BTCUSD,AMEX:SPY --range=2000
  
  # 强制全量更新
  yarn dev:preload --symbols=BITSTAMP:BTCUSD,AMEX:SPY --force
  
  # 禁用增量更新
  yarn dev:preload --symbols=BITSTAMP:BTCUSD,AMEX:SPY --no-incremental
  
  # 检查缓存状态
  yarn dev:preload --symbols=BITSTAMP:BTCUSD,AMEX:SPY --check-cache
  
  # 清理缓存
  yarn dev:preload --symbols=BITSTAMP:BTCUSD,AMEX:SPY --clear-cache

工作流程:
  1. 运行预加载: yarn dev:preload --symbols=BITSTAMP:BTCUSD,AMEX:SPY
  2. 运行拟合: yarn dev:fitting --symbols=BITSTAMP:BTCUSD,AMEX:SPY

输出图标说明:
  📦 = 来自缓存数据 (无需更新)
  🔄 = 增量更新数据 (智能追加)
  🆕 = 全量获取数据 (完整下载)
      `);
      process.exit(0);
    }
    
    // 解析参数
    let to = new Date().toISOString().split('T')[0];
    let range = 1000;
    let timeframe = '1D';
    let symbols: string[] = [];
    let force = false;
    let checkCache = false;
    let clearCache = false;
    let incremental = true; // 默认启用增量更新
    
    // 解析 --symbols 参数 (必需)
    const symbolsIndex = args.findIndex(arg => arg.startsWith('--symbols='));
    if (symbolsIndex !== -1) {
      const symbolsValue = args[symbolsIndex].split('=')[1];
      if (symbolsValue) {
        symbols = symbolsValue.split(',').map(s => s.trim()).filter(s => s.length > 0);
        if (symbols.length === 0) {
          console.error('❌ 错误: 未找到有效的交易对');
          console.error('   应使用 EXCHANGE:PAIR 格式，例如: BITSTAMP:BTCUSD,AMEX:SPY');
          process.exit(1);
        }
        console.log(`💱 目标品种: ${symbols.join(', ')}`);
      } else {
        console.error('❌ 错误: --symbols 参数值为空');
        process.exit(1);
      }
    } else {
      console.error('❌ 错误: 缺少 --symbols 参数');
      console.error('   使用 --help 查看详细说明');
      process.exit(1);
    }
    
    // 解析其他参数
    const toIndex = args.findIndex(arg => arg.startsWith('--to='));
    if (toIndex !== -1) {
      const toValue = args[toIndex].split('=')[1];
      if (toValue && toValue.match(/^\d{4}-\d{2}-\d{2}$/)) {
        to = toValue;
        console.log(`📅 结束时间: ${to}`);
      } else {
        console.warn(`⚠️ 无效的结束时间格式: ${toValue}，使用默认值: ${to}`);
      }
    }
    
    const rangeIndex = args.findIndex(arg => arg.startsWith('--range='));
    if (rangeIndex !== -1) {
      const rangeValue = parseInt(args[rangeIndex].split('=')[1]);
      if (!isNaN(rangeValue) && rangeValue > 0) {
        range = rangeValue;
        console.log(`📊 数据条数: ${range}`);
      } else {
        console.warn(`⚠️ 无效的数据条数: ${args[rangeIndex].split('=')[1]}，使用默认值: ${range}`);
      }
    }
    
    const timeframeIndex = args.findIndex(arg => arg.startsWith('--timeframe='));
    if (timeframeIndex !== -1) {
      const timeframeValue = args[timeframeIndex].split('=')[1];
      if (timeframeValue && ['1D', '4H', '1H', '30M', '15M', '5M', '1M'].includes(timeframeValue)) {
        timeframe = timeframeValue;
        console.log(`⏰ 时间周期: ${timeframe}`);
      } else {
        console.warn(`⚠️ 无效的时间周期: ${timeframeValue}，使用默认值: ${timeframe}`);
      }
    }
    
    // 解析功能参数
    if (args.includes('--force')) {
      force = true;
      console.log(`🔄 强制刷新缓存: 启用`);
    }
    
    if (args.includes('--incremental')) {
      incremental = true;
      console.log(`✨ 增量更新: 启用`);
    } else if (args.includes('--no-incremental')) {
      incremental = false;
      console.log(`✨ 增量更新: 禁用`);
    }
    
    if (args.includes('--check-cache')) {
      checkCache = true;
      console.log(`🔍 缓存检查模式: 启用`);
    }
    
    if (args.includes('--clear-cache')) {
      clearCache = true;
      console.log(`🧹 缓存清理模式: 启用`);
    }
    
    console.log(`\n🚀 开始数据预加载任务...`);
    console.log(`📊 品种数量: ${symbols.length}`);
    console.log(`🔄 更新模式: ${incremental ? '增量更新' : '全量更新'}`);
    if (!checkCache && !clearCache) {
      console.log(`💾 将缓存数据到本地文件系统`);
    }
    
    // 执行数据预加载
    runDataPreload({
      symbols,
      timeframe,
      to,
      range,
      force,
      incremental,
      checkCache,
      clearCache
    }).then(async () => {
      console.log('\n🎉 数据预加载任务完成，正在清理资源...');
      
      // 清理Redis连接
      try {
        await thermometerIndicator.disconnect();
        console.log('✅ Redis连接已关闭');
      } catch (error: any) {
        console.warn('⚠️ 关闭Redis连接时出错:', error.message);
      }
      
      console.log('👋 程序退出');
      process.exit(0);
    }).catch(async (error: any) => {
      console.error('❌ 数据预加载任务失败:', error);
      
      // 即使出错也要清理资源
      try {
        await thermometerIndicator.disconnect();
        console.log('✅ Redis连接已关闭');
      } catch (cleanupError: any) {
        console.warn('⚠️ 关闭Redis连接时出错:', cleanupError.message);
      }
      
      process.exit(1);
    });
  })();
}