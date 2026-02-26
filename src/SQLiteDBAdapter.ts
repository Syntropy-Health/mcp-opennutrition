import Database from 'better-sqlite3';
import path from 'path';
import {fileURLToPath} from 'url';
import type {MacroResult, MealMacroResult, FullNutritionProfile, NutrientGapResult, NutrientGap} from './types.js';
import {getRDAProfile, getRDAEntry, type RDAProfile} from './rda.js';
import {getConfig} from './config.js';

interface FoodItem {
  id: string;
  name: string;
  description?: string;
  type?: 'everyday' | 'grocery' | 'prepared' | 'restaurant';
  labels?: string[];
  nutrition_100g?: Record<string, number>;
  alternate_names?: string[];
  source?: Record<string, any>[];
  serving?: Record<string, any>;
  package_size?: Record<string, any>;
  ingredient_analysis?: Record<string, any>;
  ean_13?: string;
  ingredients?: string;
}

export class SQLiteDBAdapter {
  private readonly db: Database.Database;

  constructor() {
    const __filename = fileURLToPath(import.meta.url);
    const __dirname = path.dirname(__filename);
    const dbPath = path.join(__dirname, '..', 'data_local', 'opennutrition_foods.db');
    this.db = new Database(dbPath, {readonly: true});
  }

  /**
   * Close the underlying database connection.
   */
  close(): void {
    this.db.close();
  }

  /**
   * Search foods by name or any alternate name (case-insensitive, partial match)
   */
  async searchByName(query: string, page: number = 1, pageSize: number = 25): Promise<FoodItem[]> {
    const offset = (page - 1) * pageSize;
    const selectClause = this.getFoodItemSelectClause();
    // Fuzzy search: split query into words and match all with LIKE
    const terms = query.trim().split(/\s+/).map(t => `%${t}%`);
    let whereClauses = terms.map(() => "(LOWER(foods.name) LIKE LOWER(?) OR LOWER(alt.value) LIKE LOWER(?))").join(" AND ");
    let args: string[] = [];
    for (const t of terms) args.push(t, t);
    args.push(pageSize.toString(), offset.toString());
    const rows = this.db.prepare(`
        SELECT DISTINCT ${selectClause}
        FROM foods
                 LEFT JOIN json_each(foods.alternate_names) AS alt ON 1 = 1
        WHERE ${whereClauses} LIMIT ?
        OFFSET ?
    `).all(...args);
    return rows.map(this.deserializeRow);
  }

  private getFoodItemSelectClause(): string {
    return `foods.id, foods.name, foods.type, foods.ean_13,
            json_extract(foods.labels, '$') as labels,
            json_extract(foods.nutrition_100g, '$') as nutrition_100g,
            json_extract(foods.alternate_names, '$') as alternate_names,
            json_extract(foods.source, '$') as source,
            json_extract(foods.serving, '$') as serving,
            json_extract(foods.package_size, '$') as package_size,
            json_extract(foods.ingredient_analysis, '$') as ingredient_analysis`;
  }

  async getAll(page: number, pageSize: number): Promise<FoodItem[]> {
    const offset = (page - 1) * pageSize;
    const selectClause = this.getFoodItemSelectClause();
    const rows = this.db.prepare(`SELECT ${selectClause}
                                  FROM foods LIMIT ?
                                  OFFSET ?`).all(pageSize, offset);
    return rows.map(this.deserializeRow);
  }

  async getById(id: string): Promise<FoodItem | null> {
    const selectClause = this.getFoodItemSelectClause();
    const row = this.db.prepare(`SELECT ${selectClause}
                                 FROM foods
                                 WHERE id = ?`).get(id);
    return row ? this.deserializeRow(row) : null;
  }

  async getByEan13(ean_13: string): Promise<FoodItem | null> {
    const selectClause = this.getFoodItemSelectClause();
    const row = this.db.prepare(`SELECT ${selectClause}
                                 FROM foods
                                 WHERE ean_13 = ?`).get(ean_13);
    return row ? this.deserializeRow(row) : null;
  }

