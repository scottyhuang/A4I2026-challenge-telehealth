# Model Card: Rural Checkup Gap Model (`checkup_gap_model` & `cand_core_rural`)

*Deployed to `qwiklabs-gcp-00-bf8ffd42eeb5.ms_a4i_telehealth` on Dec 8, 2026.*

> **Production Serving vs. Rural Stability Note:**
> - **Live Production Serving (`checkup_gap_model` in BigQuery / `/api/bootstrap`):** 9-feature leakage-free `LINEAR_REG` across all 65 MS tracts (`R² = 0.294`, `MAE = 1.119`, `MSE = 2.178`) used to power multi-barrier `ML.EXPLAIN_PREDICT` attributions on the interactive dashboard and board memos.
> - **Rural Stability Validation (`cand_core_rural`, documented below):** 2-feature rural-only `LINEAR_REG` (`n = 47` rural Delta tracts, `R² = 0.136`, `MAE = 1.033`) used to prove directional stability via leave-one-county-out cross-validation across all 5 Delta counties (`Leflore, Coahoma, Bolivar, Washington, Sunflower`).
> - **Deprecated Challenger (`checkup_gap_boosted_tree`):** In-sample `NO_SPLIT` `R² = 0.902` on 65 rows with `diabetes_pct`; explicitly excluded from production allocation to avoid chronic-outcome confounding and small-sample overfitting.

## Objective and Target
**Target:** `checkup_gap_pct_pts` (The difference between the CDC-reported actual routine checkup percentage for the tract and the state mean).
**Goal:** Identify the most significant barrier-related drivers (telehealth connectivity, access to physical clinics) of lower-than-average checkup rates in rural census tracts, enabling targeted interventions and funding allocation.

## Feature Selection
**Included Features:**
- `cellular_only_share`: Share of households relying only on cellular data.
- `nearest_safety_net_km`: Straight-line distance (centroid-based) to the nearest statutory safety-net clinic.

**Excluded Columns (Leakage and Redundancy):**
- **Leakage (Checkup-derived):** `routine_checkup_within_1yr_pct` (aliased as `routine_checkup_pct` in `tract_planning_mart`), `state_mean_checkup_pct`
- **Health Outcomes:** `diabetes_pct`, `hypertension_pct`, `disability_pct` (The initial boosted tree model showed severe data leakage with an R² of 0.90, primarily relying on diabetes as an attribution).
- **Audit / Demographics:** `audit_black_share`, `audit_hispanic_share`, `audit_asian_share`, `audit_indigenous_share`, `audit_white_share`.
- **Redundant:** `no_internet_share` (highly correlated with `unserved_bsl_share`).
- **Not in the final model (unstable or inverted direction in rural tracts); used in the barrier scorecard (`v_tract_barrier_scorecard`):** `poverty_rate`, `unserved_bsl_share`, `no_device_share`, `no_vehicle_share`, `uninsured_adults_pct`.
- **ID / GEO:** `census_tract_geoid`, `state_code`, `county_fips`, `county_name`, `rural_urban_context`.

## Candidate Models Evaluated
Four candidates were evaluated using `LINEAR_REG` with `l2_reg = 1.0` and `enable_global_explain = TRUE`:
1. **cand_core_rural**: `cellular_only_share`, `nearest_safety_net_km` (Rural tracts only).
   - **R²:** 0.136 | **MAE:** 1.033
   - **Directions:** Cellular (+), Safety Net (+)
2. **cand_core_ctx**: `cellular_only_share`, `nearest_safety_net_km`, `is_rural`, plus interactions (All tracts).
   - **R²:** 0.291 | **MAE:** 1.146
   - **Directions:** Effective rural slope positive, but failed stability checks.
3. **cand_indices_rural**: 3 barrier indices (Connectivity, Access, Affordability) on rural tracts.
   - Failed because Affordability index had a negative direction.
4. **cand_indices_ctx**: 3 barrier indices plus rural interactions on all tracts.
   - Failed for the same negative direction reason.

*(Note: `cand_indices2_rural` was not tested in this evaluation round.)*

## Selection and Validation
**Winner: `cand_core_rural`**
We chose this model because it was the *only* candidate that maintained logical and robust coefficients under stress testing.
- The 9-feature models (indices) gave inverted signs (e.g. more affordability barriers predicting a smaller gap).
- The contextual model (`cand_core_ctx`) had a higher R² (0.29 vs 0.13) but **failed the leave-one-county-out stability check** across the 5 rural study counties (Leflore, Coahoma, Bolivar, Washington, Sunflower): when Coahoma County was excluded, the effective rural direction for the cellular barrier flipped to negative. (Quitman County is only a closure location, `CLS-MS-02`, not one of the 5 study counties.)
- `cand_core_rural` (the winner) passed the leave-one-county-out check across all 5 rural study counties (Leflore, Coahoma, Bolivar, Washington, Sunflower), keeping both `cellular_only_share` and `nearest_safety_net_km` coefficients positive in all 5 runs.

## Interpretation
- **Small predicted gaps:** In-sample R² is 0.136, so predicted checkup gaps are small and compressed around the rural mean.
- **How decisions are made:** **Priority ranking uses the actual CDC checkup gap** (`actual_checkup_gap_pct_pts`); the model explains the cellular-only and safety-net distance drivers; the barrier scorecard (`v_tract_barrier_scorecard`) shows all 7 eligible barriers; and deterministic intervention rules choose the interventions.
- **Negative attributions:** Feature attributions are relative to the average rural tract in the training set. A negative attribution means a tract has a lower barrier than the rural average (e.g., closer than average to a safety-net clinic or lower than average cellular-only share), not that the barrier is protective.
- **Hinds County (urban comparison only):** Hinds County is an urban comparator only — it is not included in the model, its model columns (`predicted_checkup_gap_pct_pts`, `model_baseline_value`, `top_attributions`) are `NULL`, and `eligible_for_funding = FALSE`.

## Limitations
- **Small Sample Size:** Trained on only 47 rural tracts (n = 47).
- **In-sample Metrics:** Metrics reported are in-sample due to the small sample size; out-of-sample performance may vary.
- **Modeled Data:** Broadband metrics rely on modeled FCC data, which may lag actual on-the-ground deployment.
- **Geography:** Distances are straight-line (centroid-based), not actual driving distance or routing.
- **Closure Scope:** Only accounts for the 2 Delta-relevant hospital closures (CLS-MS-01, CLS-MS-02).

## Agent Integration
The AI agent combines this model's outputs and a barrier scorecard to recommend interventions:
- Priority is ranked by the actual CDC checkup gap.
- The model's top attributions explain how much of the gap is driven by cellular reliance and distance to safety nets.
- The scorecard provides percentiles and thresholds for other eligible barriers (e.g., device access, unserved broadband) to trigger specific intervention rules.
- Hinds County is an urban comparison only (not in the model, model columns `NULL`, `eligible_for_funding = FALSE`), and only the 2 Delta closures (`CLS-MS-01`, `CLS-MS-02`) count toward closure zone rules.

## Active vs. Deprecated Objects
**Active Objects (Promoted):**
- `checkup_gap_model`
- `v_tract_training_features`
- `v_tract_explain_predict`
- `v_closure_impact_tracts`
- `tract_planning_mart`

**Deprecated / Unused Objects:**
- `checkup_gap_boosted_tree` (Leaked health outcomes)
- `v_tract_features_keyed`
- Any `_v2`, `_backup`, or `cand_` objects (used during development/testing only).
