-- Phase 1: Row-Level Security & Mandatory MFA (AAL2) Policies

ALTER TABLE user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE pots ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_pot_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE instruments ENABLE ROW LEVEL SECURITY;
ALTER TABLE instrument_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE yield_curve_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE allocation_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE spending_scenarios ENABLE ROW LEVEL SECURITY;

-- Helper Functions (SECURITY DEFINER with locked search_path, restricted to authenticated)
CREATE OR REPLACE FUNCTION is_mfa_verified()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  -- Note: To temporarily relax during initial local seed, replace with:
  -- SELECT (SELECT auth.uid()) IS NOT NULL;
  SELECT COALESCE(((SELECT auth.jwt()) ->> 'aal') = 'aal2', false);
$$;

CREATE OR REPLACE FUNCTION is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT is_mfa_verified() AND EXISTS (
    SELECT 1
    FROM user_profiles up
    WHERE up.user_id = (SELECT auth.uid())
      AND up.role = 'admin'
  );
$$;

CREATE OR REPLACE FUNCTION is_household_member()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT is_mfa_verified() AND EXISTS (
    SELECT 1
    FROM user_profiles up
    WHERE up.user_id = (SELECT auth.uid())
      AND up.role IN ('admin', 'household_viewer')
  );
$$;

CREATE OR REPLACE FUNCTION has_pot_access(p_pot_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT is_household_member()
    OR (
      is_mfa_verified()
      AND EXISTS (
        SELECT 1
        FROM user_pot_access upa
        WHERE upa.user_id = (SELECT auth.uid())
          AND upa.pot_id = p_pot_id
      )
    );
$$;

REVOKE ALL ON FUNCTION is_mfa_verified() FROM PUBLIC;
REVOKE ALL ON FUNCTION is_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION is_household_member() FROM PUBLIC;
REVOKE ALL ON FUNCTION has_pot_access(UUID) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION is_mfa_verified() TO authenticated;
GRANT EXECUTE ON FUNCTION is_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION is_household_member() TO authenticated;
GRANT EXECUTE ON FUNCTION has_pot_access(UUID) TO authenticated;

-- 1. user_profiles
CREATE POLICY user_profiles_select ON user_profiles
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR is_admin());

CREATE POLICY user_profiles_insert ON user_profiles
  FOR INSERT TO authenticated
  WITH CHECK (is_admin());

CREATE POLICY user_profiles_update ON user_profiles
  FOR UPDATE TO authenticated
  USING (is_admin())
  WITH CHECK (is_admin());

CREATE POLICY user_profiles_delete ON user_profiles
  FOR DELETE TO authenticated
  USING (is_admin());

-- 2. user_pot_access
CREATE POLICY user_pot_access_select ON user_pot_access
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR is_admin());

CREATE POLICY user_pot_access_insert ON user_pot_access
  FOR INSERT TO authenticated
  WITH CHECK (is_admin());

CREATE POLICY user_pot_access_update ON user_pot_access
  FOR UPDATE TO authenticated
  USING (is_admin())
  WITH CHECK (is_admin());

CREATE POLICY user_pot_access_delete ON user_pot_access
  FOR DELETE TO authenticated
  USING (is_admin());

-- 3. pots
CREATE POLICY pots_select ON pots
  FOR SELECT TO authenticated
  USING (has_pot_access(id));

CREATE POLICY pots_insert ON pots
  FOR INSERT TO authenticated
  WITH CHECK (is_admin());

CREATE POLICY pots_update ON pots
  FOR UPDATE TO authenticated
  USING (is_admin())
  WITH CHECK (is_admin());

CREATE POLICY pots_delete ON pots
  FOR DELETE TO authenticated
  USING (is_admin());

-- 4. accounts
CREATE POLICY accounts_select ON accounts
  FOR SELECT TO authenticated
  USING (has_pot_access(pot_id));

CREATE POLICY accounts_insert ON accounts
  FOR INSERT TO authenticated
  WITH CHECK (is_admin());

