import type { Illustrator, StructuredModel } from '../ai/gateway';
import type { Settings } from '../settings';
import type { Db } from '../store/db';
import { createLogging, type Logging } from '../logging';
import { createAsking } from './asking';
import { createBackups } from './backups';
import { createCheatsheets } from './cheatsheets';
import { createTopicPackages } from './topic-packages';
import { createDomains } from './domains';
import { createIllustrations } from './illustrations';
import { createKnowledge } from './knowledge';
import { createLearning } from './learning';
import { createPlacement } from './placement';
import { createPreferences } from './preferences';
import { createTopicPlanning } from './topic-planning';

export interface ServiceDeps {
  db: Db;
  model: StructuredModel;
  /** 每次读取最新设置 */
  settings: () => Settings;
  /** 按当前配置取画插画的模型；没有配置（或不传）时讲解只用代码画的图 */
  illustrator?: () => Illustrator | undefined;
  /** 与模型执行器一致的环境默认值；安装版显式传入空对象。 */
  env?: NodeJS.ProcessEnv;
  /** 安装版提供打包后的数据迁移目录，备份校验复用同一份版本结构。 */
  migrationsFolder?: string;
  logging?: Logging;
}

/** 接口层用到的全部业务模块 */
export function createServices(deps: ServiceDeps) {
  const logging = deps.logging ?? createLogging(deps.db);
  const loggedDeps = { ...deps, log: logging.write };
  return {
    logging,
    learning: createLearning(loggedDeps),
    topicPlanning: createTopicPlanning(deps),
    knowledge: createKnowledge(deps),
    domains: createDomains(deps),
    placement: createPlacement(deps),
    preferences: createPreferences(loggedDeps),
    asking: createAsking(deps),
    illustrations: createIllustrations(deps),
    cheatsheets: createCheatsheets(deps),
    topicPackages: createTopicPackages(deps),
    backups: createBackups(deps),
  };
}

export type Services = ReturnType<typeof createServices>;
