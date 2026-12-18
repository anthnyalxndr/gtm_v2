# consent-audit

Consent evidence for a site. `consent-audit run` drives one gtm-preview session down one consent
path and writes a JSON report and an evidence bundle: a screenshot and the cookie jar before the
visitor chose, after they chose and at the end, a video of the visit, and a manifest with the
sha256 of every file. Every vendor hit in the report says which of those phases it left in.

```bash
pnpm --filter @anthnyalxndr/consent-audit browsers   # Chromium, once
GTM_AUTH_XXXX=... pnpm --filter @anthnyalxndr/consent-audit dev run scenario.json \
  --path accept --driver scenarios/flows/consent/cookiebot-accept.mjs --evidence out/accept
```

The paths are `none` (no choice), `accept` and `decline` (a driver clicks the site's banner) and
`gpc` (Global Privacy Control is sent and nothing is clicked). The scenario is a gtm-preview
scenario file, and its container codes come from the environment variables it names in
`authCodeEnv`. The report schema is exported as `ConsentAuditReportSchema`.

How a run works, the phase and warning rules, and the secrets rules are in [AGENTS.md](AGENTS.md).
Writing a banner driver is in [scenarios/flows/consent/README.md](scenarios/flows/consent/README.md).
