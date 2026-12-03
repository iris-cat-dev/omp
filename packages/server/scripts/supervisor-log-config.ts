import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const DEFAULT_DAEMON_LOG_FILENAME = "daemon.log";
const DEFAULT_LOG_ROTATE_SIZE = "10m";
const DEFAULT_LOG_ROTATE_MAX_FILES = 3;

export interface SupervisorLogConfigInput {
  log?: {
    file?: {
      path?: string;
      rotate?: {
        maxSize?: string;
        maxFiles?: number;
      };
    };
  };
}

/**
 * Lightweight reader for the supervisor process so it does not import persisted-config
 * (and zod/protocol schemas) just to locate daemon.log before spawning the worker.
 */
export function readSupervisorLogConfig(paseoHome: string): SupervisorLogConfigInput {
  const configPath = path.join(paseoHome, "config.json");
  if (!existsSync(configPath)) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(configPath, "utf-8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const log = (parsed as Record<string, unknown>).log;
    if (!log || typeof log !== "object" || Array.isArray(log)) {
      return {};
    }
    const file = (log as Record<string, unknown>).file;
    if (!file || typeof file !== "object" || Array.isArray(file)) {
      return {};
    }
    const fileRecord = file as Record<string, unknown>;
    const configuredPath =
      typeof fileRecord.path === "string" && fileRecord.path.length > 0
        ? fileRecord.path
        : undefined;
    let rotate: { maxSize?: string; maxFiles?: number } | undefined;
    const rawRotate = fileRecord.rotate;
    if (rawRotate && typeof rawRotate === "object" && !Array.isArray(rawRotate)) {
      const rotateRecord = rawRotate as Record<string, unknown>;
      const maxSize =
        typeof rotateRecord.maxSize === "string" && rotateRecord.maxSize.length > 0
          ? rotateRecord.maxSize
          : undefined;
      const maxFiles =
        typeof rotateRecord.maxFiles === "number" &&
        Number.isInteger(rotateRecord.maxFiles) &&
        rotateRecord.maxFiles > 0
          ? rotateRecord.maxFiles
          : undefined;
      if (maxSize !== undefined || maxFiles !== undefined) {
        rotate = { maxSize, maxFiles };
      }
    }
    return {
      log: {
        file: {
          path: configuredPath,
          rotate,
        },
      },
    };
  } catch {
    return {};
  }
}

export function resolveSupervisorLogFile(
  paseoHome: string,
  persistedConfig: SupervisorLogConfigInput,
  env: NodeJS.ProcessEnv = process.env,
) {
  const configuredFile = persistedConfig.log?.file;
  const configuredPath = configuredFile?.path;
  const envRotateSize = env.PASEO_LOG_ROTATE_SIZE?.trim();
  const envRotateMaxFiles = parseOptionalPositiveInteger(env.PASEO_LOG_ROTATE_COUNT);
  let logPath = path.join(paseoHome, DEFAULT_DAEMON_LOG_FILENAME);
  if (configuredPath) {
    logPath = path.isAbsolute(configuredPath)
      ? configuredPath
      : path.resolve(paseoHome, configuredPath);
  }

  return {
    path: logPath,
    rotate: {
      maxSize: configuredFile?.rotate?.maxSize ?? envRotateSize ?? DEFAULT_LOG_ROTATE_SIZE,
      maxFiles:
        configuredFile?.rotate?.maxFiles ?? envRotateMaxFiles ?? DEFAULT_LOG_ROTATE_MAX_FILES,
    },
  };
}

function parseOptionalPositiveInteger(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}
