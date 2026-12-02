/* ==========================================================================
   RELATIONAL MIRROR — projects the library/leads/spend/conversions JSONB
   documents (adfarmer_docs) into indexed tables (af_campaigns, af_adsets,
   af_ads, af_ad_leads, af_spend_rows, af_spend_ads, af_spend_adsets,
   af_conversion_rows) so vsl's admin-backend can run real SQL joins against
   AdFarmer's ad registry (e.g. leads.utm_content = af_ads.utm_content)
   instead of string-matching in application code.

   This does NOT replace adfarmer_docs as AdFarmer's own storage — see
   storage.js's header comment for why the app keeps reading/writing whole
   documents. project() is called after every write to "library", "leads",
   "spend" or "conversions" (see the hook in storage.js's Postgres write()),
   so the mirror never drifts from what AdFarmer itself just saved. Every
   table is fully replaced (delete + re-insert in one transaction) rather
   than diffed — these documents are at most a few thousand rows, so a full
   replace is simpler and cannot leave stale rows behind after a delete
   upstream.
   ========================================================================== */

const asDate = (v) => {
  if (!v) return null;
  const s = String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};
const asNum = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
const asBool = (v) => (v === null || v === undefined ? null : Boolean(v));

// Split into a clear step and an insert step (rather than one delete+insert
// per table) so a caller with foreign keys between tables — af_ads
// references af_adsets references af_campaigns — can clear ALL of them in
// child-first order before inserting any of them in parent-first order.
// Clearing one parent table while an as-yet-uncleared child still points at
// its rows is exactly the FK violation this fixes.
async function clearTable(client, table) {
  await client.query(`DELETE FROM ${table}`);
}

async function insertRows(client, table, rows, columns, valuesFor) {
  if (!rows.length) return;
  const cols = columns.join(", ");
  const chunkSize = 500; // keep each INSERT's param count sane
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const params = [];
    const tuples = chunk.map((row) => {
      const vals = valuesFor(row);
      const placeholders = vals.map((v) => { params.push(v); return `$${params.length}`; });
      return `(${placeholders.join(", ")})`;
    });
    await client.query(`INSERT INTO ${table} (${cols}) VALUES ${tuples.join(", ")}`, params);
  }
}

async function replaceTable(client, table, rows, columns, valuesFor) {
  await clearTable(client, table);
  await insertRows(client, table, rows, columns, valuesFor);
}

async function projectLibrary(client, library) {
  const campaigns = Array.isArray(library?.campaigns) ? library.campaigns : [];
  const adsets = Array.isArray(library?.adsets) ? library.adsets : [];
  const ads = Array.isArray(library?.ads) ? library.ads : [];

  // Child-first clear (af_ads -> af_adsets -> af_campaigns), so clearing a
  // parent table never runs while a not-yet-cleared child still references
  // its rows — then parent-first insert so children can reference the
  // parent rows that now exist.
  await clearTable(client, "af_ads");
  await clearTable(client, "af_adsets");
  await clearTable(client, "af_campaigns");

  await insertRows(client, "af_campaigns", campaigns,
    ["id", "number", "name", "type", "created_at"],
    (c) => [c.id ?? null, c.number ?? null, c.name ?? null, c.type ?? null, c.createdAt ?? null]);

  await insertRows(client, "af_adsets", adsets,
    ["id", "number", "name", "type", "campaign_id", "historical_ad_range", "created_at"],
    (a) => [a.id ?? null, a.number ?? null, a.name ?? null, a.type ?? null, a.campaignId ?? null,
      a.historicalAdRange ? JSON.stringify(a.historicalAdRange) : null, a.createdAt ?? null]);

  await insertRows(client, "af_ads", ads,
    ["id", "number", "ad_name", "format", "status", "utm_url", "adset_id", "campaign_id", "concept",
      "headline", "media_type", "backfilled", "creative_id", "source_ad_id", "utm_content", "description",
      "duplicate_of", "primary_text", "is_testimonial", "testimonial_version", "notes", "created_at"],
    (a) => [
      a.id ?? null, a.number ?? null, a.adName ?? null, a.format ?? null, a.status ?? null, a.utmUrl ?? null,
      a.adsetId ?? null, a.campaignId ?? null, a.concept ?? null, a.headline ?? null, a.mediaType ?? null,
      asBool(a.backfilled), a.creativeId ?? null, a.sourceAdId ?? null, a.utmContent ?? null, a.description ?? null,
      a.duplicateOf ? JSON.stringify(a.duplicateOf) : null, a.primaryText ?? null, asBool(a.isTestimonial),
      a.testimonialVersion ?? null, a.notes ?? null, a.createdAt ?? null,
    ]);
}

