# Reviewing analytics

In Evolution, expand **Inspect metrics and compare periods** or select a KPI. Select a provider for account filtering and reconciliation. The review has its own date range. Applying changes does not change the rest of the dashboard.

- **Metrics** shows the calculation, unit, sources, reporting day, latest observation, measured days and exclusions. A carried follower count is a stock from an earlier observation. Zero requires a measurement.
- **Compare** pairs days by offset from each start date within the same account. Matched uses only paired observations. Observed uses each side's measured total independently. A missing or zero baseline has no percentage change. Completed days exclude open days across the selected calendars. For an unspecified ad account calendar the cutoff uses UTC-12.
- **Imports** shows the most recent complete refresh and outstanding work. A partial refresh or a last success older than 48 hours can flag stale data. Instagram retries request only missing fields on up to six pending dates. Campaign retries refresh the affected provider generation. A pending Meta page can resume on the same day.
- **Cohorts** compares the same account, format, age and unit. Checkpoints use the first verified observation in [24, 30) or [168, 174) hours after publication. Schedule refreshes frequently enough to reach those windows. Missed checkpoints are excluded. Current lifetime values cannot reconstruct past observations.
- **Alerts** keeps up to 200 recent trigger, suppression and dismissal records per brand. The drop backtest compares the three-day rule with a last-day baseline against the preceding seven days. It requires complete reach measurements and a prior mean of at least 100. Recovery above half the prior mean in the following three days counts as a false alert.
- Posting time validation uses earlier and later weeks. Each group needs at least three samples inside and outside the slot in each period. A supported slot must win on earlier data and have positive median lift with at least two thirds of later observations above the later baseline. This is observational evidence.

## Compare an authorized provider export

Under **Reconcile**, upload a JSON array of 1 to 366 unique daily records, normalized to these fields. Use the provider account ID and reporting timezone shown in the review. The upload requires brand write access and report export privileges. Browser uploads are limited to 256 KB.

```json
[
  {"accountId":"acct_1","date":"2026-12-01","unit":"views","timezone":"America/Los_Angeles","value":120},
  {"accountId":"acct_1","date":"2026-12-01","unit":"reach","timezone":"America/Los_Angeles","value":93}
]
```

Use the native delivery unit, reach, clicks or interactions. For ad spend and revenue include `currency`, such as `"USD"`. Revenue also requires a verifiable `attributionWindow` matching the imported value. Google Ads imports can verify a single purchase window such as `click 30d, view 1d`. Meta and TikTok imports currently lack verified attribution windows, so their revenue corrections are unavailable. Unknown dimensions or incomplete coverage withhold corrections. An unexplained numeric difference stays unverified.

The workspace reserves a maximum of 600,000 bytes for reconciliation reports. In Reports, use **Delete pair** on a corrected sheet to reclaim space for both versions.

The two versioned PDFs in Reports preserve original values and eligible corrections separately. They do not overwrite provider imports. New brand reports can include channel totals, up to ten posts ranked by measured reach, coverage and a full daily interval after the 12-day preview. CSV exports keep definitions in the first data row. MCP brand summaries include the calculation version and metric evidence.

## Connect a post to a confirmed order

1. In **Attribution**, find the post ID. Tag the link to your SmartLink or tracked site with `utm_content=<post ID>` and optionally `utm_source`.
2. To hand a SmartLink session to your checkout, use an HTTPS button destination such as `https://shop.example/checkout?voution_session=auto`. Save the substituted session ID with the order. For a website tracker click use the session ID in `sessionStorage._bm_sid`. Never use a tracking ID to authorize a purchase.
3. Import confirmed transactions via **Attribution** using a brand account with write access. The public click endpoint cannot set revenue. Use opaque IDs and timestamps with an explicit offset. Amounts are in major currency units.

```json
[
  {"transactionId":"order_001","sessionId":"ses_abc","at":"2026-12-02T11:00:00Z","amount":25.5,"currency":"USD"}
]
```

Each batch accepts up to 500 orders with a limit of 5,000 per brand. Identical replays are safe. A conflict on the same transaction ID rejects the batch. The brand-wide view groups confirmed orders by post, current pillar, source and currency. An untagged click can inherit a same-session tag for up to 24 hours after landing. The last preceding same-session click within 1, 7 or 30 days wins. Orders without reliable matches remain unknown. Lookups use retained events and posts published since 90 days before the lookback began. Results are withheld if the event query exceeds 10,000 records.

## Rollout

For databases managed by SQL migrations, apply `migrations/0013_web_event_content.sql` before starting the new release. The runtime schema bootstrap also adds the nullable column when absent. Check for an existing `web_events.utm_content` before manually applying the SQL to a bootstrapped database. Historical events without this tag remain unclassified.
