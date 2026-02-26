#!/usr/bin/env tsx

import Database from 'better-sqlite3';
import path from 'path';
import { getConfig } from '../src/config.js';

const dbPath = path.join(process.cwd(), 'data_local', 'opennutrition_foods.db');
const db = new Database(dbPath, { readonly: true });

const config = getConfig();
const KEY_NUTRIENTS = [...config.core_macro_keys, ...config.audit_extra_keys];

interface AuditRow {
  nutrient: string;
  count: number;
  percentage: string;
}

function audit(): AuditRow[] {
  const totalRow = db.prepare('SELECT COUNT(*) as total FROM foods').get() as { total: number };
  const total = totalRow.total;

  console.log(`Total foods in database: ${total}\n`);

  const results: AuditRow[] = [];

  for (const nutrient of KEY_NUTRIENTS) {
    const row = db.prepare(`
      SELECT COUNT(*) as cnt FROM foods
      WHERE nutrition_100g IS NOT NULL
        AND json_extract(nutrition_100g, '$.${nutrient}') IS NOT NULL
        AND json_extract(nutrition_100g, '$.${nutrient}') != 0
    `).get() as { cnt: number };

    const pct = ((row.cnt / total) * 100).toFixed(2);
    results.push({ nutrient, count: row.cnt, percentage: pct });
  }

  // Also count foods with nutrition_100g at all
  const withNutritionRow = db.prepare(
    'SELECT COUNT(*) as cnt FROM foods WHERE nutrition_100g IS NOT NULL'
  ).get() as { cnt: number };

  console.log(`Foods with nutrition_100g data: ${withNutritionRow.cnt} (${((withNutritionRow.cnt / total) * 100).toFixed(2)}%)\n`);

  // Print table
  console.log('| Nutrient | Count (non-null, non-zero) | Coverage (%) |');
  console.log('|---|---|---|');
  for (const r of results) {
    console.log(`| ${r.nutrient} | ${r.count} | ${r.percentage}% |`);
  }

  return results;
}

const results = audit();
db.close();

// Output markdown-ready results for docs
console.log('\n--- Markdown output above ---');