CREATE POLICY accounts_update ON accounts
  FOR UPDATE TO authenticated
  USING (is_admin())
  WITH CHECK (is_admin());

CREATE POLICY accounts_delete ON accounts
  FOR DELETE TO authenticated
  USING (is_admin());

-- 5. transactions (scoped through accounts.pot_id)
CREATE POLICY transactions_select ON transactions
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM accounts a
      WHERE a.id = transactions.account_id
        AND has_pot_access(a.pot_id)
    )
  );

CREATE POLICY transactions_insert ON transactions
  FOR INSERT TO authenticated
  WITH CHECK (is_admin());

CREATE POLICY transactions_update ON transactions
  FOR UPDATE TO authenticated
  USING (is_admin())
  WITH CHECK (is_admin());

CREATE POLICY transactions_delete ON transactions
  FOR DELETE TO authenticated
  USING (is_admin());

-- 6. instruments
CREATE POLICY instruments_select ON instruments
  FOR SELECT TO authenticated
  USING (is_mfa_verified());

CREATE POLICY instruments_insert ON instruments
  FOR INSERT TO authenticated
  WITH CHECK (is_admin());

CREATE POLICY instruments_update ON instruments
  FOR UPDATE TO authenticated
  USING (is_admin())
  WITH CHECK (is_admin());

CREATE POLICY instruments_delete ON instruments
  FOR DELETE TO authenticated
  USING (is_admin());

-- 7. instrument_prices (Edge Function uses Service Role key, bypassing RLS)
CREATE POLICY instrument_prices_select ON instrument_prices
  FOR SELECT TO authenticated
  USING (is_mfa_verified());

CREATE POLICY instrument_prices_insert ON instrument_prices
  FOR INSERT TO authenticated
  WITH CHECK (is_admin());

CREATE POLICY instrument_prices_update ON instrument_prices
  FOR UPDATE TO authenticated
  USING (is_admin())
  WITH CHECK (is_admin());

CREATE POLICY instrument_prices_delete ON instrument_prices
  FOR DELETE TO authenticated
  USING (is_admin());

-- 8. yield_curve_cache
CREATE POLICY yield_curve_cache_select ON yield_curve_cache
  FOR SELECT TO authenticated
  USING (is_mfa_verified());

CREATE POLICY yield_curve_cache_insert ON yield_curve_cache
  FOR INSERT TO authenticated
  WITH CHECK (is_admin());

CREATE POLICY yield_curve_cache_update ON yield_curve_cache
  FOR UPDATE TO authenticated
  USING (is_admin())
  WITH CHECK (is_admin());

CREATE POLICY yield_curve_cache_delete ON yield_curve_cache
  FOR DELETE TO authenticated
  USING (is_admin());

-- 9. allocation_targets
CREATE POLICY allocation_targets_select ON allocation_targets
  FOR SELECT TO authenticated
  USING (is_household_member());

CREATE POLICY allocation_targets_insert ON allocation_targets
  FOR INSERT TO authenticated
  WITH CHECK (is_admin());

CREATE POLICY allocation_targets_update ON allocation_targets
  FOR UPDATE TO authenticated
  USING (is_admin())
  WITH CHECK (is_admin());

CREATE POLICY allocation_targets_delete ON allocation_targets
  FOR DELETE TO authenticated
  USING (is_admin());

-- 10. spending_scenarios
CREATE POLICY spending_scenarios_select ON spending_scenarios
  FOR SELECT TO authenticated
  USING (is_household_member());

CREATE POLICY spending_scenarios_insert ON spending_scenarios
  FOR INSERT TO authenticated
  WITH CHECK (is_admin());

CREATE POLICY spending_scenarios_update ON spending_scenarios
  FOR UPDATE TO authenticated
  USING (is_admin())
  WITH CHECK (is_admin());

CREATE POLICY spending_scenarios_delete ON spending_scenarios
  FOR DELETE TO authenticated
  USING (is_admin());
