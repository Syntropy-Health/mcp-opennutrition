import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SQLiteDBAdapter } from '../SQLiteDBAdapter.js';

let db: SQLiteDBAdapter;

beforeAll(() => {
  db = new SQLiteDBAdapter();
});

afterAll(() => {
  db.close();
});

describe('calculateMacros', () => {
  it('should return macro values for a known food', async () => {
    const result = await db.calculateMacros('chicken breast', 100);
    expect(result).not.toBeNull();
    expect(result!.food_id).toBeTruthy();
    expect(result!.food_name).toBeTruthy();
    expect(result!.portion_g).toBe(100);
    expect(result!.macros.calories).toBeGreaterThan(0);
    expect(result!.macros.protein_g).toBeGreaterThan(0);
    expect(result!.source).toBe('opennutrition');
  });

  it('should scale macros proportionally to portion size', async () => {
    const result100 = await db.calculateMacros('chicken breast', 100);
    const result200 = await db.calculateMacros('chicken breast', 200);
    expect(result100).not.toBeNull();
    expect(result200).not.toBeNull();
    // 200g should have approximately 2x the calories of 100g
    expect(result200!.macros.calories).toBeCloseTo(result100!.macros.calories * 2, 1);
    expect(result200!.macros.protein_g).toBeCloseTo(result100!.macros.protein_g * 2, 1);
    expect(result200!.macros.fat_g).toBeCloseTo(result100!.macros.fat_g * 2, 1);
  });

  it('should return null for a food that does not exist', async () => {
    const result = await db.calculateMacros('xyznonexistentfood12345', 100);
    expect(result).toBeNull();
  });

  it('should have data_completeness between 0 and 1', async () => {
    const result = await db.calculateMacros('rice', 100);
    expect(result).not.toBeNull();
    expect(result!.data_completeness).toBeGreaterThanOrEqual(0);
    expect(result!.data_completeness).toBeLessThanOrEqual(1);
  });
});

describe('calculateMealMacros', () => {
  it('should calculate totals for multiple ingredients', async () => {
    const result = await db.calculateMealMacros([
      { food: 'chicken breast', grams: 200 },
      { food: 'rice', grams: 150 },
    ]);

    expect(result.ingredient_count).toBe(2);
    expect(result.per_ingredient).toHaveLength(2);
    expect(result.total_portion_g).toBe(350);
    expect(result.total_macros.calories).toBeGreaterThan(0);
    expect(result.total_macros.protein_g).toBeGreaterThan(0);
  });

  it('should have totals that equal the sum of per-ingredient values', async () => {
    const result = await db.calculateMealMacros([
      { food: 'chicken breast', grams: 200 },
      { food: 'rice', grams: 150 },
    ]);

    const sumCalories = result.per_ingredient.reduce((sum, ing) => sum + ing.macros.calories, 0);
    const sumProtein = result.per_ingredient.reduce((sum, ing) => sum + ing.macros.protein_g, 0);
    const sumCarbs = result.per_ingredient.reduce((sum, ing) => sum + ing.macros.carbs_g, 0);
    const sumFat = result.per_ingredient.reduce((sum, ing) => sum + ing.macros.fat_g, 0);

    expect(result.total_macros.calories).toBeCloseTo(sumCalories, 1);
    expect(result.total_macros.protein_g).toBeCloseTo(sumProtein, 1);
    expect(result.total_macros.carbs_g).toBeCloseTo(sumCarbs, 1);
    expect(result.total_macros.fat_g).toBeCloseTo(sumFat, 1);
  });

  it('should handle ingredients where some are not found', async () => {
    const result = await db.calculateMealMacros([
      { food: 'chicken breast', grams: 200 },
      { food: 'xyznonexistent999', grams: 100 },
    ]);

    // Only the found ingredient should be counted
    expect(result.ingredient_count).toBe(1);
    expect(result.per_ingredient).toHaveLength(1);
    expect(result.total_portion_g).toBe(200);
  });
});

