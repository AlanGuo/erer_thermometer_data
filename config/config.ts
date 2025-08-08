require('dotenv').config();

export interface Config {
  redis: {
    url: string;
  };
  tradingView: {
    defaultScriptId: string;
    defaultInterval: string;
    supportedIntervals: string[];
    defaultSymbols: string[];
  };
  analysis: {
    fitting: {
      defaultMaxIterations: number;
      defaultTolerance: number;
      defaultLearningRate: number;
    };
    comparison: {
      defaultDataPoints: number;
      defaultTimeframes: string[];
      defaultSymbols: string[];
    };
  };
  adaptive: {
    preset: 'conservative' | 'balanced' | 'aggressive';
    perturbation: {
      basePerturbation: number;
      minPerturbation: number;
      maxPerturbation: number;
      adaptationRate: number;
      stagnationThreshold: number;
    };
    iteration: {
      baseMaxIterations: number;
      extensionThreshold: number;
      extensionStepSize: number;
      earlyStopThreshold: number;
    };
  };
  app: {
    nodeEnv: string;
    logLevel: string;
  };
  proxy: {
    httpProxy?: string;
    httpsProxy?: string;
  };
}

const config: Config = {
  redis: {
    url: process.env.REDIS_URL || 'redis://localhost:6379',
  },
  tradingView: {
    defaultScriptId: process.env.TV_SCRIPT_ID || 'PUB;3a3b305864334de19d201c39703fd01c',
    defaultInterval: process.env.TV_DEFAULT_INTERVAL || 'last',
    supportedIntervals: (process.env.TV_SUPPORTED_INTERVALS || '1D,4H,1H,30M,15M,5M,1M').split(','),
    defaultSymbols: (process.env.TV_DEFAULT_SYMBOLS || 'BITSTAMP:BTCUSD').split(','),
  },
  analysis: {
    fitting: {
      defaultMaxIterations: parseInt(process.env.FITTING_MAX_ITERATIONS || '300'),
      defaultTolerance: parseFloat(process.env.FITTING_TOLERANCE || '1e-7'),
      defaultLearningRate: parseFloat(process.env.FITTING_LEARNING_RATE || '0.005'),
    },
    comparison: {
      defaultDataPoints: parseInt(process.env.COMPARISON_DATA_POINTS || '200'),
      defaultTimeframes: (process.env.COMPARISON_TIMEFRAMES || '1D').split(','),
      defaultSymbols: (process.env.COMPARISON_SYMBOLS || 'BITSTAMP:BTCUSD').split(','),
    },
  },
  adaptive: {
    preset: (process.env.ADAPTIVE_PRESET as 'conservative' | 'balanced' | 'aggressive') || 'balanced',
    perturbation: {
      basePerturbation: parseFloat(process.env.ADAPTIVE_BASE_PERTURBATION),
      minPerturbation: parseFloat(process.env.ADAPTIVE_MIN_PERTURBATION),
      maxPerturbation: parseFloat(process.env.ADAPTIVE_MAX_PERTURBATION),
      adaptationRate: parseFloat(process.env.ADAPTIVE_ADAPTATION_RATE),
      stagnationThreshold: parseInt(process.env.ADAPTIVE_STAGNATION_THRESHOLD),
    },
    iteration: {
      baseMaxIterations: parseInt(process.env.ADAPTIVE_BASE_MAX_ITERATIONS || '500'),
      extensionThreshold: parseFloat(process.env.ADAPTIVE_EXTENSION_THRESHOLD || '0.5'),
      extensionStepSize: parseInt(process.env.ADAPTIVE_EXTENSION_STEP_SIZE || '100'),
      earlyStopThreshold: parseFloat(process.env.ADAPTIVE_EARLY_STOP_THRESHOLD || '0.1'),
    },
  },
  app: {
    nodeEnv: process.env.NODE_ENV || 'development',
    logLevel: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'development' ? 'debug' : 'info'),
  },
  proxy: {
    httpProxy: process.env.HTTP_PROXY || process.env.http_proxy,
    httpsProxy: process.env.HTTPS_PROXY || process.env.https_proxy,
  },
};

export default config;

// 获取配置的便捷方法
export const getRedisConfig = () => config.redis;
export const getTradingViewConfig = () => config.tradingView;
export const getAnalysisConfig = () => config.analysis;
export const getAppConfig = () => config.app;
export const getProxyConfig = () => config.proxy;

// 获取特定分析模块配置的便捷方法
export const getFittingConfig = () => config.analysis.fitting;
export const getComparisonConfig = () => config.analysis.comparison;
export const getAdaptiveConfig = () => config.adaptive;