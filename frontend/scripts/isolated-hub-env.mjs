const hubEnvironmentKeys = new Set([
  'CODEX_BRIDGE_ENV_FILE',
  'CODEX_BRIDGE_CONFIG_DIR',
  'APP_ENV',
  'APP_HOST',
  'APP_PORT',
  'APP_DEBUG',
  'JWT_SECRET',
  'REGISTRATION_ENABLED',
]);
const hubEnvironmentPrefixes = ['HUB_', 'AUTOMATION_', 'SMTP_', 'TURNSTILE_'];

export function isolatedHubEnv(configDir) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (hubEnvironmentKeys.has(key) || hubEnvironmentPrefixes.some((prefix) => key.startsWith(prefix))) {
      delete env[key];
    }
  }
  env.CODEX_BRIDGE_CONFIG_DIR = configDir;
  env.APP_ENV = 'smoke';
  return env;
}
