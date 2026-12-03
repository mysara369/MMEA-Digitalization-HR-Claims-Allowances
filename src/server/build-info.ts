import pkg from '../../package.json' with { type: 'json' }
import type { ServerEnv } from './env'

export type DeployEnvironment = 'pilot' | 'preview' | 'local'

export interface BuildInfo {
  app: string
  version: string
  commit: string
  branch: string | null
  environment: DeployEnvironment
  deploymentId: string | null
}

/**
 * The build version shown on /health. Vercel's "production" target is the
 * pilot (synthetic data only, ARCHITECTURE §8). There is no MMEA production here.
 */
export function getBuildInfo(env: ServerEnv): BuildInfo {
  const environment: DeployEnvironment =
    env.VERCEL_ENV === 'production' ? 'pilot' : env.VERCEL_ENV === 'preview' ? 'preview' : 'local'
  const sha = env.VERCEL_GIT_COMMIT_SHA
  return {
    app: 'eHARMONY',
    version: pkg.version,
    commit: sha ? sha.slice(0, 7) : 'local',
    branch: env.VERCEL_GIT_COMMIT_REF ?? null,
    environment,
    deploymentId: env.VERCEL_DEPLOYMENT_ID ?? null,
  }
}