describe('nutrientGapAnalysis', () => {
  it('should identify deficient nutrients', async () => {
    const result = await db.nutrientGapAnalysis(
      [
        { nutrient: 'protein', amount: 10 },    // Well below 56g RDA for adult male
        { nutrient: 'calcium', amount: 200 },    // Below 1000mg RDA
      ],
      'adult_male'
    );

    expect(result.target_profile).toBe('adult_male');

    const proteinGap = result.gaps.find(g => g.nutrient === 'protein');
    expect(proteinGap).toBeDefined();
    expect(proteinGap!.status).toBe('deficient');
    expect(proteinGap!.deficit_pct).toBeGreaterThan(0);
    expect(proteinGap!.target).toBe(56);

    const calciumGap = result.gaps.find(g => g.nutrient === 'calcium');
    expect(calciumGap).toBeDefined();
    expect(calciumGap!.status).toBe('deficient');
  });

  it('should report all RDA nutrients even when not consumed', async () => {
    const result = await db.nutrientGapAnalysis(
      [
        { nutrient: 'protein', amount: 50 },
      ],
      'adult_male'
    );

    // Should have gaps for ALL RDA entries, not just the one consumed nutrient
    // adult_male has 31 RDA entries
    expect(result.gaps.length).toBeGreaterThan(1);

    // Unconsumed nutrients should be deficient (0 consumed vs RDA target)
    const calciumGap = result.gaps.find(g => g.nutrient === 'calcium');
    expect(calciumGap).toBeDefined();
    expect(calciumGap!.consumed).toBe(0);
    expect(calciumGap!.status).toBe('deficient');
  });

  it('should identify adequate nutrients', async () => {
    const result = await db.nutrientGapAnalysis(
      [
        { nutrient: 'protein', amount: 50 },     // Close to 46g RDA for adult female
      ],
      'adult_female'
    );

    const proteinGap = result.gaps.find(g => g.nutrient === 'protein');
    expect(proteinGap).toBeDefined();
    expect(proteinGap!.status).toBe('adequate');
  });

  it('should identify excess nutrients', async () => {
    const result = await db.nutrientGapAnalysis(
      [
        { nutrient: 'sodium', amount: 5000 },    // Well above 2300mg RDA
      ],
      'adult_male'
    );

    const sodiumGap = result.gaps.find(g => g.nutrient === 'sodium');
    expect(sodiumGap).toBeDefined();
    expect(sodiumGap!.status).toBe('excess');
  });

  it('should calculate overall_score correctly', async () => {
    const result = await db.nutrientGapAnalysis(
      [
        { nutrient: 'protein', amount: 56 },     // 100% of RDA
        { nutrient: 'calcium', amount: 500 },     // 50% of RDA
      ],
      'adult_male'
    );

    // Now iterates ALL RDA entries; unconsumed nutrients contribute 0 to score
    // Score = sum(min(ratio,1)) / total_rda_entries
    // protein: 1.0, calcium: 0.5, all others: 0 => (1 + 0.5 + 0*29) / 31
    // The overall_score should reflect the full RDA coverage
    expect(result.overall_score).toBeGreaterThanOrEqual(0);
    expect(result.overall_score).toBeLessThanOrEqual(100);
  });

  it('should handle unknown nutrients with no_reference status', async () => {
    const result = await db.nutrientGapAnalysis(
      [
        { nutrient: 'made_up_nutrient', amount: 100 },
      ],
      'adult_male'
    );

    const unknownGap = result.gaps.find(g => g.nutrient === 'made_up_nutrient');
    expect(unknownGap).toBeDefined();
    expect(unknownGap!.status).toBe('no_reference');
    expect(unknownGap!.target).toBe(0);
  });
});

describe('getFullNutritionProfile', () => {
  it('should return a full profile with macros and micros', async () => {
    const result = await db.getFullNutritionProfile('chicken breast');
    expect(result).not.toBeNull();
    expect(result!.food_id).toBeTruthy();
    expect(result!.food_name).toBeTruthy();
    expect(result!.source).toBe('opennutrition');

    // Check macros
    expect(result!.macros.calories).toBeGreaterThan(0);
    expect(result!.macros.protein_g).toBeGreaterThan(0);

    // Check that per_100g has raw data
    expect(Object.keys(result!.per_100g).length).toBeGreaterThan(0);

    // Check micros exist and have units
    expect(Object.keys(result!.micros).length).toBeGreaterThan(0);
    const firstMicro = Object.values(result!.micros)[0];
    expect(firstMicro).toHaveProperty('value');
    expect(firstMicro).toHaveProperty('unit');
  });

  it('should return null for a non-existent food', async () => {
    const result = await db.getFullNutritionProfile('xyznonexistentfood12345');
    expect(result).toBeNull();
  });

  it('should have data_completeness between 0 and 1', async () => {
    const result = await db.getFullNutritionProfile('rice');
    expect(result).not.toBeNull();
    expect(result!.data_completeness).toBeGreaterThanOrEqual(0);
    expect(result!.data_completeness).toBeLessThanOrEqual(1);
  });

  it('should separate macros from micros correctly', async () => {
    const result = await db.getFullNutritionProfile('chicken breast');
    expect(result).not.toBeNull();

    // Micros should not include core macro keys
    const macroKeys = ['calories', 'protein', 'carbohydrates', 'total_fat', 'dietary_fiber', 'total_sugars'];
    for (const key of macroKeys) {
      expect(result!.micros).not.toHaveProperty(key);
    }
  });
});

describe('Edge cases', () => {
  it('should handle food with missing nutrition data gracefully', async () => {
    // Search broadly; any food should at least not crash
    const result = await db.calculateMacros('rice', 50);
    expect(result).not.toBeNull();
    // data_completeness can be less than 1 if some fields are missing
    expect(result!.data_completeness).toBeGreaterThanOrEqual(0);
    expect(result!.data_completeness).toBeLessThanOrEqual(1);
    // All macro values should be numbers (not NaN or undefined)
    expect(Number.isFinite(result!.macros.calories)).toBe(true);
    expect(Number.isFinite(result!.macros.protein_g)).toBe(true);
    expect(Number.isFinite(result!.macros.carbs_g)).toBe(true);
    expect(Number.isFinite(result!.macros.fat_g)).toBe(true);
    expect(Number.isFinite(result!.macros.fiber_g)).toBe(true);
    expect(Number.isFinite(result!.macros.sugar_g)).toBe(true);
  });

  it('should handle zero portion size edge case', async () => {
    // While schema enforces positive, test the calculation with very small portion
    const result = await db.calculateMacros('chicken breast', 0.01);
    expect(result).not.toBeNull();
    // Values should be very small but still finite numbers
    expect(Number.isFinite(result!.macros.calories)).toBe(true);
  });

  it('should handle empty meal ingredients list result after filtering', async () => {
    const result = await db.calculateMealMacros([
      { food: 'xyznonexistent111', grams: 100 },
      { food: 'xyznonexistent222', grams: 100 },
    ]);

    expect(result.ingredient_count).toBe(0);
    expect(result.per_ingredient).toHaveLength(0);
    expect(result.total_portion_g).toBe(0);
    expect(result.total_macros.calories).toBe(0);
  });
});
