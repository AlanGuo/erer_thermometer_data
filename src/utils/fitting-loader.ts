import * as fs from 'fs/promises';
import * as path from 'path';

export interface FittingParameters {
  weights: {
    rsi: number;
    macd: number;
    tsi: number;
    bb: number;
    stoch: number;
    ma: number;
  };
  rsiLength: number;
  smoothLength: number;
  tsiConfig: {
    length: number;
    smoothing: number;
  };
}

export interface FittingResult {
  id: string;
  metadata: {
    timestamp: string;
    symbol: string;
    timeframe: string;
    dataPoints: number;
  };
  result: {
    parameters: FittingParameters;
    metrics: {
      r2: number;
      rmse: number;
      mae: number;
      correlation: number;
    };
  };
}

/**
 * 根据ID加载拟合结果
 */
export async function loadFittingById(fittingId: string): Promise<FittingResult | null> {
  try {
    const baseDir = path.join(process.cwd(), 'data');
    const fittingDir = path.join(baseDir, 'fitting');
    
    // 只支持新的目录结构
    const directoryPath = path.join(fittingDir, fittingId);
    const reportPath = path.join(directoryPath, 'report.json');
    
    // 检查目录结构是否存在
    await fs.access(reportPath);
    
    // 读取report.json文件
    const reportData = await fs.readFile(reportPath, 'utf-8');
    const report = JSON.parse(reportData);
    
    console.log(`✅ 成功加载拟合ID: ${fittingId}`);
    console.log(`   品种: ${report.metadata.symbols ? report.metadata.symbols.join(', ') : 'Multi-Symbol'}`);
    console.log(`   时间框架: ${report.metadata.timeframe}`);
    console.log(`   全局R²: ${report.globalBest.performance.globalR2.toFixed(4)}`);
    
    // 转换为 FittingResult 格式以保持兼容性
    return {
      id: fittingId,
      metadata: {
        timestamp: report.metadata.timestamp,
        symbol: report.metadata.symbols ? report.metadata.symbols.join(',') : 'Multi-Symbol',
        timeframe: report.metadata.timeframe,
        dataPoints: report.metadata.range || report.metadata.dataRange
      },
      result: {
        parameters: report.globalBest.configuration.globalParameters,
        metrics: {
          r2: report.globalBest.performance.globalR2,
          rmse: report.globalBest.performance.averageRMSE || 0,
          mae: 0, // Not available in new format
          correlation: report.globalBest.performance.averageCorrelation || 0
        }
      }
    };
    
  } catch (error) {
    console.error(`❌ 加载拟合ID ${fittingId} 失败:`, error.message);
    console.error('💡 请确认拟合ID正确，或运行 yarn dev:multi-fitting 生成新的拟合结果');
    return null;
  }
}

/**
 * 列出所有可用的拟合ID
 */
export async function listAvailableFittingIds(): Promise<Array<{id: string, symbol: string, timeframe: string, r2: number, timestamp: string}>> {
  try {
    const baseDir = path.join(process.cwd(), 'data');
    const fittingDir = path.join(baseDir, 'fitting');
    const fittingList: Array<{id: string, symbol: string, timeframe: string, r2: number, timestamp: string}> = [];
    
    // 只扫描新格式的目录结构
    const entries = await fs.readdir(fittingDir, { withFileTypes: true });
    
    for (const entry of entries) {
      if (entry.isDirectory() && !['latest', 'fitting_backup'].includes(entry.name)) {
        const summaryPath = path.join(fittingDir, entry.name, 'summary.json');
        try {
          const summaryData = await fs.readFile(summaryPath, 'utf-8');
          const summary = JSON.parse(summaryData);
          
          fittingList.push({
            id: entry.name,
            symbol: summary.metadata.symbols ? summary.metadata.symbols.join(',') : 'Multi-Symbol',
            timeframe: summary.metadata.timeframe,
            r2: summary.performance.globalR2,
            timestamp: summary.metadata.timestamp
          });
        } catch (summaryError) {
          // 忽略无法读取的目录
          continue;
        }
      }
    }
    
    if (fittingList.length === 0) {
      console.log('📋 未找到任何拟合结果，请运行 yarn dev:multi-fitting 生成新的拟合结果');
    }
    
    // 按R²降序排列
    fittingList.sort((a, b) => b.r2 - a.r2);
    
    return fittingList;
    
  } catch (error) {
    console.error('❌ 获取拟合ID列表失败:', error.message);
    return [];
  }
}

/**
 * 显示拟合ID列表
 */
export async function showFittingIdList(): Promise<void> {
  const fittingList = await listAvailableFittingIds();
  
  if (fittingList.length === 0) {
    console.log('📋 暂无可用的拟合结果');
    return;
  }
  
  console.log('📋 可用的拟合ID列表:');
  console.log('=====================================');
  
  fittingList.forEach((fitting, index) => {
    const date = new Date(fitting.timestamp).toLocaleDateString();
    console.log(`${index + 1}. ID: ${fitting.id}`);
    console.log(`   品种: ${fitting.symbol} | 时间框架: ${fitting.timeframe}`);
    console.log(`   R²: ${fitting.r2.toFixed(4)} | 日期: ${date}`);
    console.log('');
  });
  
  console.log('💡 使用方法: yarn dev:compare --fitting-id <ID>');
}