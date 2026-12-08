-- =============================================================================
-- Implementation Plan 01 · BigQuery Views & BigQuery ML Models
-- Target Dataset: `qwiklabs-gcp-00-bf8ffd42eeb5.ms_a4i_telehealth`
-- State: Mississippi (`MS`, FIPS `28` — 47 Rural Delta + 18 Urban Hinds Tracts)
--
-- STRICT MODELING HYGIENE:
--   1. Leakage Prevention: Excludes `routine_checkup_within_1yr_pct` & `state_mean_checkup_pct`.
--   2. Collinearity Fix: Excludes `satellite_only_bsl_count` (identical to `unserved_bsl_under_25_3_count`).
--   3. Bias Guardrail: Excludes all five `audit_*` demographic columns from training views & models.
-- =============================================================================

-- 1. Primary Leakage-Free, Collinearity-Free, Bias-Free Training Feature View (9 features)
CREATE OR REPLACE VIEW `ms_a4i_telehealth.v_tract_training_features` AS
WITH clinic_dist AS (
  SELECT
    a.census_tract_geoid,
    ROUND(MIN(ST_DISTANCE(ST_CENTROID(a.tract_geom), f.facility_geom)) / 1000.0, 2)
      AS nearest_active_clinic_km,
    ROUND(MIN(IF(f.is_statutory_safety_net_clinic,
                 ST_DISTANCE(ST_CENTROID(a.tract_geom), f.facility_geom), NULL)) / 1000.0, 2)
      AS nearest_safety_net_km
  FROM `ms_a4i_telehealth.acs_income_and_device_ownership` AS a
  INNER JOIN `ms_a4i_telehealth.active_health_facilities_registry` AS f
    ON a.state_code = f.state_code
  GROUP BY 1
)
SELECT
  u.census_tract_geoid,
  u.state_code,
  b.rural_urban_context,
  u.checkup_gap_pct_pts,
  ROUND(SAFE_DIVIDE(b.unserved_bsl_under_25_3_count, b.total_bsl_locations), 4) AS unserved_bsl_share,
  ROUND(SAFE_DIVIDE(a.hh_no_internet_access_count, a.total_households), 4) AS no_internet_share,
  ROUND(SAFE_DIVIDE(a.hh_cellular_data_only_count, a.total_households), 4) AS cellular_only_share,
  ROUND(SAFE_DIVIDE(a.hh_no_computing_device_count, a.total_households), 4) AS no_device_share,
  ROUND(SAFE_DIVIDE(a.hh_no_vehicle_count, a.total_households), 4) AS no_vehicle_share,
  a.poverty_rate,
  u.uninsured_adults_pct,
  d.nearest_safety_net_km,
  IF(b.rural_urban_context = 'Rural', 1.0, 0.0) AS is_rural
FROM `ms_a4i_telehealth.cdc_tract_health_utilization` AS u
INNER JOIN `ms_a4i_telehealth.acs_income_and_device_ownership` AS a USING (census_tract_geoid)
INNER JOIN `ms_a4i_telehealth.fcc_broadband_coverage_by_tract` AS b USING (census_tract_geoid)
INNER JOIN clinic_dist AS d USING (census_tract_geoid);


-- 2. Keyed Feature View for Agent Tools & Extended Challenger Features
CREATE OR REPLACE VIEW `ms_a4i_telehealth.v_tract_features_keyed` AS
WITH clinic_dist AS (
  SELECT
    a.census_tract_geoid,
    ROUND(MIN(ST_DISTANCE(ST_CENTROID(a.tract_geom), f.facility_geom)) / 1000.0, 2)
      AS km_to_nearest_clinic,
    ROUND(MIN(IF(f.is_statutory_safety_net_clinic,
                 ST_DISTANCE(ST_CENTROID(a.tract_geom), f.facility_geom), NULL)) / 1000.0, 2)
      AS nearest_safety_net_km
  FROM `ms_a4i_telehealth.acs_income_and_device_ownership` AS a
  INNER JOIN `ms_a4i_telehealth.active_health_facilities_registry` AS f
    ON a.state_code = f.state_code
  GROUP BY 1
)
SELECT
  v.census_tract_geoid,
  v.state_code,
  a.county_name,
  v.rural_urban_context,
  v.checkup_gap_pct_pts,
  v.unserved_bsl_share,
  v.no_internet_share,
  v.cellular_only_share,
  v.no_device_share,
  v.no_vehicle_share,
  v.poverty_rate,
  v.uninsured_adults_pct,
  v.nearest_safety_net_km,
  d.km_to_nearest_clinic,
  u.diabetes_pct,
  u.hypertension_pct
FROM `ms_a4i_telehealth.v_tract_training_features` AS v
INNER JOIN `ms_a4i_telehealth.cdc_tract_health_utilization` AS u USING (census_tract_geoid)
INNER JOIN `ms_a4i_telehealth.acs_income_and_device_ownership` AS a USING (census_tract_geoid)
INNER JOIN clinic_dist AS d USING (census_tract_geoid);


