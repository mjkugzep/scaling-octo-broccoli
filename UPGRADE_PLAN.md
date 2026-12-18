# Upgrade Plan: Holdings Row Color-Coding & Portfolio Historisation

## Scope
This upgrade implements two changes:
1. **Holdings Row Color-Coding:** Color-code every row in the Holdings table by asset class (`E`, `T`, `C`, `P`) to match the Dashboard donut chart.
2. **Daily Portfolio Historisation & Manual Valuation Log:**
   - Add `daily_holding_snapshots` table + midnight UTC (`0 0 * * *`) `pg_cron` job (indefinite retention).
   - Add `manual_valuation_history` table + automatic trigger on `instruments` to log every manual price change with a one-line commentary.
   - Update the Holdings page modal so admins can cleanly update manual/non-live asset prices with a required one-line commentary and see the last 5 recorded changes.
   - *(Out of scope: PDF statement generator and trend charts.)*

## Files to Touch (ONLY these 4 files)
1. `css/tokens.css` (edit)
2. `css/app.css` (edit)
3. `js/views/holdings.js` (edit)
4. `supabase/migrations/005_historisation.sql` (create new)

---

## Step 1: `css/tokens.css`
Locate lines 24–27:
```css
  --chart-equity: #38bdf8;
  --chart-fixed: #818cf8;
  --chart-cash: #10b981;
  --chart-property: #f59e0b;