/**
 * Configuration Types and Schemas
 * Centralized configuration management for the Vikunja MCP server
 */

import { z } from 'zod';

// Environment type for configuration profiles
export enum Environment {
  DEVELOPMENT = 'development',
  TEST = 'test',
  PRODUCTION = 'production',
}

// Authentication Configuration Schema
export const AuthConfigSchema = z.object({
  vikunjaUrl: z.string().url().optional(),
  vikunjaToken: z.string().optional(),
  mcpMode: z.string().optional(),
});

export type AuthConfig = z.infer<typeof AuthConfigSchema>;

// Logging Configuration Schema - AORP requires comprehensive logging
export const LoggingConfigSchema = z.object({
  // AORP requires comprehensive logging for operational monitoring and resilience
  level: z.enum(['error', 'warn', 'info', 'debug']).default('info'),
  // AORP always requires debug information for resilience - no configuration option
  environment: z.nativeEnum(Environment).default(Environment.DEVELOPMENT),
});

export type LoggingConfig = z.infer<typeof LoggingConfigSchema>;

// AORP is always enabled - no feature flags needed
export type FeatureFlagsConfig = Record<string, never>;

// Complete Application Configuration Schema
export const ApplicationConfigSchema = z.object({
  environment: z.nativeEnum(Environment).default(Environment.DEVELOPMENT),
  auth: AuthConfigSchema.prefault({}),
  logging: LoggingConfigSchema.prefault({}),
  // AORP is always enabled - no feature flags needed
});

export type ApplicationConfig = z.infer<typeof ApplicationConfigSchema>;

// Configuration Validation Error
export class ConfigurationError extends Error {
  constructor(
    public readonly field: string,
    message: string,
    public readonly value?: unknown
  ) {
    super(`Configuration error in ${field}: ${message}`);
    this.name = 'ConfigurationError';
  }
}

// Configuration Load Options
export interface ConfigLoadOptions {
  /** Override default environment detection */
  environment?: Environment;
  /** Throw on missing optional values */
  strict?: boolean;
  /** Custom environment variable prefix */
  prefix?: string;
  /** Additional configuration sources */
  sources?: Record<string, unknown>;
}
