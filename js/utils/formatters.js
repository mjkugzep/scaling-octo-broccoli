// Shared formatting, CSV export, and HTML escaping utilities

const gbpFormatter = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
  maximumFractionDigits: 2,
});

const gbpWholeFormatter = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
  maximumFractionDigits: 0,
});

export function formatGBP(value, whole = false) {
  const num = Number(value);
  if (!Number.isFinite(num)) return "£0";
  return whole ? gbpWholeFormatter.format(num) : gbpFormatter.format(num);
}

export function formatSignedGBP(value, whole = false) {
  const num = Number(value);
  if (!Number.isFinite(num) || num === 0) return formatGBP(0, whole);
  return `${num > 0 ? "+" : ""}${formatGBP(num, whole)}`;
}

export function formatPct(value, decimals = 2) {
  const num = Number(value);
  if (!Number.isFinite(num)) return "0.00%";
  return `${num.toFixed(decimals)}%`;
}

export function formatSignedPct(value, decimals = 2) {
  const num = Number(value);
  if (!Number.isFinite(num)) return "0.00%";
  return `${num > 0 ? "+" : ""}${num.toFixed(decimals)}%`;
}

export function formatDateTime(iso) {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Invalid date";
  return d.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatRelativeMinutes(iso) {
  if (!iso) return "No price timestamp";
  const diffMin = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const hrs = Math.floor(diffMin / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export function isLseMarketHours(now = new Date()) {
  const utcDay = now.getUTCDay();
  if (utcDay === 0 || utcDay === 6) return false;
  const utcMins = now.getUTCHours() * 60 + now.getUTCMinutes();
  return utcMins >= 8 * 60 && utcMins <= 16 * 60 + 30;
}

export function isPriceStale(iso, cadence) {
  if (cadence === "MANUAL") return false;
  if (!iso) return true;
  const ageMs = Date.now() - new Date(iso).getTime();
  if (cadence === "DAILY_NAV") return ageMs > 36 * 60 * 60 * 1000;
  return isLseMarketHours() && ageMs > 30 * 60 * 1000;
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const ASSET_CLASS_LABELS = {
  E: "Equities",
  T: "Fixed Income / Gilts",
  C: "Cash & Near-Cash",
  P: "Property",
};

export function exportRowsToCsv(filename, columns, rows) {
  const escapeCell = (val) => {
    const str = String(val ?? "");
    return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  const header = columns.map((c) => escapeCell(c.label)).join(",");
  const body = rows.map((row) =>
    columns.map((c) => escapeCell(typeof c.value === "function" ? c.value(row) : row[c.key])).join(",")
  );
  const blob = new Blob([[header, ...body].join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
