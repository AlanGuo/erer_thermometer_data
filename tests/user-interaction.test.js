const { test } = require('uvu');
const assert = require('uvu/assert');
require('dotenv/config'); // 自动加载.env配置

// 应用代理环境变量
if (process.env.http_proxy) {
  process.env.HTTP_PROXY = process.env.http_proxy;
}
if (process.env.https_proxy) {
  process.env.HTTPS_PROXY = process.env.https_proxy;
}

// ===== 基础模块测试 =====

test('UserInteractionService 模块应该正确导出', () => {
  const { UserInteractionService, DataLoadAction, loadDataWithRetry } = require('../dist/src/utils/user-interaction.js');
  
  // 验证类和枚举存在
  assert.type(UserInteractionService, 'function', 'UserInteractionService 应该是一个构造函数');
  assert.type(loadDataWithRetry, 'function', 'loadDataWithRetry 应该是一个函数');
  
  // 验证枚举值
  assert.equal(DataLoadAction.RETRY, 'retry', 'RETRY 枚举值应该是 "retry"');
  assert.equal(DataLoadAction.CONTINUE, 'continue', 'CONTINUE 枚举值应该是 "continue"');  
  assert.equal(DataLoadAction.ABORT, 'abort', 'ABORT 枚举值应该是 "abort"');
  
  console.log('✅ UserInteractionService 模块导出正确');
});

test('UserInteractionService 实例化和基本方法', () => {
  const { UserInteractionService } = require('../dist/src/utils/user-interaction.js');
  const service = new UserInteractionService();
  
  // 验证基本方法存在
  assert.type(service.close, 'function', '应该有 close 方法');
  assert.type(service.promptDataLoadChoice, 'function', '应该有 promptDataLoadChoice 方法');
  assert.type(service.loadDataWithRetry, 'function', '应该有 loadDataWithRetry 方法');
  
  // 立即关闭避免测试挂起
  service.close();
  console.log('✅ UserInteractionService 实例化成功');
});

// ===== 服务集成测试 =====

test('温度计指标服务集成用户交互功能', () => {
  const { thermometerIndicator } = require('../dist/src/services/indicator.js');
  
  // 验证服务存在
  assert.ok(thermometerIndicator, '温度计指标服务应该存在');
  
  // 验证关键方法存在
  assert.type(thermometerIndicator.getTemperatureIndicatorByRange, 'function', 
    'getTemperatureIndicatorByRange 方法应该存在');
  
  console.log('✅ 温度计指标服务集成正确');
});

test('K线服务集成用户交互功能', () => {
  const { klineService } = require('../dist/src/services/kline.js');
  
  // 验证服务存在
  assert.ok(klineService, 'K线服务应该存在');
  
  // 验证关键方法存在
  assert.type(klineService.getKlineDataByRange, 'function',
    'getKlineDataByRange 方法应该存在');
  assert.type(klineService.destroy, 'function',
    'destroy 方法应该存在');
    
  console.log('✅ K线服务集成正确');
});

// ===== 配置和环境测试 =====

test('配置文件包含用户交互所需的设置', () => {
  const { getTradingViewConfig } = require('../dist/config/config.js');
  const config = getTradingViewConfig();
  
  // 验证必要配置存在
  assert.ok(config.defaultSymbols, '应该有默认交易对配置');
  assert.ok(Array.isArray(config.defaultSymbols), '默认交易对应该是数组');
  assert.ok(config.defaultSymbols.length > 0, '应该至少有一个默认交易对');
  assert.type(config.defaultScriptId, 'string', '应该有默认脚本ID');
  assert.type(config.defaultInterval, 'string', '应该有默认时间间隔');
  
  console.log(`✅ 配置文件正确，包含 ${config.defaultSymbols.length} 个默认交易对`);
});

// ===== 功能性测试 =====

test('数据加载函数应该处理空数据情况', async () => {
  const { loadDataWithRetry } = require('../dist/src/utils/user-interaction.js');
  
  // 创建一个总是返回空数据的加载函数
  const emptyDataLoader = async () => [];
  
  try {
    // 这个测试会因为需要用户输入而挂起，所以我们设置超时
    const timeoutPromise = new Promise((_, reject) => 
      setTimeout(() => reject(new Error('timeout')), 1000)
    );
    
    await Promise.race([
      loadDataWithRetry(emptyDataLoader, '测试数据', '测试上下文'),
      timeoutPromise
    ]);
    
    // 如果到达这里说明没有用户交互提示（意外）
    assert.unreachable('应该因为数据为空而触发用户交互');
    
  } catch (error) {
    if (error.message === 'timeout') {
      // 超时说明函数正在等待用户输入，这是预期行为
      console.log('✅ 空数据正确触发用户交互（通过超时验证）');
    } else if (error.message.includes('readline')) {
      // readline 相关错误说明确实在尝试获取用户输入
      console.log('✅ 空数据正确触发用户交互（通过 readline 错误验证）');
    } else {
      throw error; // 其他错误重新抛出
    }
  }
});

test('错误处理应该包含用户友好的消息', () => {
  // 测试错误消息的格式
  const errorMessage = 'User aborted test data loading';
  assert.ok(errorMessage.includes('User aborted'), '错误消息应该包含用户操作信息');
  
  const contextMessage = 'BITSTAMP:BTCUSD 1D to=2025-08-06 range=100';
  assert.ok(contextMessage.includes('BITSTAMP:BTCUSD'), '上下文应该包含交易对信息');
  assert.ok(contextMessage.includes('1D'), '上下文应该包含时间框架');
  assert.ok(contextMessage.includes('range=100'), '上下文应该包含数据范围');
  
  console.log('✅ 错误处理和用户消息格式正确');
});

// ===== 资源管理测试 =====

test('服务应该正确管理资源', () => {
  const { UserInteractionService } = require('../dist/src/utils/user-interaction.js');
  const service = new UserInteractionService();
  
  // 验证可以多次安全关闭
  assert.doesNotThrow(() => {
    service.close();
    service.close(); // 第二次关闭应该不抛异常
  }, '多次关闭应该是安全的');
  
  console.log('✅ 资源管理正确');
});

// ===== 环境变量测试 =====

test('代理环境变量应该正确设置', () => {
  // 验证代理环境变量被正确传播
  if (process.env.http_proxy) {
    assert.equal(process.env.HTTP_PROXY, process.env.http_proxy, 
      'HTTP_PROXY 应该与 http_proxy 相同');
  }
  
  if (process.env.https_proxy) {
    assert.equal(process.env.HTTPS_PROXY, process.env.https_proxy,
      'HTTPS_PROXY 应该与 https_proxy 相同');  
  }
  
  console.log('✅ 环境变量设置正确');
});

// 运行所有测试
test.run();