  private deserializeRow(row: any): FoodItem {
    const jsonColumns = [
      'alternate_names',
      'source',
      'serving',
      'nutrition_100g',
      'labels',
      'package_size',
      'ingredient_analysis',
    ];
    for (const col of jsonColumns) {
      if (typeof row[col] === 'string' && row[col]) {
        try {
          row[col] = JSON.parse(row[col]);
        } catch {
          row[col] = undefined;
        }
      }
    }
    return row;
  }

  /**
   * Nutrient keys classified as macronutrients.
   */
  private static readonly MACRO_NUTRIENT_KEYS = new Set([
    'calories', 'protein', 'carbohydrates', 'total_fat', 'dietary_fiber',
    'total_sugars', 'saturated_fats', 'trans_fats', 'cholesterol', 'sodium',
    'added_sugars', 'sugar_alcohols', 'water', 'ethyl_alcohol',
    'monounsaturated_fats', 'polyunsaturated_fats', 'other_carbohydrates',
    'soluble_fiber', 'insoluble_fiber',
  ]);

  /**
   * Calculate data completeness score (0-1) based on how many of the core
   * macro fields (from config) have non-null, non-zero values.
   */
  private calculateDataCompleteness(nutrition: Record<string, number> | undefined): number {
    if (!nutrition) return 0;
    const coreMacroKeys = getConfig().core_macro_keys;
    let present = 0;
    for (const key of coreMacroKeys) {
      const val = nutrition[key];
      if (val !== undefined && val !== null) {
        present++;
      }
    }
    return Math.round((present / coreMacroKeys.length) * 100) / 100;
  }

  /**
   * Scale a nutrient value from per-100g to the given portion size.
   */
  private scaleNutrient(valuePer100g: number | undefined | null, portionGrams: number): number {
    if (valuePer100g === undefined || valuePer100g === null) return 0;
    return Math.round(valuePer100g * portionGrams / 100 * 100) / 100;
  }

  /**
   * Build MacroResult from a FoodItem and portion size.
   */
  private buildMacroResult(food: FoodItem, portionGrams: number): MacroResult {
    const n = food.nutrition_100g;
    return {
      food_id: food.id,
      food_name: food.name,
      portion_g: portionGrams,
      macros: {
        calories: this.scaleNutrient(n?.calories, portionGrams),
        protein_g: this.scaleNutrient(n?.protein, portionGrams),
        carbs_g: this.scaleNutrient(n?.carbohydrates, portionGrams),
        fat_g: this.scaleNutrient(n?.total_fat, portionGrams),
        fiber_g: this.scaleNutrient(n?.dietary_fiber, portionGrams),
        sugar_g: this.scaleNutrient(n?.total_sugars, portionGrams),
      },
      data_completeness: this.calculateDataCompleteness(n),
      source: 'opennutrition',
    };
  }

  /**
   * Search for a food by name and calculate macros for the given portion size.
   * Returns the best match (first result) or null if not found.
   */
  async calculateMacros(query: string, portionGrams: number): Promise<MacroResult | null> {
    const foods = await this.searchByName(query, 1, 1);
    if (foods.length === 0) return null;
    const food = foods[0];
    return this.buildMacroResult(food, portionGrams);
  }

  /**
   * Calculate macros for a meal composed of multiple ingredients.
   * Searches each ingredient by name and sums the scaled nutrition values.
   */
  async calculateMealMacros(
    ingredients: Array<{ food: string; grams: number }>
  ): Promise<MealMacroResult> {
    const perIngredient: MacroResult[] = [];
    const totalMacros: MacroResult['macros'] = {
      calories: 0,
      protein_g: 0,
      carbs_g: 0,
      fat_g: 0,
      fiber_g: 0,
      sugar_g: 0,
    };
    let totalPortion = 0;

    for (const ingredient of ingredients) {
      const result = await this.calculateMacros(ingredient.food, ingredient.grams);
      if (result) {
        perIngredient.push(result);
        totalMacros.calories = Math.round((totalMacros.calories + result.macros.calories) * 100) / 100;
        totalMacros.protein_g = Math.round((totalMacros.protein_g + result.macros.protein_g) * 100) / 100;
        totalMacros.carbs_g = Math.round((totalMacros.carbs_g + result.macros.carbs_g) * 100) / 100;
        totalMacros.fat_g = Math.round((totalMacros.fat_g + result.macros.fat_g) * 100) / 100;
        totalMacros.fiber_g = Math.round((totalMacros.fiber_g + result.macros.fiber_g) * 100) / 100;
        totalMacros.sugar_g = Math.round((totalMacros.sugar_g + result.macros.sugar_g) * 100) / 100;
        totalPortion += ingredient.grams;
      }
    }

    return {
      total_macros: totalMacros,
      per_ingredient: perIngredient,
      total_portion_g: totalPortion,
      ingredient_count: perIngredient.length,
    };
  }

