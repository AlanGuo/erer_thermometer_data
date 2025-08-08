import { getProxyConfig } from '../../config/config';

/**
 * 代理配置设置工具
 * 统一处理代理环境变量的标准化
 */
export function setupProxyEnvironment(): void {
  const proxyConfig = getProxyConfig();
  
  // 标准化代理环境变量，确保大小写一致性
  if (proxyConfig.httpProxy) {
    process.env.HTTP_PROXY = proxyConfig.httpProxy;
    process.env.http_proxy = proxyConfig.httpProxy;
  }
  if (proxyConfig.httpsProxy) {
    process.env.HTTPS_PROXY = proxyConfig.httpsProxy;
    process.env.https_proxy = proxyConfig.httpsProxy;
  }
  if (process.env.all_proxy) {
    process.env.ALL_PROXY = process.env.all_proxy;
  }
}

/**
 * 获取当前有效的代理URL
 */
export function getActiveProxyUrl(): string | undefined {
  const proxyConfig = getProxyConfig();
  return proxyConfig.httpsProxy || proxyConfig.httpProxy;
}