import { createClient, RedisClientType } from 'redis';
import { Logger } from './logger';

const logger = new Logger('RedisService');

export class RedisService {
  private client: RedisClientType;
  private connected: boolean = false;

  constructor(url?: string) {
    this.client = createClient({
      url: url || 'redis://localhost:6379'
    });

    this.client.on('error', (err) => {
      logger.error('Redis Client Error:', err instanceof Error ? err.stack : undefined, err);
    });

    this.client.on('connect', () => {
      logger.info('Redis Client Connected');
      this.connected = true;
    });

    this.client.on('disconnect', () => {
      logger.info('Redis Client Disconnected');
      this.connected = false;
    });
  }

  async connect(): Promise<void> {
    if (!this.connected) {
      await this.client.connect();
    }
  }

  async disconnect(): Promise<void> {
    if (this.connected) {
      await this.client.disconnect();
    }
  }

  /**
   * 从cookie字符串中解析sessionid
   * cookie格式: "sessionid=value;sessionid_sign=value;"
   */
  private parseCookie(cookieString: string): { sessionid?: string; signature?: string } {
    const result: { sessionid?: string; signature?: string } = {};
    
    if (!cookieString) return result;
    
    // 分割cookie字符串
    const cookies = cookieString.split(';');
    
    for (const cookie of cookies) {
      const trimmed = cookie.trim();
      if (trimmed.startsWith('sessionid=')) {
        result.sessionid = trimmed.replace('sessionid=', '');
      } else if (trimmed.startsWith('sessionid_sign=')) {
        result.signature = trimmed.replace('sessionid_sign=', '');
      }
    }
    
    return result;
  }

  /**
   * 获取完整的cookie字符串
   */
  async getCookie(): Promise<string | null> {
    try {
      await this.connect();
      return await this.client.get('cookie');
    } catch (error) {
      logger.error('Error getting cookie from Redis:', error instanceof Error ? error.stack : undefined, error);
      return null;
    }
  }

  /**
   * 从Redis中获取并解析sessionid
   */
  async getSession(): Promise<string | null> {
    try {
      const cookieString = await this.getCookie();
      if (!cookieString) return null;
      
      const parsed = this.parseCookie(cookieString);
      return parsed.sessionid || null;
    } catch (error) {
      logger.error('Error getting session from Redis:', error instanceof Error ? error.stack : undefined, error);
      return null;
    }
  }

  /**
   * 从Redis中获取并解析signature
   */
  async getSignature(): Promise<string | null> {
    try {
      const cookieString = await this.getCookie();
      if (!cookieString) return null;
      
      const parsed = this.parseCookie(cookieString);
      return parsed.signature || null;
    } catch (error) {
      logger.error('Error getting signature from Redis:', error instanceof Error ? error.stack : undefined, error);
      return null;
    }
  }

  /**
   * 获取解析后的session和signature
   */
  async getCredentials(): Promise<{ session: string | null; signature: string | null }> {
    try {
      const cookieString = await this.getCookie();
      if (!cookieString) {
        return { session: null, signature: null };
      }
      
      const parsed = this.parseCookie(cookieString);
      return {
        session: parsed.sessionid || null,
        signature: parsed.signature || null
      };
    } catch (error) {
      logger.error('Error getting credentials from Redis:', error instanceof Error ? error.stack : undefined, error);
      return { session: null, signature: null };
    }
  }

  /**
   * 设置完整的cookie字符串
   */
  async setCookie(cookieString: string): Promise<void> {
    try {
      await this.connect();
      await this.client.set('cookie', cookieString);
    } catch (error) {
      logger.error('Error setting cookie in Redis:', error instanceof Error ? error.stack : undefined, error);
    }
  }

  /**
   * 更新cookie中的sessionid
   */
  async setSession(session: string): Promise<void> {
    try {
      const currentCookie = await this.getCookie() || '';
      const parsed = this.parseCookie(currentCookie);
      
      // 构建新的cookie字符串
      const newCookie = `sessionid=${session};sessionid_sign=${parsed.signature || ''};`;
      await this.setCookie(newCookie);
    } catch (error) {
      logger.error('Error setting session in Redis:', error instanceof Error ? error.stack : undefined, error);
    }
  }

  /**
   * 更新cookie中的signature
   */
  async setSignature(signature: string): Promise<void> {
    try {
      const currentCookie = await this.getCookie() || '';
      const parsed = this.parseCookie(currentCookie);
      
      // 构建新的cookie字符串
      const newCookie = `sessionid=${parsed.sessionid || ''};sessionid_sign=${signature};`;
      await this.setCookie(newCookie);
    } catch (error) {
      logger.error('Error setting signature in Redis:', error instanceof Error ? error.stack : undefined, error);
    }
  }

  /**
   * 同时更新session和signature
   */
  async updateCredentials(session: string, signature: string): Promise<void> {
    try {
      const newCookie = `sessionid=${session};sessionid_sign=${signature};`;
      await this.setCookie(newCookie);
    } catch (error) {
      logger.error('Error updating credentials in Redis:', error instanceof Error ? error.stack : undefined, error);
    }
  }

  /**
   * 检查cookie是否有效（包含sessionid和signature）
   */
  async isValidCookie(): Promise<boolean> {
    try {
      const credentials = await this.getCredentials();
      return !!(credentials.session && credentials.signature);
    } catch (error) {
      logger.error('Error checking cookie validity:', error instanceof Error ? error.stack : undefined, error);
      return false;
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  /**
   * 打印当前cookie信息（用于调试）
   */
  async debugCookie(): Promise<void> {
    try {
      const cookieString = await this.getCookie();
      const credentials = await this.getCredentials();
      
      logger.debug('=== Cookie Debug Info ===');
      logger.debug('Raw cookie:', cookieString);
      logger.debug('Parsed session:', credentials.session);
      logger.debug('Parsed signature:', credentials.signature);
      logger.debug('Is valid:', await this.isValidCookie());
      logger.debug('========================');
    } catch (error) {
      logger.error('Error debugging cookie:', error instanceof Error ? error.stack : undefined, error);
    }
  }
}

// 单例模式
let redisInstance: RedisService | null = null;

export const getRedisInstance = (url?: string): RedisService => {
  if (!redisInstance) {
    redisInstance = new RedisService(url);
  }
  return redisInstance;
};