  /**
   * Get the full nutrition profile for a food, categorized into macros and micros.
   * Returns null if the food is not found.
   */
  async getFullNutritionProfile(query: string): Promise<FullNutritionProfile | null> {
    const foods = await this.searchByName(query, 1, 1);
    if (foods.length === 0) return null;
    const food = foods[0];
    const n = food.nutrition_100g ?? {};

    const macros: MacroResult['macros'] = {
      calories: n.calories ?? 0,
      protein_g: n.protein ?? 0,
      carbs_g: n.carbohydrates ?? 0,
      fat_g: n.total_fat ?? 0,
      fiber_g: n.dietary_fiber ?? 0,
      sugar_g: n.total_sugars ?? 0,
    };

    const microUnits = getConfig().micro_units;
    const micros: Record<string, { value: number; unit: string }> = {};
    for (const [key, value] of Object.entries(n)) {
      if (SQLiteDBAdapter.MACRO_NUTRIENT_KEYS.has(key)) continue;
      if (value === undefined || value === null) continue;
      const unit = microUnits[key] ?? 'unknown';
      micros[key] = { value: value as number, unit };
    }

    return {
      food_id: food.id,
      food_name: food.name,
      per_100g: n,
      macros,
      micros,
      data_completeness: this.calculateDataCompleteness(n),
      source: 'opennutrition',
    };
  }

  /**
   * Perform a nutrient gap analysis comparing consumed amounts against RDA targets.
   * Iterates over ALL RDA entries for the target profile, so nutrients not present
   * in the consumed list are reported as fully deficient.
   */
  async nutrientGapAnalysis(
    consumed: Array<{ nutrient: string; amount: number }>,
    targetProfile: RDAProfile
  ): Promise<NutrientGapResult> {
    const config = getConfig();
    const rdaEntries = getRDAProfile(targetProfile);
    const consumedMap = new Map(
      consumed.map(c => [c.nutrient.toLowerCase(), c.amount])
    );

    const gaps: NutrientGap[] = [];
    let totalScore = 0;
    let scoredCount = 0;

    // Iterate over ALL RDA entries to produce a complete gap report
    for (const rdaEntry of rdaEntries) {
      const amount = consumedMap.get(rdaEntry.nutrient.toLowerCase()) ?? 0;
      const target = rdaEntry.amount;
      const ratio = target > 0 ? amount / target : 1;
      const deficitPct = target > 0
        ? Math.round((1 - Math.min(ratio, 1)) * 100 * 100) / 100
        : 0;

      let status: NutrientGap['status'];
      if (ratio < config.thresholds.deficiency_ratio) {
        status = 'deficient';
      } else if (ratio > config.thresholds.excess_ratio) {
        status = 'excess';
      } else {
        status = 'adequate';
      }

      gaps.push({
        nutrient: rdaEntry.nutrient,
        consumed: amount,
        target,
        unit: rdaEntry.unit,
        deficit_pct: deficitPct,
        status,
      });

      // Remove from consumed map so we can detect unknown nutrients afterwards
      consumedMap.delete(rdaEntry.nutrient.toLowerCase());

      // Score is capped at 100% per nutrient
      totalScore += Math.min(ratio, 1);
      scoredCount++;
    }

    // Any remaining consumed nutrients have no RDA reference
    for (const [nutrient, amount] of consumedMap) {
      gaps.push({
        nutrient,
        consumed: amount,
        target: 0,
        unit: 'unknown',
        deficit_pct: 0,
        status: 'no_reference',
      });
    }

    const overallScore = scoredCount > 0
      ? Math.round((totalScore / scoredCount) * 100 * 100) / 100
      : 0;

    return {
      target_profile: targetProfile,
      gaps,
      overall_score: overallScore,
    };
  }
}
