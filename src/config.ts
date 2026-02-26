import { readFileSync } from 'fs';
import { parse } from 'yaml';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface NutritionConfig {
  thresholds: { deficiency_ratio: number; excess_ratio: number };
  core_macro_keys: string[];
  audit_extra_keys: string[];
  micro_units: Record<string, string>;
}

let _config: NutritionConfig | null = null;

export function getConfig(): NutritionConfig {
  if (!_config) {
    const configPath = join(__dirname, '..', 'config', 'nutrition.yaml');
    const raw = readFileSync(configPath, 'utf-8');
    _config = parse(raw) as NutritionConfig;
  }
  return _config;
}
