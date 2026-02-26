export interface MacroResult {
  food_id: string;
  food_name: string;
  portion_g: number;
  macros: {
    calories: number;
    protein_g: number;
    carbs_g: number;
    fat_g: number;
    fiber_g: number;
    sugar_g: number;
  };
  data_completeness: number;
  source: 'opennutrition' | 'usda';
}

export interface MealMacroResult {
  total_macros: MacroResult['macros'];
  per_ingredient: MacroResult[];
  total_portion_g: number;
  ingredient_count: number;
}

export interface NutrientGap {
  nutrient: string;
  consumed: number;
  target: number;
  unit: string;
  deficit_pct: number;
  status: 'deficient' | 'adequate' | 'excess' | 'no_reference';
}

export interface NutrientGapResult {
  target_profile: string;
  gaps: NutrientGap[];
  overall_score: number;
}

export interface FullNutritionProfile {
  food_id: string;
  food_name: string;
  per_100g: Record<string, number>;
  macros: MacroResult['macros'];
  micros: Record<string, { value: number; unit: string }>;
  data_completeness: number;
  source: string;
}