async function projectLeads(client, leadsDoc) {
  const rows = Array.isArray(leadsDoc?.rows) ? leadsDoc.rows : [];
  await replaceTable(client, "af_ad_leads", rows,
    ["iso", "date_text", "time_text", "month", "name", "phone", "amount", "paid", "failed", "conv_iso",
      "utm_term", "ad_number", "consulted", "converted", "duplicate", "lead_status", "utm_content",
      "order_status", "utm_campaign", "consultation", "conversion_date"],
    (r) => [
      asDate(r.iso), r.date ?? null, r.time ?? null, r.month ?? null, r.name ?? null, r.person ?? null,
      asNum(r.amount), asBool(r.paid), asBool(r.failed), asDate(r.convIso), r.utmTerm ?? null,
      r.adNumber ?? null, asBool(r.consulted), asBool(r.converted), asBool(r.duplicate), r.leadStatus ?? null,
      r.utmContent ?? null, r.orderStatus ?? null, r.utmCampaign ?? null, r.consultation ?? null,
      r.conversionDate ?? null,
    ]);
}

async function projectSpend(client, spendDoc) {
  const rows = Array.isArray(spendDoc?.rows) ? spendDoc.rows : [];
  await replaceTable(client, "af_spend_rows", rows,
    ["iso", "src", "meta_ad_id", "reach", "spend", "ad_name", "clicks", "date_end", "results", "ad_number",
      "delivery", "adset_name", "date_start", "adset_number", "impressions"],
    (r) => [
      asDate(r.iso), r.src ?? null, r.adId ?? null, asNum(r.reach), asNum(r.spend), r.adName ?? null,
      asNum(r.clicks), asDate(r.dateEnd), asNum(r.results), r.adNumber ?? null, r.delivery ?? null,
      r.adsetName ?? null, asDate(r.dateStart), r.adsetNumber ?? null, asNum(r.impressions),
    ]);

  const adsMap = spendDoc?.ads && typeof spendDoc.ads === "object" ? spendDoc.ads : {};
  const adRows = Object.entries(adsMap).map(([number, v]) => ({ number, ...v }));
  await replaceTable(client, "af_spend_ads", adRows,
    ["ad_number", "meta_ad_id", "body", "created", "creative_id", "status", "thumb", "title", "video_id"],
    (a) => [a.number, a.id ?? null, a.body ?? null, a.created ?? null, a.creativeId ?? null, a.status ?? null,
      a.thumb ?? null, a.title ?? null, a.videoId ?? null]);

  const adsetsMap = spendDoc?.adsets && typeof spendDoc.adsets === "object" ? spendDoc.adsets : {};
  const adsetRows = Object.entries(adsetsMap).map(([number, v]) => ({ number, ...v }));
  await replaceTable(client, "af_spend_adsets", adsetRows,
    ["adset_number", "meta_adset_id", "goal", "daily", "destination", "lifetime", "status"],
    (a) => [a.number, a.id ?? null, a.goal ?? null, asNum(a.daily), a.destination ?? null, asNum(a.lifetime),
      a.status ?? null]);
}

async function projectConversions(client, conversionsDoc) {
  const rows = Array.isArray(conversionsDoc?.rows) ? conversionsDoc.rows : [];
  await replaceTable(client, "af_conversion_rows", rows,
    ["iso", "name", "coach", "phone", "setter", "source", "in_leads"],
    (r) => [asDate(r.iso), r.name ?? null, r.coach ?? null, r.person ?? null, r.setter ?? null,
      r.source ?? null, asBool(r.inLeads)]);
}

const PROJECTORS = { library: projectLibrary, leads: projectLeads, spend: projectSpend, conversions: projectConversions };

// Called with a pg Pool (or a checked-out client) and the doc key/value that
// was just written. No-op for any key without a projector (chats, settings,
// funnels, etc. — see schema-relational.sql for why those stay JSONB-only).
export async function projectDoc(pool, key, value) {
  const fn = PROJECTORS[key];
  if (!fn) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await fn(client, value);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    console.error(`[adfarmer] relational mirror projection failed for "${key}":`, err.message);
  } finally {
    client.release();
  }
}
