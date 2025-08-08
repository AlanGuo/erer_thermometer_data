import { createInterface } from 'readline';

export interface UserChoice {
  retry: () => Promise<any>;
  continue: () => Promise<any>;
  abort: () => Promise<never>;
}

export enum DataLoadAction {
  RETRY = 'retry',
  CONTINUE = 'continue', 
  ABORT = 'abort'
}

export class UserInteractionService {
  private readline = createInterface({
    input: process.stdin,
    output: process.stdout
  });
  private isClosed = false;

  /**
   * 当数据未返回时给用户选择
   * @param dataType 数据类型（温度计数据或市场数据）
   * @param context 上下文信息（symbol, timeframe等）
   * @returns 用户选择的操作
   */
  async promptDataLoadChoice(dataType: string, context?: string): Promise<DataLoadAction> {
    const contextInfo = context ? ` (${context})` : '';
    
    console.log(`\n⚠️  ${dataType}${contextInfo} 数据未返回`);
    console.log('为保证数据质量，请选择下一步操作：');
    console.log('1. 重试 (retry) - 重新尝试获取数据');
    console.log('2. 继续 (continue) - 跳过该数据，继续后续处理');
    console.log('3. 跳过该品种 (abort) - 跳过当前品种，保存已获取数据');
    
    const choice = await this.promptUser('请输入选择 (1/retry, 2/continue, 3/abort): ');
    
    // 解析用户输入
    const normalizedChoice = choice.toLowerCase().trim();
    
    switch (normalizedChoice) {
      case '1':
      case 'retry':
      case 'r':
        return DataLoadAction.RETRY;
      case '2':
      case 'continue':
      case 'c':
        return DataLoadAction.CONTINUE;
      case '3':
      case 'abort':
      case 'a':
        return DataLoadAction.ABORT;
      default:
        console.log(`❌ 无效选择: ${choice}，默认选择重试`);
        return DataLoadAction.RETRY;
    }
  }

  /**
   * 通用用户输入提示
   */
  private promptUser(question: string): Promise<string> {
    return new Promise((resolve, reject) => {
      if (this.isClosed) {
        reject(new Error('readline interface was closed'));
        return;
      }
      
      this.readline.question(question, (answer) => {
        resolve(answer);
      });
    });
  }

  /**
   * 关闭readline接口
   */
  close(): void {
    if (!this.isClosed) {
      this.isClosed = true;
      this.readline.close();
    }
  }

  /**
   * 带重试逻辑的数据加载函数
   * @param loadFunction 数据加载函数
   * @param dataType 数据类型名称
   * @param context 上下文信息
   * @param maxRetries 最大重试次数，默认3次
   * @returns 加载的数据或null（如果用户选择继续）
   */
  async loadDataWithRetry<T>(
    loadFunction: () => Promise<T>,
    dataType: string,
    context?: string,
    maxRetries: number = 3
  ): Promise<T | null> {
    let retryCount = 0;

    while (retryCount <= maxRetries) {
      try {
        const data = await loadFunction();
        
        // 检查数据是否有效
        if (this.isDataValid(data)) {
          return data;
        }

        // 数据无效，询问用户
        const action = await this.promptDataLoadChoice(dataType, context);
        
        switch (action) {
          case DataLoadAction.RETRY:
            retryCount++;
            if (retryCount > maxRetries) {
              console.log(`❌ 已达到最大重试次数 (${maxRetries})，${dataType}加载失败`);
              throw new Error(`Maximum retry attempts (${maxRetries}) reached for ${dataType}`);
            }
            console.log(`🔄 重试中... (${retryCount}/${maxRetries})`);
            continue;
            
          case DataLoadAction.CONTINUE:
            console.log(`⏭️  跳过${dataType}，继续后续处理`);
            return null;
            
          case DataLoadAction.ABORT:
            console.log(`🛑 用户选择跳过当前品种，返回空数据`);
            return null; // 返回空数据，让上层继续处理下一个品种
        }
      } catch (error) {
        console.error(`❌ ${dataType}加载出错:`, error.message);
        
        const action = await this.promptDataLoadChoice(`${dataType}(错误: ${error.message})`, context);
        
        switch (action) {
          case DataLoadAction.RETRY:
            retryCount++;
            if (retryCount > maxRetries) {
              console.log(`❌ 已达到最大重试次数 (${maxRetries})，${dataType}加载失败`);
              throw error;
            }
            console.log(`🔄 重试中... (${retryCount}/${maxRetries})`);
            continue;
            
          case DataLoadAction.CONTINUE:
            console.log(`⏭️  跳过${dataType}，继续后续处理`);
            return null;
            
          case DataLoadAction.ABORT:
            console.log(`🛑 用户选择跳过当前品种，返回空数据`);
            return null; // 返回空数据，让上层继续处理下一个品种
        }
      }
    }

    throw new Error(`Failed to load ${dataType} after ${maxRetries} retries`);
  }

  /**
   * 检查数据是否有效
   */
  private isDataValid(data: any): boolean {
    if (data === null || data === undefined) {
      return false;
    }
    
    if (Array.isArray(data)) {
      return data.length > 0;
    }
    
    if (typeof data === 'object') {
      // 检查是否为空对象
      if (Object.keys(data).length === 0) {
        return false;
      }
      
      // 特殊检查：K线数据
      if (data.candles && Array.isArray(data.candles)) {
        return data.candles.length > 0;
      }
      
      // 特殊检查：温度计数据
      if (data.hasOwnProperty('value')) {
        return data.value !== null && data.value !== undefined;
      }
    }
    
    return true;
  }
}

// 导出单例实例
export const userInteractionService = new UserInteractionService();

// 便捷方法
export async function promptDataLoadChoice(dataType: string, context?: string): Promise<DataLoadAction> {
  return userInteractionService.promptDataLoadChoice(dataType, context);
}

export async function loadDataWithRetry<T>(
  loadFunction: () => Promise<T>,
  dataType: string,
  context?: string,
  maxRetries: number = 3
): Promise<T | null> {
  return userInteractionService.loadDataWithRetry(loadFunction, dataType, context, maxRetries);
}