-- 3. Primary Production BigQuery ML Model (`LINEAR_REG` with `AUTO_SPLIT`)
CREATE OR REPLACE MODEL `ms_a4i_telehealth.checkup_gap_model`
OPTIONS(
  model_type = 'LINEAR_REG',
  input_label_cols = ['checkup_gap_pct_pts'],
  data_split_method = 'AUTO_SPLIT',
  enable_global_explain = TRUE
) AS
SELECT * EXCEPT (census_tract_geoid, state_code, is_rural)
FROM `ms_a4i_telehealth.v_tract_training_features`;


-- 4. Full-Sample Linear Baseline Model (`LINEAR_REG` with `NO_SPLIT`)
CREATE OR REPLACE MODEL `ms_a4i_telehealth.checkup_gap_baseline_linear`
OPTIONS(
  model_type = 'LINEAR_REG',
  input_label_cols = ['checkup_gap_pct_pts'],
  data_split_method = 'NO_SPLIT',
  enable_global_explain = TRUE
) AS
SELECT * EXCEPT (census_tract_geoid, state_code, is_rural)
FROM `ms_a4i_telehealth.v_tract_training_features`;


-- 5. Nonlinear Challenger Model (`BOOSTED_TREE_REGRESSOR`, 12 features)
CREATE OR REPLACE MODEL `ms_a4i_telehealth.checkup_gap_boosted_tree`
OPTIONS(
  model_type = 'BOOSTED_TREE_REGRESSOR',
  input_label_cols = ['checkup_gap_pct_pts'],
  max_tree_depth = 2,
  subsample = 0.8,
  l2_reg = 1.5,
  max_iterations = 15,
  data_split_method = 'NO_SPLIT',
  enable_global_explain = TRUE
) AS
WITH closure_dist AS (
  SELECT
    t.census_tract_geoid,
    ROUND(MIN(ST_DISTANCE(t.tract_geom, c.closure_geom)) / 1000.0, 2) AS nearest_closure_km
  FROM `ms_a4i_telehealth.acs_income_and_device_ownership` AS t
  LEFT JOIN `ms_a4i_telehealth.historical_facility_closures_10yr` AS c
    ON t.state_code = c.state_code
  GROUP BY 1
)
SELECT
  v.rural_urban_context,
  v.checkup_gap_pct_pts,
  v.unserved_bsl_share,
  ROUND(SAFE_DIVIDE(b.underserved_bsl_25_3_to_100_20_count, b.total_bsl_locations), 4) AS underserved_bsl_share,
  v.no_internet_share,
  v.cellular_only_share,
  v.no_device_share,
  v.no_vehicle_share,
  v.poverty_rate,
  v.uninsured_adults_pct,
  ROUND(u.diabetes_pct, 4) AS diabetes_pct,
  v.nearest_safety_net_km,
  cl.nearest_closure_km
FROM `ms_a4i_telehealth.v_tract_training_features` AS v
INNER JOIN `ms_a4i_telehealth.fcc_broadband_coverage_by_tract` AS b USING (census_tract_geoid)
INNER JOIN `ms_a4i_telehealth.cdc_tract_health_utilization` AS u USING (census_tract_geoid)
LEFT JOIN closure_dist AS cl USING (census_tract_geoid);


-- 6. Live Per-Tract Attribution View (`top_k_features = 3`)
CREATE OR REPLACE VIEW `ms_a4i_telehealth.v_tract_explain_predict` AS
SELECT
  ep.census_tract_geoid,
  acs.county_name,
  ep.rural_urban_context,
  ROUND(ep.checkup_gap_pct_pts, 2) AS actual_checkup_gap_pct_pts,
  ROUND(ep.predicted_checkup_gap_pct_pts, 2) AS predicted_checkup_gap_pct_pts,
  ROUND(ep.baseline_prediction_value, 2) AS baseline_prediction_value,
  ep.top_feature_attributions
FROM ML.EXPLAIN_PREDICT(
  MODEL `ms_a4i_telehealth.checkup_gap_model`,
  (SELECT * FROM `ms_a4i_telehealth.v_tract_training_features`),
  STRUCT(3 AS top_k_features)
) AS ep
INNER JOIN `ms_a4i_telehealth.acs_income_and_device_ownership` AS acs
  USING (census_tract_geoid);


-- 7. Spatial GIS Closure Impact View (25 km impact zone + full closure pairs)
CREATE OR REPLACE VIEW `ms_a4i_telehealth.v_closure_impact_tracts` AS
SELECT
  t.census_tract_geoid,
  t.county_name,
  b.rural_urban_context,
  c.closure_event_id,
  c.facility_name AS closed_facility,
  c.prior_facility_type,
  c.city AS closed_facility_city,
  c.county_name AS closed_facility_county,
  c.closure_year,
  ROUND(ST_DISTANCE(t.tract_geom, c.closure_geom) / 1000.0, 2) AS distance_km,
  ST_DISTANCE(t.tract_geom, c.closure_geom) <= 25000 AS within_25km_impact_zone
FROM `ms_a4i_telehealth.acs_income_and_device_ownership` AS t
INNER JOIN `ms_a4i_telehealth.fcc_broadband_coverage_by_tract` AS b USING (census_tract_geoid)
CROSS JOIN `ms_a4i_telehealth.historical_facility_closures_10yr` AS c;
